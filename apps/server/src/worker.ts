import pg from 'pg';
import { PgBoss } from 'pg-boss';
import { ScryfallClient } from './catalog/scryfall-client.js';
import { closeInterruptedRuns, runCatalogSync, type SyncRequest } from './catalog/sync.js';
import { RuntimeDb } from './db/runtime.js';
import { sweepAutoRevisions, type SweepResult } from './decks/auto-revisions.js';
import { readSettings, type SettingValues } from './identity/settings.js';
import type { Logger } from './platform/logger.js';
import { USER_AGENT } from './platform/version.js';

/**
 * The worker: the process that runs background jobs. Same image as the
 * server, started with `arcana worker`.
 *
 * Jobs run on pg-boss, a queue that lives in PostgreSQL. The worker is the
 * only process that touches the queue. It connects as the role that owns the
 * tables, which the queue needs for its own schema and the card data sync
 * needs to write the catalog. The server never does: it runs every request as
 * the unprivileged application role, and asks for work by writing a row the
 * worker looks for (an administrator's "sync now" is a 'queued' row in
 * catalog_sync). The worker takes no requests of its own; all it listens for
 * is a health check (platform/worker-health.ts).
 *
 * There is one queued job, the card data sync. It is started two ways:
 *
 * - on a schedule, which the worker keeps in step with the
 *   catalog.sync_schedule and catalog.sync_hour_utc settings;
 * - by request, which the worker notices by looking for a queued row every
 *   few seconds.
 *
 * Either way the queue runs at most one sync at a time, and runs it again
 * later if it fails.
 *
 * The worker also takes automatic deck revisions (decks/auto-revisions.ts):
 * once a minute it looks for decks whose unsaved changes have been left
 * alone long enough. That is a look and not a queued job: it changes nothing
 * unless a deck is due, doing it twice does it once, and the next minute is
 * its retry. It runs as each account in turn, as the application role, and
 * so under row-level security like any request.
 */

export const CATALOG_SYNC_QUEUE = 'catalog-sync';

export interface WorkerOptions {
  readonly databaseUrl: string;
  readonly logger: Logger;
  /** How Scryfall is reached. Tests supply one that never leaves the machine. */
  readonly scryfall?: ScryfallClient;
  /** How often to look for a sync an administrator asked for. */
  readonly requestPollMs?: number;
  /** How often to check the schedule settings. */
  readonly schedulePollMs?: number;
  /** How often the queue looks for a job to run. */
  readonly queuePollSeconds?: number;
  /** How long after a failed sync the queue first tries again. */
  readonly retryDelaySeconds?: number;
  /** How often to look for decks that are due an automatic revision. */
  readonly autoRevisionPollMs?: number;
}

export interface Worker {
  /** Checks for a requested sync and for changed schedule settings now, without waiting for the timers. */
  tick(): Promise<void>;
  /** Takes the automatic deck revisions that are due now, without waiting for the timer. */
  takeAutoRevisions(): Promise<SweepResult>;
  /** When the worker last looked for a requested sync and the database answered. */
  lastCheckedAt(): Date | undefined;
  stop(): Promise<void>;
}

/** The cron expression for the schedule settings, or undefined for no schedule. */
export function syncCron(
  settings: Pick<SettingValues, 'catalog.sync_schedule' | 'catalog.sync_hour_utc'>,
): string | undefined {
  const hour = settings['catalog.sync_hour_utc'];
  switch (settings['catalog.sync_schedule']) {
    case 'daily':
      return `0 ${hour} * * *`;
    case 'weekly':
      return `0 ${hour} * * 0`;
    case 'off':
      return undefined;
  }
}

export async function startWorker(options: WorkerOptions): Promise<Worker> {
  const log = options.logger;
  const scryfall = options.scryfall ?? new ScryfallClient({ userAgent: USER_AGENT });

  // Catalog writes, as the owning role.
  const pool = new pg.Pool({ connectionString: options.databaseUrl, max: 2 });
  pool.on('error', (error) => {
    log.error({ err: error }, 'worker: idle database connection failed');
  });
  // Settings, and each account's decks, are reached the way the server
  // reaches them: as the application role, under row-level security.
  const appDb = new RuntimeDb(options.databaseUrl, {
    onPoolError: (error) => {
      log.error({ err: error }, 'worker: idle database connection failed');
    },
  });

  const boss = new PgBoss({
    connectionString: options.databaseUrl,
    max: 3,
    application_name: 'arcana-worker',
  });
  boss.on('error', (error) => {
    log.error({ err: error }, 'worker: job queue error');
  });
  await boss.start();
  await boss.createQueue(CATALOG_SYNC_QUEUE, {
    // One waiting and one running at most; an extra request is dropped.
    policy: 'stately',
    // A failed sync is tried twice more, ten minutes and then twenty minutes
    // later. That is also how a "slow down" from Scryfall is honoured.
    retryLimit: 2,
    retryDelay: options.retryDelaySeconds ?? 600,
    retryBackoff: true,
    // A sync that has run this long is stuck.
    expireInSeconds: 2 * 60 * 60,
  });

  await boss.work<{ kind?: SyncRequest['kind'] }>(
    CATALOG_SYNC_QUEUE,
    { pollingIntervalSeconds: options.queuePollSeconds ?? 2 },
    async ([job]) => {
      // A second or third attempt opens a run of its own: the request or
      // scheduled run it is retrying is already recorded as failed.
      const kind =
        (job?.retryCount ?? 0) > 0
          ? 'retry'
          : job?.data.kind === 'request'
            ? 'request'
            : 'schedule';
      const outcome = await runCatalogSync({ pool, scryfall, log }, { kind });
      if (outcome.outcome === 'failed') {
        // Thrown so the queue retries. The reason is already in catalog_sync.
        throw new Error(outcome.error);
      }
    },
  );

  let appliedCron: string | undefined | null = null;
  const applySchedule = async () => {
    const cron = syncCron(await readSettings(appDb.global));
    if (cron === appliedCron) return;
    if (cron === undefined) await boss.unschedule(CATALOG_SYNC_QUEUE);
    else await boss.schedule(CATALOG_SYNC_QUEUE, cron, { kind: 'schedule' }, { tz: 'UTC' });
    appliedCron = cron;
    log.info({ cron: cron ?? 'off' }, 'worker: card data sync schedule applied');
  };

  let lastCheckedAt: Date | undefined;
  const enqueueRequested = async () => {
    // A run a stopped worker left open must not hold up the next request.
    const closed = await closeInterruptedRuns(pool);
    if (closed > 0) log.warn({ closed }, 'worker: closed a sync that was interrupted');
    const waiting = await pool.query("SELECT 1 FROM catalog_sync WHERE status = 'queued' LIMIT 1");
    if ((waiting.rowCount ?? 0) > 0) await boss.send(CATALOG_SYNC_QUEUE, { kind: 'request' });
    lastCheckedAt = new Date();
  };

  const sweep = () =>
    sweepAutoRevisions({
      db: appDb,
      // The account directory is the one thing read here as the owning role:
      // there is no account to be yet. Their decks are not readable this way.
      accounts: async () =>
        (await pool.query<{ id: string }>('SELECT id FROM app_user ORDER BY id')).rows.map(
          (row) => row.id,
        ),
      log,
    });
  // One look at a time. A look that outlasts the timer is joined, not
  // doubled: a second one would only wait on the first one's locks.
  let sweeping: Promise<SweepResult> | undefined;
  const takeAutoRevisions = (): Promise<SweepResult> => {
    sweeping ??= sweep().finally(() => {
      sweeping = undefined;
    });
    return sweeping;
  };

  const guarded = (what: string, fn: () => Promise<unknown>) => () => {
    fn().catch((error: unknown) => {
      log.error({ err: error }, `worker: ${what} failed`);
    });
  };

  await applySchedule();
  await enqueueRequested();
  const timers = [
    setInterval(
      guarded('looking for a requested sync', enqueueRequested),
      options.requestPollMs ?? 5_000,
    ),
    setInterval(
      guarded('applying the sync schedule', applySchedule),
      options.schedulePollMs ?? 60_000,
    ),
    setInterval(
      guarded('taking automatic deck revisions', takeAutoRevisions),
      options.autoRevisionPollMs ?? 60_000,
    ),
  ];
  log.info('worker: started');

  return {
    async tick() {
      await applySchedule();
      await enqueueRequested();
    },
    takeAutoRevisions,
    lastCheckedAt: () => lastCheckedAt,
    async stop() {
      for (const timer of timers) clearInterval(timer);
      // Lets a running sync finish, up to the timeout, before closing. One
      // that does not finish is safe to abandon: the next worker closes its
      // record as interrupted, and loading the same file again changes nothing.
      await boss.stop({ graceful: true, timeout: 20_000 });
      await Promise.race([pool.end(), new Promise((resolve) => setTimeout(resolve, 2_000))]);
      await appDb.destroy();
    },
  };
}
