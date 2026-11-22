import { randomBytes } from 'node:crypto';
import { Writable } from 'node:stream';
import { pino } from 'pino';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { buildApp } from '../src/api/app.js';
import { DEFAULT_IMAGE_CACHE_DIR, type Config } from '../src/config.js';
import { RuntimeDb } from '../src/db/runtime.js';
import { BootstrapError } from '../src/identity/bootstrap.js';
import { deriveKey } from '../src/identity/tokens.js';
import { loggerOptions } from '../src/platform/logger.js';
import { prepareDatabase } from '../src/startup.js';
import { discardLogger, generatePassword, startTestApp, type TestApp } from './support/app.js';
import { createTestDatabase, type TestDatabase } from './support/database.js';

interface OpenApi {
  openapi: string;
  paths: Record<string, Record<string, { requestBody?: unknown; responses: object }>>;
  components: { securitySchemes: Record<string, unknown> };
}

describe('health', () => {
  let t: TestApp;

  beforeAll(async () => {
    t = await startTestApp();
  });

  afterAll(async () => {
    await t.close();
  });

  it('/healthz says the process is alive, with no sign-in', async () => {
    const response = await t.app.inject({ method: 'GET', url: '/healthz' });
    expect(response.statusCode).toBe(200);
    expect(response.json()).toEqual({ status: 'ok' });
  });

  it('/readyz says the instance can serve when the schema is current', async () => {
    const response = await t.app.inject({ method: 'GET', url: '/readyz' });
    expect(response.statusCode).toBe(200);
    expect(response.json()).toEqual({ status: 'ready' });
  });

  it('/readyz reports not ready when the schema is behind this build', async () => {
    const ahead = await buildApp({
      db: t.db,
      sessionKey: randomBytes(32),
      expectedMigration: 9999,
      logger: discardLogger(),
    });
    const response = await ahead.inject({ method: 'GET', url: '/readyz' });
    expect(response.statusCode).toBe(503);
    expect(response.json()).toEqual({ status: 'unavailable', reason: 'migrations' });
    // Liveness is unaffected: the process should not be restarted for this.
    expect((await ahead.inject({ method: 'GET', url: '/healthz' })).statusCode).toBe(200);
    await ahead.close();
  });

  it('/readyz reports not ready when the database is unreachable', async () => {
    // The app reads its settings while it is being built, so it needs a
    // database then. Losing the database afterwards is what is under test.
    const database = await createTestDatabase();
    const unreachable = new RuntimeDb(database.url);
    const app = await buildApp({
      db: unreachable,
      sessionKey: randomBytes(32),
      expectedMigration: 1,
      logger: discardLogger(),
    });
    await unreachable.destroy();
    await database.drop();
    const response = await app.inject({ method: 'GET', url: '/readyz' });
    expect(response.statusCode).toBe(503);
    expect(response.json()).toEqual({ status: 'unavailable', reason: 'database' });
    expect((await app.inject({ method: 'GET', url: '/healthz' })).statusCode).toBe(200);
    await app.close();
  });
});

describe('API surface', () => {
  let t: TestApp;

  beforeAll(async () => {
    t = await startTestApp();
  });

  afterAll(async () => {
    await t.close();
  });

  it('is versioned by path', async () => {
    const versioned = await t.app.inject({ method: 'GET', url: '/api/v1/me' });
    expect(versioned.statusCode).toBe(401);
    for (const url of ['/me', '/api/me', '/api/v2/me']) {
      expect((await t.app.inject({ method: 'GET', url })).statusCode, url).toBe(404);
    }
  });

  it('publishes an OpenAPI document generated from the route schemas', async () => {
    const response = await t.app.inject({ method: 'GET', url: '/api/v1/openapi.json' });
    expect(response.statusCode).toBe(200);
    const doc = response.json<OpenApi>();
    expect(doc.openapi).toMatch(/^3\.1\./);
    expect(Object.keys(doc.paths).sort()).toEqual([
      '/api/v1/admin/audit-events',
      '/api/v1/admin/catalog/image-cache',
      '/api/v1/admin/catalog/syncs',
      '/api/v1/admin/settings',
      '/api/v1/admin/settings/{key}',
      '/api/v1/admin/smtp',
      '/api/v1/admin/smtp/test',
      '/api/v1/admin/users',
      '/api/v1/admin/users/{id}',
      '/api/v1/admin/users/{id}/password',
      '/api/v1/admin/users/{id}/resend-verification',
      '/api/v1/admin/users/{id}/send-password-reset',
      '/api/v1/admin/users/{id}/verify',
      '/api/v1/auth/consume-link',
      '/api/v1/auth/login',
      '/api/v1/auth/logout',
      '/api/v1/auth/register',
      '/api/v1/auth/registration',
      '/api/v1/auth/request-link',
      '/api/v1/auth/setup',
      '/api/v1/catalog/cards',
      '/api/v1/catalog/cards/{oracleId}',
      '/api/v1/catalog/cards/{oracleId}/printings',
      '/api/v1/catalog/formats',
      '/api/v1/catalog/legality',
      '/api/v1/catalog/printings',
      '/api/v1/catalog/printings/{printingId}',
      '/api/v1/catalog/printings/{printingId}/image',
      '/api/v1/catalog/sets',
      '/api/v1/catalog/status',
      '/api/v1/collection',
      '/api/v1/collection/copies/{id}',
      '/api/v1/collection/lots',
      '/api/v1/collection/lots/{id}',
      '/api/v1/collection/lots/{id}/copies',
      '/api/v1/collection/lots/{id}/ledger',
      '/api/v1/collection/sets',
      '/api/v1/decks',
      '/api/v1/decks/formats',
      '/api/v1/decks/usage',
      '/api/v1/decks/{id}',
      '/api/v1/decks/{id}/cards',
      '/api/v1/decks/{id}/cards/{oracleId}',
      '/api/v1/decks/{id}/compare',
      '/api/v1/decks/{id}/discard',
      '/api/v1/decks/{id}/export',
      '/api/v1/decks/{id}/import',
      '/api/v1/decks/{id}/revisions',
      '/api/v1/decks/{id}/revisions/as-of',
      '/api/v1/decks/{id}/revisions/{number}',
      '/api/v1/decks/{id}/revisions/{number}/restore',
      '/api/v1/decks/{id}/search',
      '/api/v1/decks/{id}/undelete',
      '/api/v1/imports',
      '/api/v1/imports/{id}',
      '/api/v1/imports/{id}/commit',
      '/api/v1/imports/{id}/rows',
      '/api/v1/imports/{id}/rows/{line}',
      '/api/v1/imports/{id}/rows/{line}/printings',
      '/api/v1/imports/{id}/undo',
      '/api/v1/locations',
      '/api/v1/locations/{id}',
      '/api/v1/me',
      '/api/v1/me/password',
      '/healthz',
      '/readyz',
    ]);
    expect(doc.paths['/api/v1/auth/login']?.post?.requestBody).toBeDefined();
    expect(doc.paths['/api/v1/admin/users']?.post?.responses).toHaveProperty('201');
    expect(doc.components.securitySchemes).toHaveProperty('session');
  });

  it('answers every error in one shape', async () => {
    const cases = [
      await t.app.inject({ method: 'GET', url: '/api/v1/nope' }),
      await t.app.inject({ method: 'GET', url: '/api/v1/me' }),
      await t.app.inject({
        method: 'POST',
        url: '/api/v1/auth/login',
        headers: { 'content-type': 'application/json' },
        payload: '{not json',
      }),
      await t.app.inject({
        method: 'POST',
        url: '/api/v1/auth/login',
        headers: { 'content-type': 'text/plain' },
        payload: '{"username":"admin","password":"irrelevant"}',
      }),
      await t.app.inject({
        method: 'POST',
        url: '/api/v1/auth/login',
        payload: { username: 'admin', password: 'x'.repeat(70_000) },
      }),
    ];
    expect(cases.map((c) => c.statusCode)).toEqual([404, 401, 400, 415, 413]);
    for (const response of cases) {
      const body = response.json<{ error: { code: string; message: string } }>();
      expect(typeof body.error.code).toBe('string');
      expect(typeof body.error.message).toBe('string');
    }
  });

  it('does not leak internals when something unexpected fails', async () => {
    const database = await createTestDatabase();
    const broken = new RuntimeDb(database.url);
    const app = await buildApp({
      db: broken,
      sessionKey: randomBytes(32),
      expectedMigration: 1,
      logger: discardLogger(),
    });
    await broken.destroy();
    await database.drop();
    const response = await app.inject({
      method: 'POST',
      url: '/api/v1/auth/login',
      payload: { username: 'admin', password: generatePassword() },
    });
    expect(response.statusCode).toBe(500);
    expect(response.json()).toEqual({
      error: { code: 'internal_error', message: 'Something went wrong on the server.' },
    });
    await app.close();
  });
});

describe('structured logs', () => {
  it('are one JSON object per line, carry a request id, and never contain credentials', async () => {
    const lines: string[] = [];
    const sink = new Writable({
      write(chunk: Buffer, _encoding, done) {
        lines.push(...chunk.toString().split('\n').filter(Boolean));
        done();
      },
    });
    const database = await createTestDatabase();
    const password = generatePassword();
    const config: Config = {
      databaseUrl: database.url,
      appSecret: randomBytes(32).toString('hex'),
      adminUsername: 'admin',
      adminPassword: password,
      trustedProxyHops: undefined,
      imageCacheDir: DEFAULT_IMAGE_CACHE_DIR,
    };
    await prepareDatabase(config);
    const db = new RuntimeDb(database.url);
    const app = await buildApp({
      db,
      sessionKey: deriveKey(config.appSecret, 'session-token'),
      expectedMigration: 1,
      logger: pino(loggerOptions, sink),
    });

    const login = await app.inject({
      method: 'POST',
      url: '/api/v1/auth/login',
      payload: { username: 'admin', password },
    });
    const cookie = login.cookies[0]?.value ?? '';
    await app.inject({ method: 'GET', url: '/api/v1/me', cookies: { arcana_session: cookie } });
    await app.inject({
      method: 'POST',
      url: '/api/v1/auth/login',
      payload: { username: 'admin', password: generatePassword() },
    });
    await app.close();
    await db.destroy();
    await database.drop();

    const records = lines.map((line) => JSON.parse(line) as Record<string, unknown>);
    expect(records.length).toBeGreaterThan(4);
    for (const record of records) {
      expect(record).toHaveProperty('level');
      expect(record).toHaveProperty('time');
      expect(record).toHaveProperty('msg');
    }
    const completed = records.filter((r) => r.msg === 'request completed');
    expect(completed).toHaveLength(3);
    for (const record of completed) {
      expect(record.reqId).toMatch(/^[0-9a-f-]{36}$/);
      expect(record).toHaveProperty('responseTime');
    }
    expect(records.some((r) => typeof r.userId === 'string')).toBe(true);
    expect(records.some((r) => r.event === 'auth.login_failed')).toBe(true);

    const everything = lines.join('\n');
    expect(everything).not.toContain(password);
    expect(everything).not.toContain(cookie);
    expect(everything).not.toContain(cookie.split('.')[1]);
  });
});

describe('waiting for the database at startup', () => {
  const config = (databaseUrl: string): Config => ({
    databaseUrl,
    appSecret: randomBytes(32).toString('hex'),
    adminUsername: 'admin',
    adminPassword: generatePassword(),
    trustedProxyHops: undefined,
    imageCacheDir: DEFAULT_IMAGE_CACHE_DIR,
  });

  it('keeps trying while the database is not accepting connections, then gives up', async () => {
    let retries = 0;
    const started = Date.now();
    await expect(
      prepareDatabase(config('postgres://nobody@127.0.0.1:1/nothing'), undefined, {
        waitMs: 1_500,
        onRetry: () => {
          retries += 1;
        },
      }),
    ).rejects.toThrow(/ECONNREFUSED/);
    expect(retries).toBeGreaterThanOrEqual(1);
    expect(Date.now() - started).toBeGreaterThanOrEqual(1_000);
  });

  it('fails at once on a wrong password, which waiting will not fix', async () => {
    const database = await createTestDatabase();
    const wrong = new URL(database.url);
    wrong.password = 'not-the-password';
    let retries = 0;
    await expect(
      prepareDatabase(config(wrong.toString()), undefined, {
        onRetry: () => {
          retries += 1;
        },
      }),
    ).rejects.toThrow(/password authentication failed/);
    expect(retries).toBe(0);
    await database.drop();
  });
});

describe('first-start administrator', () => {
  let database: TestDatabase;
  const appSecret = randomBytes(32).toString('hex');

  beforeAll(async () => {
    database = await createTestDatabase();
  });

  afterAll(async () => {
    await database.drop();
  });

  const admins = () =>
    database.asOwner((client) =>
      client.query<{ username: string }>(
        "SELECT username FROM app_user WHERE role = 'admin' ORDER BY username",
      ),
    );

  it('refuses to start when there is no administrator and none is configured', async () => {
    const config: Config = {
      databaseUrl: database.url,
      appSecret,
      adminUsername: undefined,
      adminPassword: undefined,
      trustedProxyHops: undefined,
      imageCacheDir: DEFAULT_IMAGE_CACHE_DIR,
    };
    await expect(prepareDatabase(config)).rejects.toThrow(BootstrapError);
    await expect(prepareDatabase({ ...config, adminUsername: 'admin' })).rejects.toThrow(
      /ADMIN_USERNAME and ADMIN_PASSWORD/,
    );
    expect((await admins()).rows).toEqual([]);
  });

  it('refuses an unusable username or password, without echoing the password', async () => {
    const config: Config = {
      databaseUrl: database.url,
      appSecret,
      adminUsername: 'admin',
      adminPassword: 'too-short',
      trustedProxyHops: undefined,
      imageCacheDir: DEFAULT_IMAGE_CACHE_DIR,
    };
    const failure = await prepareDatabase(config).catch((error: unknown) => error);
    expect(failure).toBeInstanceOf(BootstrapError);
    expect((failure as Error).message).toContain('ADMIN_PASSWORD is not usable');
    expect((failure as Error).message).not.toContain('too-short');

    await expect(
      prepareDatabase({ ...config, adminUsername: 'no', adminPassword: generatePassword() }),
    ).rejects.toThrow(/ADMIN_USERNAME is not usable/);
    expect((await admins()).rows).toEqual([]);
  });

  it('creates the administrator on first start, and that account can sign in', async () => {
    const password = generatePassword();
    const config: Config = {
      databaseUrl: database.url,
      appSecret,
      adminUsername: 'Owner',
      adminPassword: password,
      trustedProxyHops: undefined,
      imageCacheDir: DEFAULT_IMAGE_CACHE_DIR,
    };
    const prepared = await prepareDatabase(config);
    expect(prepared.bootstrap).toMatchObject({ outcome: 'created', username: 'owner' });
    expect((await admins()).rows).toEqual([{ username: 'owner' }]);

    const db = new RuntimeDb(database.url);
    const app = await buildApp({
      db,
      sessionKey: deriveKey(appSecret, 'session-token'),
      expectedMigration: 1,
      logger: discardLogger(),
    });
    const login = await app.inject({
      method: 'POST',
      url: '/api/v1/auth/login',
      payload: { username: 'owner', password },
    });
    expect(login.statusCode).toBe(200);
    await app.close();
    await db.destroy();
  });

  it('reads the variables once: later starts ignore them, even when they change', async () => {
    const prepared = await prepareDatabase({
      databaseUrl: database.url,
      appSecret,
      adminUsername: 'someone-else',
      adminPassword: generatePassword(),
      trustedProxyHops: undefined,
      imageCacheDir: DEFAULT_IMAGE_CACHE_DIR,
    });
    expect(prepared.bootstrap).toEqual({ outcome: 'exists', credentialsIgnored: true });
    expect((await admins()).rows).toEqual([{ username: 'owner' }]);
  });

  it('starts without the variables once an administrator exists', async () => {
    const prepared = await prepareDatabase({
      databaseUrl: database.url,
      appSecret,
      adminUsername: undefined,
      adminPassword: undefined,
      trustedProxyHops: undefined,
      imageCacheDir: DEFAULT_IMAGE_CACHE_DIR,
    });
    expect(prepared.bootstrap).toEqual({ outcome: 'exists', credentialsIgnored: false });
  });

  it('creates exactly one administrator when two instances start together', async () => {
    const fresh = await createTestDatabase();
    const config: Config = {
      databaseUrl: fresh.url,
      appSecret,
      adminUsername: 'admin',
      adminPassword: generatePassword(),
      trustedProxyHops: undefined,
      imageCacheDir: DEFAULT_IMAGE_CACHE_DIR,
    };
    const results = await Promise.all([prepareDatabase(config), prepareDatabase(config)]);
    expect(results.map((r) => r.bootstrap.outcome).sort()).toEqual(['created', 'exists']);
    const count = await fresh.asOwner((client) =>
      client.query("SELECT 1 FROM app_user WHERE role = 'admin'"),
    );
    expect(count.rowCount).toBe(1);
    await fresh.drop();
  });
});
