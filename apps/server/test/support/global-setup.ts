import { randomBytes } from 'node:crypto';
import pg from 'pg';
import type { TestProject } from 'vitest/node';
import { loadMigrations, migrateUp } from '../../src/db/migrator.js';

/**
 * Integration tests run against a real PostgreSQL server named by
 * TEST_DATABASE_URL (a superuser connection, used only here).
 *
 * The tests themselves connect as `arcana_test_owner`, a role that is NOT a
 * superuser: it can create databases and roles and nothing more. That is the
 * least-privileged role Arcana supports as DATABASE_URL, and a superuser would
 * hide exactly the mistakes these tests exist to catch, because superusers
 * bypass row-level security and every permission check.
 *
 * Migrations are applied once to a template database; each test file then
 * clones the template, which takes milliseconds.
 */

export interface TestDbInfo {
  /** Connection URL for the owner role, without a database name. */
  readonly ownerUrlBase: string;
  readonly template: string;
}

declare module 'vitest' {
  interface ProvidedContext {
    testDb: TestDbInfo;
  }
}

const OWNER_ROLE = 'arcana_test_owner';
const TEMPLATE = 'arcana_test_template';

export default async function setup(project: TestProject): Promise<() => Promise<void>> {
  const adminUrl = process.env.TEST_DATABASE_URL;
  if (!adminUrl) {
    throw new Error(
      'Integration tests need TEST_DATABASE_URL, a superuser connection to a disposable PostgreSQL server. See README.md.',
    );
  }

  // Generated per run and never written anywhere. Hex, so safe to inline in SQL.
  const ownerPassword = randomBytes(18).toString('hex');
  const admin = new pg.Client({ connectionString: adminUrl });
  await admin.connect();
  try {
    await admin.query(`
      DO $$ BEGIN
        CREATE ROLE ${OWNER_ROLE} LOGIN CREATEDB CREATEROLE NOSUPERUSER NOBYPASSRLS;
      EXCEPTION WHEN duplicate_object THEN NULL; END $$`);
    await admin.query(`ALTER ROLE ${OWNER_ROLE} PASSWORD '${ownerPassword}'`);

    // Clear anything a previous, interrupted run left behind.
    const leftovers = await admin.query<{ datname: string }>(
      "SELECT datname FROM pg_database WHERE datname = $1 OR datname LIKE 'arcana\\_t\\_%'",
      [TEMPLATE],
    );
    for (const { datname } of leftovers.rows) {
      await admin.query(`DROP DATABASE IF EXISTS "${datname}" WITH (FORCE)`);
    }
  } finally {
    await admin.end();
  }

  const base = new URL(adminUrl);
  base.username = OWNER_ROLE;
  base.password = ownerPassword;
  base.pathname = '';
  const ownerUrlBase = base.toString().replace(/\/$/, '');

  const owner = new pg.Client({ connectionString: `${ownerUrlBase}/postgres` });
  await owner.connect();
  try {
    await owner.query(`CREATE DATABASE ${TEMPLATE}`);
  } finally {
    await owner.end();
  }

  const template = new pg.Client({ connectionString: `${ownerUrlBase}/${TEMPLATE}` });
  await template.connect();
  try {
    await migrateUp(template, await loadMigrations());
  } finally {
    await template.end();
  }

  project.provide('testDb', { ownerUrlBase, template: TEMPLATE });

  return async () => {
    const cleanup = new pg.Client({ connectionString: `${ownerUrlBase}/postgres` });
    await cleanup.connect();
    try {
      await cleanup.query(`DROP DATABASE IF EXISTS ${TEMPLATE} WITH (FORCE)`);
    } finally {
      await cleanup.end();
    }
  };
}
