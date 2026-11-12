import { parseArgs } from 'node:util';
import pg from 'pg';
import { buildApp } from './api/app.js';
import { ConfigError, loadConfig } from './config.js';
import {
  latestVersion,
  loadMigrations,
  migrateDown,
  migrateUp,
  MigrationError,
  migrationStatus,
  withMigrationLock,
} from './db/migrator.js';
import { RuntimeDb } from './db/runtime.js';
import { ScryfallClient } from './catalog/scryfall-client.js';
import { runCatalogSync } from './catalog/sync.js';
import { BootstrapError } from './identity/bootstrap.js';
import { deriveKey } from './identity/tokens.js';
import { createLogger, type Logger } from './platform/logger.js';
import { USER_AGENT } from './platform/version.js';
import { startWorkerHealthServer } from './platform/worker-health.js';
import { migrateDatabase, prepareDatabase } from './startup.js';
import { startWorker } from './worker.js';

const USAGE = `Usage:
  arcana serve [--host 0.0.0.0] [--port 8080]   Migrate, provision, and serve.
  arcana worker [--host 0.0.0.0] [--port 8080]  Run background jobs: the card data sync
                                                and automatic deck revisions. Listens
                                                only to answer health checks.
  arcana catalog sync [--force]                 Refresh card data from Scryfall now, in this
                                                process. --force loads the file even when it
                                                is the one already loaded.
  arcana catalog load --file <path>             Load a Scryfall Default Cards bulk file
                                                (.jsonl or .jsonl.gz) from disk.
  arcana migrate up                             Apply pending migrations.
  arcana migrate down --to <version> --yes      Revert to a version (0 reverts all).
                                                DESTROYS the data in what it reverts.
  arcana migrate status                         Show applied and pending migrations.`;

/** A command line that cannot be carried out as given. */
class UsageError extends Error {
  override readonly name = 'UsageError';
}

async function serve(log: Logger, flags: { host: string; port: number }): Promise<void> {
  const config = loadConfig();

  const prepared = await prepareDatabase(config, undefined, {
    onRetry: (error) => {
      log.warn({ reason: error.message }, 'database not ready yet; retrying');
    },
  });
  for (const migration of prepared.appliedNow) {
    log.info({ version: migration.version, name: migration.name }, 'migration applied');
  }

  const db = new RuntimeDb(config.databaseUrl, {
    onPoolError: (error) => {
      log.error({ err: error }, 'idle database connection failed');
    },
  });

  if (prepared.bootstrap.outcome === 'created') {
    log.info(
      { username: prepared.bootstrap.username },
      'first administrator created from ADMIN_USERNAME and ADMIN_PASSWORD',
    );
  } else if (prepared.bootstrap.credentialsIgnored) {
    log.info(
      'an administrator already exists; ADMIN_USERNAME and ADMIN_PASSWORD are ignored and can be removed',
    );
  }

  const app = await buildApp({
    db,
    sessionKey: deriveKey(config.appSecret, 'session-token'),
    expectedMigration: latestVersion(prepared.migrations),
    logger: log,
    trustedProxyHops: config.trustedProxyHops,
    imageCacheDir: config.imageCacheDir,
    adminExists: true,
  });

  let stopping = false;
  const stop = (signal: string) => {
    if (stopping) return;
    stopping = true;
    log.info({ signal }, 'shutting down');
    app
      .close()
      .then(() => db.destroy())
      .then(
        () => process.exit(0),
        (error: unknown) => {
          log.error({ err: error }, 'shutdown failed');
          process.exit(1);
        },
      );
  };
  process.on('SIGTERM', stop);
  process.on('SIGINT', stop);

  await app.listen({ host: flags.host, port: flags.port });
}

async function worker(log: Logger, flags: { host: string; port: number }): Promise<void> {
  const config = loadConfig();
  const applied = await migrateDatabase(config, undefined, {
    onRetry: (error) => {
      log.warn({ reason: error.message }, 'database not ready yet; retrying');
    },
  });
  for (const migration of applied) {
    log.info({ version: migration.version, name: migration.name }, 'migration applied');
  }

  const running = await startWorker({ databaseUrl: config.databaseUrl, logger: log });
  const health = await startWorkerHealthServer(running, flags);
  log.info({ host: flags.host, port: health.port }, 'worker: answering health checks');

  let stopping = false;
  const stop = (signal: string) => {
    if (stopping) return;
    stopping = true;
    log.info({ signal }, 'shutting down');
    Promise.all([health.close(), running.stop()]).then(
      () => process.exit(0),
      (error: unknown) => {
        log.error({ err: error }, 'shutdown failed');
        process.exit(1);
      },
    );
  };
  process.on('SIGTERM', stop);
  process.on('SIGINT', stop);
}

/** Runs one card data sync in this process, from Scryfall or from a file, and exits. */
async function catalog(
  log: Logger,
  action: string | undefined,
  flags: { file: string | undefined; force: boolean },
): Promise<void> {
  if (action !== 'sync' && action !== 'load') throw new UsageError(USAGE);
  if (action === 'load' && flags.file === undefined) {
    throw new UsageError('catalog load needs --file <path to a Default Cards bulk file>');
  }
  const config = loadConfig();
  await migrateDatabase(config);

  const pool = new pg.Pool({ connectionString: config.databaseUrl, max: 1 });
  try {
    const outcome = await runCatalogSync(
      { pool, scryfall: new ScryfallClient({ userAgent: USER_AGENT }), log },
      action === 'load' ? { kind: 'cli', file: flags.file } : { kind: 'cli', force: flags.force },
    );
    if (outcome.outcome === 'busy') {
      throw new UsageError(
        'Another process is running a card data sync. Try again when it is done.',
      );
    }
    if (outcome.outcome === 'failed') process.exitCode = 1;
  } finally {
    await pool.end();
  }
}

async function migrate(
  log: Logger,
  action: string | undefined,
  flags: { to: string | undefined; yes: boolean },
) {
  const { to } = flags;
  const config = loadConfig();
  const migrations = await loadMigrations();
  const client = new pg.Client({ connectionString: config.databaseUrl });
  await client.connect();
  try {
    await withMigrationLock(client, async () => {
      if (action === 'up') {
        const applied = await migrateUp(client, migrations);
        log.info({ applied: applied.map((m) => m.version) }, 'migrate up finished');
      } else if (action === 'down') {
        const target = Number(to);
        if (to === undefined || !Number.isInteger(target) || target < 0) {
          throw new MigrationError('migrate down needs --to <version>; use --to 0 to revert all');
        }
        if (!flags.yes) {
          throw new MigrationError(
            'migrate down drops tables and the data in them, and cannot be undone. ' +
              'Take a backup, then repeat the command with --yes.',
          );
        }
        const reverted = await migrateDown(client, migrations, target);
        log.info({ reverted: reverted.map((m) => m.version) }, 'migrate down finished');
      } else if (action === 'status') {
        const status = await migrationStatus(client, migrations);
        log.info(
          {
            applied: status.applied.map((m) => m.version),
            pending: status.pending.map((m) => m.version),
          },
          'migration status',
        );
      } else {
        throw new MigrationError(USAGE);
      }
    });
  } finally {
    await client.end();
  }
}

async function main(): Promise<void> {
  const log = createLogger();
  const { positionals, values } = parseArgs({
    allowPositionals: true,
    options: {
      host: { type: 'string', default: '0.0.0.0' },
      port: { type: 'string', default: '8080' },
      to: { type: 'string' },
      yes: { type: 'boolean', default: false },
      file: { type: 'string' },
      force: { type: 'boolean', default: false },
    },
  });

  try {
    const [command, action] = positionals;
    const port = Number(values.port);
    if (!Number.isInteger(port) || port < 1 || port > 65535) {
      throw new ConfigError('--port must be a number from 1 to 65535');
    }
    if (command === 'serve') {
      await serve(log, { host: values.host, port });
    } else if (command === 'worker') {
      await worker(log, { host: values.host, port });
    } else if (command === 'catalog') {
      await catalog(log, action, { file: values.file, force: values.force });
    } else if (command === 'migrate') {
      await migrate(log, action, { to: values.to, yes: values.yes });
    } else {
      process.stderr.write(`${USAGE}\n`);
      process.exitCode = 2;
    }
  } catch (error) {
    if (
      error instanceof ConfigError ||
      error instanceof BootstrapError ||
      error instanceof MigrationError ||
      error instanceof UsageError
    ) {
      // Expected operator-facing failures: say what is wrong, no stack trace.
      log.fatal(error.message);
    } else {
      log.fatal({ err: error }, 'startup failed');
    }
    process.exitCode = 1;
  }
}

await main();
