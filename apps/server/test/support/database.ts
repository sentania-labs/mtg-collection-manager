import { randomBytes } from 'node:crypto';
import pg from 'pg';
import { inject } from 'vitest';

export interface TestDatabase {
  /** Connection URL as the owning role: what DATABASE_URL would be. */
  readonly url: string;
  /** Runs `fn` on a fresh connection as the owning role. */
  asOwner<T>(fn: (client: pg.Client) => Promise<T>): Promise<T>;
  drop(): Promise<void>;
}

async function withClient<T>(url: string, fn: (client: pg.Client) => Promise<T>): Promise<T> {
  const client = new pg.Client({ connectionString: url });
  await client.connect();
  try {
    return await fn(client);
  } finally {
    await client.end();
  }
}

/**
 * A private database for one test file. `migrated: true` clones the template
 * that already has every migration applied; `false` gives an empty database
 * for the migration tests.
 */
export async function createTestDatabase(options = { migrated: true }): Promise<TestDatabase> {
  const { ownerUrlBase, template } = inject('testDb');
  const name = `arcana_t_${randomBytes(6).toString('hex')}`;
  await withClient(`${ownerUrlBase}/postgres`, (client) =>
    client.query(
      options.migrated ? `CREATE DATABASE ${name} TEMPLATE ${template}` : `CREATE DATABASE ${name}`,
    ),
  );
  const url = `${ownerUrlBase}/${name}`;
  return {
    url,
    asOwner: (fn) => withClient(url, fn),
    drop: () =>
      withClient(`${ownerUrlBase}/postgres`, async (client) => {
        await client.query(`DROP DATABASE IF EXISTS ${name} WITH (FORCE)`);
      }),
  };
}
