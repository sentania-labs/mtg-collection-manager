import { createHash } from 'node:crypto';
import { readdir, readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import type pg from 'pg';

/**
 * A small runner for plain SQL migrations.
 *
 * Each migration is a pair of files, `NNNN_name.up.sql` and `NNNN_name.down.sql`,
 * numbered from 0001 without gaps. Each file runs in its own transaction.
 * Applied migrations are recorded in `schema_migration` with a checksum of the
 * up file, so an edit to a migration that has already run is detected instead
 * of silently ignored.
 */

export interface Migration {
  readonly version: number;
  readonly name: string;
  readonly upSql: string;
  readonly downSql: string;
  readonly checksum: string;
}

export interface AppliedMigration {
  readonly version: number;
  readonly name: string;
  readonly checksum: string;
}

export interface MigrationStatus {
  readonly applied: readonly AppliedMigration[];
  readonly pending: readonly Migration[];
}

export class MigrationError extends Error {
  override readonly name = 'MigrationError';
}

export const DEFAULT_MIGRATIONS_DIR = fileURLToPath(new URL('../../migrations', import.meta.url));

/** Any constant works; it only has to be the same in every Arcana process. */
const MIGRATION_LOCK_KEY = 4_117_230_001;

const FILE_PATTERN = /^(\d{4})_([a-z0-9_]+)\.(up|down)\.sql$/;

export async function loadMigrations(dir: string = DEFAULT_MIGRATIONS_DIR): Promise<Migration[]> {
  const found = new Map<number, { name: string; up?: string; down?: string }>();
  for (const file of (await readdir(dir)).sort()) {
    const match = FILE_PATTERN.exec(file);
    if (!match) {
      throw new MigrationError(`Unexpected file in migrations directory: ${file}`);
    }
    const version = Number(match[1]);
    const name = match[2] ?? '';
    const direction = match[3] === 'up' ? 'up' : 'down';
    const entry = found.get(version) ?? { name };
    if (entry.name !== name) {
      throw new MigrationError(`Migration ${version} has two names: ${entry.name} and ${name}`);
    }
    entry[direction] = await readFile(join(dir, file), 'utf8');
    found.set(version, entry);
  }

  const versions = [...found.keys()].sort((a, b) => a - b);
  return versions.map((version, index) => {
    const entry = found.get(version);
    if (version !== index + 1) {
      throw new MigrationError(
        `Migrations must be numbered from 0001 without gaps; found ${version}`,
      );
    }
    if (entry?.up === undefined || entry.down === undefined) {
      throw new MigrationError(`Migration ${version} needs both an .up.sql and a .down.sql file`);
    }
    return {
      version,
      name: entry.name,
      upSql: entry.up,
      downSql: entry.down,
      checksum: createHash('sha256').update(entry.up).digest('hex'),
    };
  });
}

export function latestVersion(migrations: readonly Migration[]): number {
  return migrations.at(-1)?.version ?? 0;
}

/**
 * Runs `fn` while holding a session-level advisory lock, so two processes
 * starting together (two replicas, or a server and a CLI) do not migrate or
 * provision at the same time.
 */
export async function withMigrationLock<T>(client: pg.Client, fn: () => Promise<T>): Promise<T> {
  await client.query('SELECT pg_advisory_lock($1)', [MIGRATION_LOCK_KEY]);
  try {
    return await fn();
  } finally {
    await client.query('SELECT pg_advisory_unlock($1)', [MIGRATION_LOCK_KEY]);
  }
}

async function ensureLedger(client: pg.Client): Promise<void> {
  await client.query(`
    CREATE TABLE IF NOT EXISTS schema_migration (
      version    integer     PRIMARY KEY,
      name       text        NOT NULL,
      checksum   text        NOT NULL,
      applied_at timestamptz NOT NULL DEFAULT now()
    )`);
}

async function readApplied(client: pg.Client): Promise<AppliedMigration[]> {
  const result = await client.query<AppliedMigration>(
    'SELECT version, name, checksum FROM schema_migration ORDER BY version',
  );
  return result.rows;
}

/** Checks that what the database has applied is a prefix of what this build ships. */
function reconcile(
  migrations: readonly Migration[],
  applied: readonly AppliedMigration[],
): MigrationStatus {
  applied.forEach((row, index) => {
    const known = migrations[index];
    if (known?.version !== row.version) {
      throw new MigrationError(
        `The database has migration ${row.version} (${row.name}) applied, which this build does not ship. ` +
          'It was migrated by a newer version of Arcana.',
      );
    }
    if (known.checksum !== row.checksum) {
      throw new MigrationError(
        `Migration ${row.version} (${row.name}) has changed since it was applied. ` +
          'Applied migrations must not be edited; add a new migration instead.',
      );
    }
  });
  return { applied, pending: migrations.slice(applied.length) };
}

async function inTransaction(client: pg.Client, fn: () => Promise<void>): Promise<void> {
  await client.query('BEGIN');
  try {
    await fn();
    await client.query('COMMIT');
  } catch (error) {
    await client.query('ROLLBACK');
    throw error;
  }
}

export async function migrationStatus(
  client: pg.Client,
  migrations: readonly Migration[],
): Promise<MigrationStatus> {
  await ensureLedger(client);
  return reconcile(migrations, await readApplied(client));
}

/** Applies every pending migration. Returns the ones it applied. The caller holds the lock. */
export async function migrateUp(
  client: pg.Client,
  migrations: readonly Migration[],
): Promise<Migration[]> {
  const { pending } = await migrationStatus(client, migrations);
  for (const migration of pending) {
    await inTransaction(client, async () => {
      await client.query(migration.upSql);
      await client.query(
        'INSERT INTO schema_migration (version, name, checksum) VALUES ($1, $2, $3)',
        [migration.version, migration.name, migration.checksum],
      );
    });
  }
  return [...pending];
}

/**
 * Reverts applied migrations, newest first, until `toVersion` is the newest one
 * left (0 reverts everything). Returns the ones it reverted. The caller holds the lock.
 */
export async function migrateDown(
  client: pg.Client,
  migrations: readonly Migration[],
  toVersion: number,
): Promise<Migration[]> {
  const { applied } = await migrationStatus(client, migrations);
  const reverted: Migration[] = [];
  for (const row of [...applied].reverse()) {
    if (row.version <= toVersion) break;
    const migration = migrations[row.version - 1];
    if (!migration) throw new MigrationError(`No down migration for version ${row.version}`);
    await inTransaction(client, async () => {
      await client.query(migration.downSql);
      await client.query('DELETE FROM schema_migration WHERE version = $1', [migration.version]);
    });
    reverted.push(migration);
  }
  return reverted;
}
