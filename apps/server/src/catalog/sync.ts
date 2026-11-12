import { createReadStream } from 'node:fs';
import { stat } from 'node:fs/promises';
import { basename } from 'node:path';
import type pg from 'pg';
import type { Logger } from '../platform/logger.js';
import { applyPrintingMigrations, ingestBulkFile, type IngestCounts } from './ingest.js';
import type { ScryfallClient, ScryfallMigration } from './scryfall-client.js';

/**
 * One run of the card data sync, start to finish.
 *
 * A run is a row in catalog_sync. An administrator asks for one by inserting
 * a 'queued' row through the API; a schedule or the command line opens one
 * directly. This function claims or opens the row, does the work, and writes
 * the outcome back, so the row is at once the request, the progress marker
 * and the history.
 *
 * Runs as the role that owns the catalog tables, on one dedicated connection,
 * holding an advisory lock for as long as it works. The lock is what makes a
 * second worker, or the command line, step aside instead of loading the same
 * file at the same time.
 */

/** The bulk file the catalog is built from: every printing, in English where it exists. */
export const BULK_TYPE = 'default_cards';

/** Any constant works; it only has to be the same in every Arcana process. */
const SYNC_LOCK_KEY = 4_117_230_002;

/** How many pages of migrations one sync will read. Scryfall had nine in November 2026. */
const MAX_MIGRATION_PAGES = 200;

export type SyncRequest =
  /** A scheduled run: do a queued request if one is waiting, otherwise open a run. */
  | { readonly kind: 'schedule' }
  /** Do the request an administrator queued, if it is still waiting. */
  | { readonly kind: 'request' }
  /** Another attempt after a run failed: like a scheduled run, recorded as a retry. */
  | { readonly kind: 'retry' }
  /** A run from the command line, from Scryfall or from a file on disk. */
  | { readonly kind: 'cli'; readonly file?: string | undefined; readonly force?: boolean };

export type SyncOutcome =
  /** Another process is running a sync. */
  | { readonly outcome: 'busy' }
  /** There was no request to do. */
  | { readonly outcome: 'idle' }
  | {
      readonly outcome: 'succeeded' | 'unchanged';
      readonly syncId: string;
      readonly counts: Partial<IngestCounts> & { migrationsRecorded?: number };
    }
  | { readonly outcome: 'failed'; readonly syncId: string; readonly error: string };

export interface SyncDeps {
  /** Connections as the role that owns the catalog tables. */
  readonly pool: pg.Pool;
  readonly scryfall: ScryfallClient;
  readonly log: Logger;
}

interface Run {
  readonly id: string;
  readonly force: boolean;
}

/** The time in a bulk file's name, for example default-cards-20261111220738.jsonl.gz. */
function timestampInName(file: string): Date | undefined {
  const match = /(\d{4})(\d{2})(\d{2})(\d{2})(\d{2})(\d{2})\.jsonl?(\.gz)?$/.exec(basename(file));
  if (!match) return undefined;
  const [, year, month, day, hour, minute, second] = match;
  const date = new Date(`${year}-${month}-${day}T${hour}:${minute}:${second}Z`);
  return Number.isNaN(date.getTime()) ? undefined : date;
}

const CLOSE_INTERRUPTED = `
  UPDATE catalog_sync
     SET status = 'failed', finished_at = now(),
         error = 'Interrupted: the process running this sync stopped before it finished.'
   WHERE status = 'running'`;

/**
 * Closes a run that a stopped process left marked as running, so that it does
 * not stand in the way of the next request. A run is only interrupted if
 * nobody holds the sync lock; while a sync is really running this does
 * nothing. The worker calls it whenever it looks for work.
 */
export async function closeInterruptedRuns(pool: pg.Pool): Promise<number> {
  const marked = await pool.query("SELECT 1 FROM catalog_sync WHERE status = 'running' LIMIT 1");
  if ((marked.rowCount ?? 0) === 0) return 0;
  const client = await pool.connect();
  try {
    const lock = await client.query<{ locked: boolean }>(
      'SELECT pg_try_advisory_lock($1) AS locked',
      [SYNC_LOCK_KEY],
    );
    if (lock.rows[0]?.locked !== true) return 0;
    try {
      return (await client.query(CLOSE_INTERRUPTED)).rowCount ?? 0;
    } finally {
      await client.query('SELECT pg_advisory_unlock($1)', [SYNC_LOCK_KEY]);
    }
  } finally {
    client.release();
  }
}

async function openRun(client: pg.PoolClient, request: SyncRequest): Promise<Run | undefined> {
  await client.query('BEGIN');
  try {
    // The lock is held, so a row still marked running belongs to a process
    // that stopped without finishing it.
    await client.query(CLOSE_INTERRUPTED);

    let force = request.kind === 'cli' && request.force === true;
    if (request.kind === 'retry') {
      // A retry repeats what failed, including a forced reload.
      const last = await client.query<{ status: string; force: boolean }>(
        'SELECT status, force FROM catalog_sync ORDER BY id DESC LIMIT 1',
      );
      force = last.rows[0]?.status === 'failed' && last.rows[0].force;
    }

    let run: Run | undefined;
    // Twice at most: an administrator may queue a request between the two
    // statements, in which case the insert gives way and the claim finds it.
    for (let attempt = 0; attempt < 3 && !run; attempt += 1) {
      const claimed = await client.query<Run>(`
        UPDATE catalog_sync SET status = 'running', started_at = now()
         WHERE id = (SELECT id FROM catalog_sync WHERE status = 'queued' ORDER BY id LIMIT 1)
        RETURNING id, force`);
      run = claimed.rows[0];
      if (run || request.kind === 'request') break;
      const opened = await client.query<Run>(
        `INSERT INTO catalog_sync (trigger, status, force, started_at)
         VALUES ($1, 'running', $2, now())
         ON CONFLICT DO NOTHING
         RETURNING id, force`,
        [request.kind, force],
      );
      run = opened.rows[0];
    }
    await client.query('COMMIT');
    return run && force ? { ...run, force: true } : run;
  } catch (error) {
    await client.query('ROLLBACK').catch(() => undefined);
    throw error;
  }
}

/**
 * Records migrations Scryfall has published that this catalog has not seen
 * yet. The list is newest first, so reading stops at the first page with
 * nothing new. That rule is only sound if a page is never recorded without
 * the pages after it, so everything new is gathered first and written in one
 * statement: a failure part way through records nothing, and the next sync
 * starts again from the top.
 */
async function recordMigrations(client: pg.PoolClient, scryfall: ScryfallClient): Promise<number> {
  const unseen: ScryfallMigration[] = [];
  for (let page = 1; ; page += 1) {
    if (page > MAX_MIGRATION_PAGES) {
      throw new Error(`Scryfall’s migrations list did not end after ${MAX_MIGRATION_PAGES} pages.`);
    }
    const { migrations, hasMore } = await scryfall.migrationsPage(page);
    const known = await client.query<{ migration_id: string }>(
      'SELECT migration_id FROM printing_migration WHERE migration_id = ANY($1::uuid[])',
      [migrations.map((migration) => migration.id)],
    );
    const knownIds = new Set(known.rows.map((row) => row.migration_id));
    const fresh = migrations.filter((migration) => !knownIds.has(migration.id.toLowerCase()));
    unseen.push(...fresh);
    if (fresh.length === 0 || !hasMore) break;
  }
  if (unseen.length === 0) return 0;
  const inserted = await client.query(
    `INSERT INTO printing_migration
       (migration_id, old_printing_id, new_printing_id, strategy, performed_at, note)
     SELECT x.id, x."oldPrintingId", x."newPrintingId", x.strategy, x."performedAt", x.note
       FROM jsonb_to_recordset($1::jsonb)
         AS x(id uuid, "oldPrintingId" uuid, "newPrintingId" uuid, strategy text,
              "performedAt" date, note text)
     ON CONFLICT (migration_id) DO NOTHING`,
    [JSON.stringify(unseen)],
  );
  return inserted.rowCount ?? 0;
}

async function lastLoadedBulk(client: pg.PoolClient): Promise<Date | undefined> {
  const result = await client.query<{ bulk_updated_at: Date | null }>(`
    SELECT bulk_updated_at FROM catalog_sync
     WHERE status = 'succeeded' AND bulk_type = '${BULK_TYPE}' AND bulk_updated_at IS NOT NULL
     ORDER BY id DESC LIMIT 1`);
  return result.rows[0]?.bulk_updated_at ?? undefined;
}

async function finish(
  client: pg.PoolClient,
  run: Run,
  result: {
    status: 'succeeded' | 'unchanged';
    bulkUpdatedAt: Date;
    source: string;
    counts: object;
  },
): Promise<void> {
  await client.query(
    `UPDATE catalog_sync
        SET status = $2, finished_at = now(), bulk_updated_at = $3, source = $4, counts = $5
      WHERE id = $1`,
    [run.id, result.status, result.bulkUpdatedAt, result.source, JSON.stringify(result.counts)],
  );
}

async function execute(
  client: pg.PoolClient,
  run: Run,
  request: SyncRequest,
  deps: SyncDeps,
): Promise<SyncOutcome> {
  if (request.kind === 'cli' && request.file !== undefined) {
    const file = request.file;
    const bulkUpdatedAt = timestampInName(file) ?? (await stat(file)).mtime;
    const counts = await ingestBulkFile(client, createReadStream(file), { log: deps.log });
    await finish(client, run, {
      status: 'succeeded',
      bulkUpdatedAt,
      source: basename(file),
      counts,
    });
    return { outcome: 'succeeded', syncId: run.id, counts };
  }

  const migrationsRecorded = await recordMigrations(client, deps.scryfall);
  const item = await deps.scryfall.bulkItem(BULK_TYPE);
  const loaded = await lastLoadedBulk(client);
  // Whole seconds: a file loaded from disk is dated by its name, which has no
  // fraction of a second, and must not look older than the same file online.
  const seconds = (date: Date) => Math.floor(date.getTime() / 1000);
  if (!run.force && loaded !== undefined && seconds(loaded) >= seconds(item.updatedAt)) {
    // Nothing to load, but a migration just recorded may concern a printing
    // that left the catalog in an earlier load.
    const counts = { migrationsRecorded, migrationsApplied: await applyPrintingMigrations(client) };
    await finish(client, run, {
      status: 'unchanged',
      bulkUpdatedAt: item.updatedAt,
      source: item.downloadUri,
      counts,
    });
    return { outcome: 'unchanged', syncId: run.id, counts };
  }

  deps.log.info({ syncId: run.id, source: item.downloadUri }, 'catalog: loading bulk file');
  const ingested = await ingestBulkFile(client, deps.scryfall.download(item.downloadUri), {
    log: deps.log,
  });
  const counts = { ...ingested, migrationsRecorded };
  await finish(client, run, {
    status: 'succeeded',
    bulkUpdatedAt: item.updatedAt,
    source: item.downloadUri,
    counts,
  });
  return { outcome: 'succeeded', syncId: run.id, counts };
}

/** What went wrong, for the administrator. Never a stack trace, never more than a few lines. */
function describe(error: unknown): string {
  const message = error instanceof Error ? error.message : String(error);
  return message.length > 500 ? `${message.slice(0, 500)}…` : message;
}

export async function runCatalogSync(deps: SyncDeps, request: SyncRequest): Promise<SyncOutcome> {
  const client = await deps.pool.connect();
  let broken = false;
  try {
    const lock = await client.query<{ locked: boolean }>(
      'SELECT pg_try_advisory_lock($1) AS locked',
      [SYNC_LOCK_KEY],
    );
    if (lock.rows[0]?.locked !== true) return { outcome: 'busy' };
    try {
      const run = await openRun(client, request);
      if (!run) return { outcome: 'idle' };
      deps.log.info({ syncId: run.id, kind: request.kind }, 'catalog: sync started');
      try {
        const outcome = await execute(client, run, request, deps);
        deps.log.info({ syncId: run.id, ...outcome }, 'catalog: sync finished');
        return outcome;
      } catch (error) {
        const message = describe(error);
        deps.log.error({ syncId: run.id, err: error }, 'catalog: sync failed');
        await client.query(
          `UPDATE catalog_sync SET status = 'failed', finished_at = now(), error = $2
            WHERE id = $1 AND status = 'running'`,
          [run.id, message],
        );
        return { outcome: 'failed', syncId: run.id, error: message };
      }
    } finally {
      await client.query('SELECT pg_advisory_unlock($1)', [SYNC_LOCK_KEY]);
    }
  } catch (error) {
    // The connection itself is suspect. Closing it also releases the lock.
    broken = true;
    throw error;
  } finally {
    client.release(broken);
  }
}
