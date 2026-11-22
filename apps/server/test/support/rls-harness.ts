import { randomBytes } from 'node:crypto';
import { sql } from 'kysely';
import pg from 'pg';
import { expect } from 'vitest';
import type { Actor, ActorScope, RuntimeDb } from '../../src/db/runtime.js';

/**
 * The row-level security harness.
 *
 * Two halves. `checkTableProtection` reads the catalog and fails when any
 * table is not protected the way its classification says, or is not
 * classified at all, so a table added by a later migration cannot ship
 * unprotected by accident. `probeOwnerIsolation` then proves the behaviour
 * for one owner-scoped table with real rows and two real accounts.
 *
 * When a migration adds a table: add it to TABLES, and if it is owner-scoped
 * add a `probeOwnerIsolation` call for it in ownership.test.ts.
 */

export type TableClass =
  /** Rows belong to one account. Strict, forced, no exceptions. */
  | 'owner-scoped'
  /** Installation data with its own, deliberately different, policies. */
  | 'installation'
  /** Bookkeeping the application role can only read. */
  | 'read-only'
  | 'private';

export const TABLES: Record<string, TableClass> = {
  session: 'owner-scoped',
  auth_action_token: 'private',
  app_user: 'installation',
  app_setting: 'installation',
  audit_event: 'installation',
  schema_migration: 'read-only',
  // The card catalog: global card data the application role only reads.
  card_set: 'read-only',
  oracle_card: 'read-only',
  printing: 'read-only',
  printing_migration: 'read-only',
  // The record of each sync, and the way an administrator asks for one.
  catalog_sync: 'installation',
  // Inventory: what each account owns, where, and how it got there.
  location: 'owner-scoped',
  inventory_lot: 'owner-scoped',
  physical_copy: 'owner-scoped',
  inventory_ledger: 'owner-scoped',
  import_batch: 'owner-scoped',
  import_row: 'owner-scoped',
  // Decks: the list each one is working on, and its immutable revisions.
  deck: 'owner-scoped',
  deck_entry: 'owner-scoped',
  deck_revision: 'owner-scoped',
  deck_revision_entry: 'owner-scoped',
};

const OWNER_POLICY = '(owner_id = app_actor_id())';

const IS_ADMIN = '( SELECT app_actor_is_admin() AS app_actor_is_admin)';
const SELF_OR_ADMIN = `((id = app_actor_id()) OR ${IS_ADMIN})`;
const ADMIN_AS_SELF = `(${IS_ADMIN} AND (updated_by = app_actor_id()))`;
const ADMIN_QUEUES_OWN_SYNC = `(${IS_ADMIN} AND (requested_by = app_actor_id()) AND (status = 'queued'::text) AND (trigger = 'manual'::text))`;

interface PolicyShape {
  cmd: string;
  qual: string | null;
  with_check: string | null;
}

/**
 * The exact protection of each installation table, as PostgreSQL reports it.
 * Any change to one of these policies, or to whether it is forced, has to be
 * made here as well, on purpose.
 */
const INSTALLATION: Record<string, { forced: boolean; policies: Record<string, PolicyShape> }> = {
  app_user: {
    // Not forced: see the "Tables that are not owner-scoped" section of ADR 0002.
    forced: false,
    policies: {
      app_user_select: { cmd: 'SELECT', qual: SELF_OR_ADMIN, with_check: null },
      app_user_insert: { cmd: 'INSERT', qual: null, with_check: IS_ADMIN },
      app_user_update: { cmd: 'UPDATE', qual: SELF_OR_ADMIN, with_check: SELF_OR_ADMIN },
    },
  },
  app_setting: {
    forced: true,
    policies: {
      app_setting_select: { cmd: 'SELECT', qual: 'app_session_is_trusted()', with_check: null },
      app_setting_insert: { cmd: 'INSERT', qual: null, with_check: ADMIN_AS_SELF },
      app_setting_update: { cmd: 'UPDATE', qual: IS_ADMIN, with_check: ADMIN_AS_SELF },
    },
  },
  audit_event: {
    forced: true,
    policies: {
      audit_event_insert: { cmd: 'INSERT', qual: null, with_check: '(actor_id = app_actor_id())' },
      audit_event_select: { cmd: 'SELECT', qual: IS_ADMIN, with_check: null },
    },
  },
  catalog_sync: {
    // Not forced: the worker updates these rows as the owning role. See ADR 0003.
    forced: false,
    policies: {
      catalog_sync_select: { cmd: 'SELECT', qual: 'app_session_is_trusted()', with_check: null },
      catalog_sync_insert: { cmd: 'INSERT', qual: null, with_check: ADMIN_QUEUES_OWN_SYNC },
    },
  },
};

interface TableFacts {
  name: string;
  rls_enabled: boolean;
  rls_forced: boolean;
  owner_id_type: string | null;
  owner_id_not_null: boolean | null;
  owned_by_app_role: boolean;
}

interface PolicyFacts {
  tablename: string;
  policyname: string;
  cmd: string;
  roles: string[];
  qual: string | null;
  with_check: string | null;
}

export async function checkTableProtection(owner: pg.Client): Promise<void> {
  const role = await owner.query<{
    rolsuper: boolean;
    rolbypassrls: boolean;
    rolcanlogin: boolean;
    rolcreaterole: boolean;
    rolcreatedb: boolean;
  }>(
    "SELECT rolsuper, rolbypassrls, rolcanlogin, rolcreaterole, rolcreatedb FROM pg_roles WHERE rolname = 'arcana_app'",
  );
  expect(role.rows, 'the arcana_app role exists').toHaveLength(1);
  expect(role.rows[0], 'arcana_app has no special attributes').toEqual({
    rolsuper: false,
    rolbypassrls: false,
    rolcanlogin: false,
    rolcreaterole: false,
    rolcreatedb: false,
  });

  const tables = await owner.query<TableFacts>(`
    SELECT c.relname AS name,
           c.relrowsecurity AS rls_enabled,
           c.relforcerowsecurity AS rls_forced,
           format_type(a.atttypid, a.atttypmod) AS owner_id_type,
           a.attnotnull AS owner_id_not_null,
           pg_get_userbyid(c.relowner) = 'arcana_app' AS owned_by_app_role
      FROM pg_class c
      JOIN pg_namespace n ON n.oid = c.relnamespace
      LEFT JOIN pg_attribute a
        ON a.attrelid = c.oid AND a.attname = 'owner_id' AND NOT a.attisdropped
     WHERE n.nspname = 'public' AND c.relkind IN ('r', 'p')
     ORDER BY c.relname`);
  const policies = await owner.query<PolicyFacts>(
    `SELECT tablename, policyname, cmd, roles::text[] AS roles, qual, with_check
       FROM pg_policies WHERE schemaname = 'public'`,
  );
  const grants = await owner.query<{ table_name: string; privilege_type: string }>(
    `SELECT table_name, privilege_type FROM information_schema.role_table_grants
      WHERE grantee = 'arcana_app' AND table_schema = 'public'`,
  );

  expect(
    tables.rows.map((t) => t.name),
    'every table is classified in the RLS harness (test/support/rls-harness.ts)',
  ).toEqual(Object.keys(TABLES).sort());

  for (const table of tables.rows) {
    const tableClass = TABLES[table.name];
    const tablePolicies = policies.rows.filter((p) => p.tablename === table.name);
    const privileges = grants.rows
      .filter((g) => g.table_name === table.name)
      .map((g) => g.privilege_type);

    expect(table.owned_by_app_role, `${table.name} is not owned by arcana_app`).toBe(false);
    for (const forbidden of ['TRUNCATE', 'REFERENCES', 'TRIGGER']) {
      expect(privileges, `arcana_app cannot ${forbidden} ${table.name}`).not.toContain(forbidden);
    }
    for (const policy of tablePolicies) {
      expect(policy.roles, `${table.name}.${policy.policyname} applies to arcana_app only`).toEqual(
        ['arcana_app'],
      );
    }

    if (table.owner_id_type !== null) {
      expect(tableClass, `${table.name} has owner_id, so it must be owner-scoped`).toBe(
        'owner-scoped',
      );
    }

    if (tableClass === 'owner-scoped') {
      expect(table.owner_id_type, `${table.name}.owner_id is a uuid`).toBe('uuid');
      expect(table.owner_id_not_null, `${table.name}.owner_id is NOT NULL`).toBe(true);
      expect(table.rls_enabled, `${table.name} has row-level security enabled`).toBe(true);
      expect(table.rls_forced, `${table.name} has row-level security forced`).toBe(true);
      expect(
        tablePolicies.map(({ policyname, cmd, qual, with_check }) => ({
          policyname,
          cmd,
          qual,
          with_check,
        })),
        `${table.name} has exactly the standard owner policy`,
      ).toEqual([
        { policyname: 'owner_isolation', cmd: 'ALL', qual: OWNER_POLICY, with_check: OWNER_POLICY },
      ]);
    } else if (tableClass === 'installation') {
      const expected = INSTALLATION[table.name];
      expect(expected, `${table.name} has its protection pinned in the harness`).toBeDefined();
      expect(table.rls_enabled, `${table.name} has row-level security enabled`).toBe(true);
      expect(table.rls_forced, `${table.name} row-level security forced`).toBe(expected?.forced);
      expect(
        Object.fromEntries(
          tablePolicies.map(({ policyname, cmd, qual, with_check }) => [
            policyname,
            { cmd, qual, with_check },
          ]),
        ),
        `${table.name} has exactly its pinned policies`,
      ).toEqual(expected?.policies);
    } else if (tableClass === 'private') {
      expect(privileges, `${table.name} has no direct application grants`).toEqual([]);
    } else {
      expect(privileges, `${table.name} is read-only to arcana_app`).toEqual(['SELECT']);
    }
  }
}

async function count(scope: ActorScope, table: string, id: string): Promise<number> {
  const result = await sql<{ n: string }>`
    SELECT count(*) AS n FROM ${sql.table(table)} WHERE id = ${id}
  `.execute(scope.trx);
  return Number(result.rows[0]?.n ?? 0);
}

/**
 * Proves isolation for one owner-scoped table using deliberately unfiltered
 * SQL: no `WHERE owner_id`, exactly the mistake row-level security has to
 * survive. `seed` inserts a row owned by the scope's actor and returns its id;
 * `insertFor` tries to insert a row owned by the given account. `deletable`
 * is false for a table nobody may delete from: the attempt must then be
 * refused outright, whoever's row it is aimed at.
 */
export async function probeOwnerIsolation(options: {
  db: RuntimeDb;
  owner: pg.Client;
  table: string;
  alice: Actor;
  bob: Actor;
  seed: (scope: ActorScope) => Promise<string>;
  insertFor: (scope: ActorScope, ownerId: string) => Promise<unknown>;
  deletable?: boolean;
}): Promise<void> {
  const { db, table, alice, bob } = options;
  const tableRef = sql.table(table);
  const aliceRow = await db.withActor(alice, options.seed);
  const bobRow = await db.withActor(bob, options.seed);

  // Each account sees its own row and not the other's.
  expect(await db.withActor(alice, (s) => count(s, table, aliceRow))).toBe(1);
  expect(await db.withActor(alice, (s) => count(s, table, bobRow))).toBe(0);
  expect(await db.withActor(bob, (s) => count(s, table, aliceRow))).toBe(0);

  // An unfiltered read returns only the actor's rows.
  const visible = await db.withActor(bob, (s) =>
    sql<{ owner_id: string }>`SELECT owner_id FROM ${tableRef}`.execute(s.trx),
  );
  expect(new Set(visible.rows.map((r) => r.owner_id))).toEqual(new Set([bob.userId]));

  // Bob cannot delete Alice's row.
  const deleteAlices = () =>
    db.withActor(bob, (s) => sql`DELETE FROM ${tableRef} WHERE id = ${aliceRow}`.execute(s.trx));
  if (options.deletable ?? true) {
    expect((await deleteAlices()).numAffectedRows ?? 0n).toBe(0n);
  } else {
    await expect(deleteAlices()).rejects.toThrow(/permission denied/);
  }
  expect(await db.withActor(alice, (s) => count(s, table, aliceRow))).toBe(1);

  // Bob cannot create a row that belongs to Alice.
  await expect(db.withActor(bob, (s) => options.insertFor(s, alice.userId))).rejects.toThrow(
    /row-level security/,
  );

  // With no actor at all, the application role sees nothing.
  const anonymous = await sql<{ n: string }>`SELECT count(*) AS n FROM ${tableRef}`.execute(
    db.global,
  );
  expect(Number(anonymous.rows[0]?.n)).toBe(0);

  // Neither does the role that owns the table, because the policy is forced.
  const asOwner = await options.owner.query<{ n: string }>(`SELECT count(*) AS n FROM "${table}"`);
  expect(Number(asOwner.rows[0]?.n)).toBe(0);

  // The rows are really there: an actor still sees its own.
  expect(await db.withActor(bob, (s) => count(s, table, bobRow))).toBe(1);
}

/**
 * Runs `fn` as the login role of a different Arcana installation on the same
 * PostgreSQL server: a role that is allowed to become `arcana_app`, because
 * that role name is shared server-wide, but that does not own this database's
 * tables. `fn` gets a connection that has already switched to `arcana_app`.
 */
export async function asForeignInstallation<T>(
  owner: pg.Client,
  databaseUrl: string,
  fn: (client: pg.Client) => Promise<T>,
): Promise<T> {
  const role = `arcana_t_foreign_${randomBytes(6).toString('hex')}`;
  const password = randomBytes(18).toString('hex');
  await owner.query(`CREATE ROLE ${role} LOGIN PASSWORD '${password}'`);
  try {
    await owner.query(`GRANT arcana_app TO ${role} WITH SET TRUE, INHERIT FALSE`);
    const url = new URL(databaseUrl);
    url.username = role;
    url.password = password;
    const client = new pg.Client({ connectionString: url.toString() });
    await client.connect();
    try {
      await client.query('SET ROLE arcana_app');
      return await fn(client);
    } finally {
      await client.end();
    }
  } finally {
    await owner.query(`DROP ROLE IF EXISTS ${role}`);
  }
}
