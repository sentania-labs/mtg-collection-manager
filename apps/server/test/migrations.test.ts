import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type pg from 'pg';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import {
  DEFAULT_MIGRATIONS_DIR,
  latestVersion,
  loadMigrations,
  migrateDown,
  migrateUp,
  MigrationError,
  migrationStatus,
  type Migration,
} from '../src/db/migrator.js';
import { createTestDatabase, type TestDatabase } from './support/database.js';

/** Everything a migration can create in the public schema, by kind. */
async function schemaObjects(client: pg.Client) {
  const tables = await client.query<{ name: string }>(
    "SELECT tablename AS name FROM pg_tables WHERE schemaname = 'public' ORDER BY 1",
  );
  const functions = await client.query<{ name: string }>(
    `SELECT p.proname AS name FROM pg_proc p
       JOIN pg_namespace n ON n.oid = p.pronamespace
      WHERE n.nspname = 'public' ORDER BY 1`,
  );
  const policies = await client.query<{ name: string }>(
    "SELECT policyname AS name FROM pg_policies WHERE schemaname = 'public' ORDER BY 1",
  );
  const grants = await client.query<{ name: string }>(
    `SELECT DISTINCT table_name AS name FROM information_schema.role_table_grants
      WHERE grantee = 'arcana_app' AND table_schema = 'public' ORDER BY 1`,
  );
  const names = (result: { rows: { name: string }[] }) => result.rows.map((row) => row.name);
  return {
    tables: names(tables),
    functions: names(functions),
    policies: names(policies),
    grantedTables: names(grants),
  };
}

describe('migrations', () => {
  let database: TestDatabase;
  let migrations: Migration[];

  beforeAll(async () => {
    database = await createTestDatabase({ migrated: false });
    migrations = await loadMigrations();
  });

  afterAll(async () => {
    await database.drop();
  });

  it('ships at least one migration, numbered from 1 without gaps', () => {
    expect(migrations.length).toBeGreaterThan(0);
    expect(migrations.map((m) => m.version)).toEqual(migrations.map((_, index) => index + 1));
  });

  it('applies every migration to an empty database', async () => {
    await database.asOwner(async (client) => {
      const applied = await migrateUp(client, migrations);
      expect(applied.map((m) => m.version)).toEqual(migrations.map((m) => m.version));

      const objects = await schemaObjects(client);
      expect(objects.tables).toEqual([
        'app_setting',
        'app_user',
        'audit_event',
        'auth_action_token',
        'card_set',
        'catalog_sync',
        'deck',
        'deck_entry',
        'deck_revision',
        'deck_revision_entry',
        'import_batch',
        'import_row',
        'inventory_ledger',
        'inventory_lot',
        'location',
        'oracle_card',
        'physical_copy',
        'printing',
        'printing_migration',
        'schema_migration',
        'session',
      ]);

      const status = await migrationStatus(client, migrations);
      expect(status.pending).toEqual([]);
      expect(status.applied.at(-1)?.version).toBe(latestVersion(migrations));
    });
  });

  it('does nothing when run again', async () => {
    await database.asOwner(async (client) => {
      expect(await migrateUp(client, migrations)).toEqual([]);
    });
  });

  it('reverts every migration, leaving nothing behind but the ledger', async () => {
    await database.asOwner(async (client) => {
      const reverted = await migrateDown(client, migrations, 0);
      expect(reverted.map((m) => m.version)).toEqual(migrations.map((m) => m.version).reverse());

      expect(await schemaObjects(client)).toEqual({
        tables: ['schema_migration'],
        functions: [],
        policies: [],
        grantedTables: [],
      });
      const status = await migrationStatus(client, migrations);
      expect(status.applied).toEqual([]);
    });
  });

  it('applies again after a full revert, producing the same schema', async () => {
    await database.asOwner(async (client) => {
      await migrateUp(client, migrations);
      const first = await schemaObjects(client);
      await migrateDown(client, migrations, 0);
      await migrateUp(client, migrations);
      expect(await schemaObjects(client)).toEqual(first);
    });
  });

  it('reverts only down to the requested version', async () => {
    await database.asOwner(async (client) => {
      const latest = latestVersion(migrations);
      expect(await migrateDown(client, migrations, latest)).toEqual([]);
      const status = await migrationStatus(client, migrations);
      expect(status.applied.length).toBe(migrations.length);
    });
  });

  it('refuses to run when an applied migration has been edited', async () => {
    const edited = migrations.map((m, index) =>
      index === 0 ? { ...m, checksum: 'f'.repeat(64) } : m,
    );
    await database.asOwner(async (client) => {
      await expect(migrateUp(client, edited)).rejects.toThrow(/has changed since it was applied/);
    });
  });

  it('refuses to run against a database migrated by a newer build', async () => {
    await database.asOwner(async (client) => {
      await expect(migrateUp(client, [])).rejects.toThrow(/newer version of Arcana/);
    });
  });

  it('rolls a failed migration back completely', async () => {
    const broken: Migration = {
      version: migrations.length + 1,
      name: 'broken',
      upSql: 'CREATE TABLE half_made (id integer); SELECT 1 / 0;',
      downSql: 'DROP TABLE half_made;',
      checksum: '0'.repeat(64),
    };
    await database.asOwner(async (client) => {
      await expect(migrateUp(client, [...migrations, broken])).rejects.toThrow(/division by zero/);
      const objects = await schemaObjects(client);
      expect(objects.tables).not.toContain('half_made');
      const status = await migrationStatus(client, migrations);
      expect(status.applied.length).toBe(migrations.length);
    });
  });
});

describe('administrator data upgrade', () => {
  it('preserves existing owned data and accounts for it when upgrading', async () => {
    const database = await createTestDatabase({ migrated: false });
    try {
      const migrations = await loadMigrations();
      await database.asOwner(async (client) => {
        await migrateUp(
          client,
          migrations.filter((migration) => migration.version <= 5),
        );
        const row = await client.query<{ id: string }>(
          "INSERT INTO app_user(username, role, password_hash) VALUES ('oldadmin', 'admin', 'hash') RETURNING id",
        );
        const id = row.rows[0]?.id ?? '';
        await client.query('BEGIN');
        await client.query('SET LOCAL ROLE arcana_app');
        await client.query("SELECT set_config('app.user_id', $1, true)", [id]);
        await client.query(
          "INSERT INTO location(owner_id, name, kind) VALUES ($1, 'Old binder', 'binder')",
          [id],
        );
        await client.query('COMMIT');
        await migrateUp(client, migrations);
        const updated = await client.query<{ role: string; owned_data_count: string }>(
          'SELECT role, owned_data_count FROM app_user WHERE id = $1',
          [id],
        );
        expect(updated.rows[0]).toEqual({ role: 'admin', owned_data_count: '1' });
        await client.query('BEGIN');
        await client.query('SET LOCAL ROLE arcana_app');
        await client.query("SELECT set_config('app.user_id', $1, true)", [id]);
        const locations = await client.query<{ name: string }>('SELECT name FROM location');
        expect(locations.rows).toEqual([{ name: 'Old binder' }]);
        await client.query('ROLLBACK');
      });
    } finally {
      await database.drop();
    }
  });
});

describe('migration files', () => {
  let dir: string;

  beforeAll(async () => {
    dir = await mkdtemp(join(tmpdir(), 'arcana-migrations-'));
  });

  afterAll(async () => {
    await rm(dir, { recursive: true, force: true });
  });

  it('rejects a migration with no down file', async () => {
    await writeFile(join(dir, '0001_only_up.up.sql'), 'SELECT 1;');
    await expect(loadMigrations(dir)).rejects.toThrow(MigrationError);
    await rm(join(dir, '0001_only_up.up.sql'));
  });

  it('rejects a gap in the numbering', async () => {
    for (const name of ['0001_a.up.sql', '0001_a.down.sql', '0003_c.up.sql', '0003_c.down.sql']) {
      await writeFile(join(dir, name), 'SELECT 1;');
    }
    await expect(loadMigrations(dir)).rejects.toThrow(/without gaps/);
  });

  it('checksums the up file', async () => {
    const [first] = await loadMigrations();
    const upFile = await readFile(join(DEFAULT_MIGRATIONS_DIR, '0001_identity.up.sql'), 'utf8');
    expect(first?.upSql).toBe(upFile);
    expect(first?.checksum).toMatch(/^[0-9a-f]{64}$/);
  });
});
