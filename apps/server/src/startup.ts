import pg from 'pg';
import type { Config } from './config.js';
import { loadMigrations, migrateUp, withMigrationLock, type Migration } from './db/migrator.js';
import { ensureAdministrator, type BootstrapResult } from './identity/bootstrap.js';

export interface PreparedDatabase {
  readonly migrations: readonly Migration[];
  readonly appliedNow: readonly Migration[];
  readonly bootstrap: BootstrapResult;
}

export interface ConnectOptions {
  /** How long to keep trying before giving up. */
  readonly waitMs?: number;
  /** Called before each retry. */
  readonly onRetry?: (error: Error) => void;
}

/** Failures that mean "not up yet" rather than "misconfigured". */
const NOT_READY = new Set([
  'ECONNREFUSED',
  'ECONNRESET',
  'ENOTFOUND',
  'EAI_AGAIN',
  'ETIMEDOUT',
  '57P03', // the database system is starting up
]);

/**
 * Connects, waiting for a database that is still starting. Under Compose the
 * database is healthy before the server starts; under Kubernetes the two
 * start together, and exiting on the first refused connection would put the
 * server into a restart back-off for no reason. A wrong password or database
 * name fails at once.
 */
async function connectWhenReady(databaseUrl: string, options: ConnectOptions): Promise<pg.Client> {
  const deadline = Date.now() + (options.waitMs ?? 60_000);
  for (;;) {
    const client = new pg.Client({ connectionString: databaseUrl, connectionTimeoutMillis: 5_000 });
    try {
      await client.connect();
      return client;
    } catch (error) {
      await client.end().catch(() => undefined);
      const code = (error as { code?: string }).code ?? '';
      if (!NOT_READY.has(code) || Date.now() >= deadline) throw error;
      options.onRetry?.(error as Error);
      await new Promise((resolve) => setTimeout(resolve, 1_000));
    }
  }
}

/**
 * Applies pending migrations and nothing else: what the worker and the
 * catalog commands need. They wait for the database the same way the server
 * does, and take the same lock, so it does not matter which process starts
 * first. Creating the first administrator stays the server's job.
 */
export async function migrateDatabase(
  config: Pick<Config, 'databaseUrl'>,
  migrationsDir?: string,
  options: ConnectOptions = {},
): Promise<readonly Migration[]> {
  const migrations = await loadMigrations(migrationsDir);
  const client = await connectWhenReady(config.databaseUrl, options);
  try {
    return await withMigrationLock(client, () => migrateUp(client, migrations));
  } finally {
    await client.end();
  }
}

/**
 * Brings the database to the state the server needs before it listens:
 * migrations applied, an administrator present. Runs on a short-lived
 * connection as the owning role, under a lock, so replicas starting together
 * take turns.
 */
export async function prepareDatabase(
  config: Config,
  migrationsDir?: string,
  options: ConnectOptions = {},
): Promise<PreparedDatabase> {
  const migrations = await loadMigrations(migrationsDir);
  const client = await connectWhenReady(config.databaseUrl, options);
  try {
    return await withMigrationLock(client, async () => {
      const appliedNow = await migrateUp(client, migrations);
      const bootstrap = await ensureAdministrator(client, {
        username: config.adminUsername,
        password: config.adminPassword,
      });
      return { migrations, appliedNow, bootstrap };
    });
  } finally {
    await client.end();
  }
}
