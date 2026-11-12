import { randomBytes } from 'node:crypto';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Writable } from 'node:stream';
import { pino } from 'pino';
import type { FastifyInstance, InjectOptions, LightMyRequestResponse } from 'fastify';
import { API_PREFIX, buildApp } from '../../src/api/app.js';
import type { FetchLike } from '../../src/catalog/scryfall-client.js';
import type { Config } from '../../src/config.js';
import { latestVersion } from '../../src/db/migrator.js';
import { RuntimeDb } from '../../src/db/runtime.js';
import { deriveKey, SESSION_COOKIE } from '../../src/identity/tokens.js';
import type { SignInLimits } from '../../src/platform/failure-throttle.js';
import { loggerOptions, type Logger } from '../../src/platform/logger.js';
import { prepareDatabase } from '../../src/startup.js';
import { createTestDatabase, type TestDatabase } from './database.js';

/**
 * The real logger with its output thrown away. Not a silent level: the level
 * is a runtime setting and some routes set their own, so it would not stay silent.
 */
export function discardLogger(): Logger {
  return pino(
    loggerOptions,
    new Writable({
      write(_chunk, _encoding, done) {
        done();
      },
    }),
  );
}

/** A password that exists only for the length of the test run. */
export function generatePassword(): string {
  return randomBytes(18).toString('base64url');
}

export interface Credentials {
  readonly username: string;
  readonly password: string;
}

/** A signed-in browser: remembers its session cookie between requests. */
export class Client {
  cookie: string | undefined;

  constructor(private readonly app: FastifyInstance) {}

  async request(
    method: 'GET' | 'POST' | 'PUT' | 'PATCH' | 'DELETE',
    path: string,
    body?: unknown,
    extra: Partial<InjectOptions> = {},
  ): Promise<LightMyRequestResponse> {
    const response = await this.app.inject({
      method,
      url: path.startsWith('/') && !path.startsWith(API_PREFIX) ? `${API_PREFIX}${path}` : path,
      ...(body === undefined ? {} : { payload: body as Record<string, unknown> }),
      ...(this.cookie === undefined ? {} : { cookies: { [SESSION_COOKIE]: this.cookie } }),
      ...extra,
    });
    const set = response.cookies.find((c) => c.name === SESSION_COOKIE);
    if (set) this.cookie = set.value === '' ? undefined : set.value;
    return response;
  }

  async login(credentials: Credentials): Promise<LightMyRequestResponse> {
    return this.request('POST', '/auth/login', credentials);
  }
}

export interface TestApp {
  readonly app: FastifyInstance;
  readonly db: RuntimeDb;
  readonly database: TestDatabase;
  readonly config: Config;
  readonly admin: Credentials;
  /** A new browser with no session. */
  client(): Client;
  /** A new browser signed in as the bootstrap administrator. */
  adminClient(): Promise<Client>;
  /** Creates an account through the API and returns a browser signed in as it. */
  createUser(
    username: string,
    role?: 'admin' | 'user',
  ): Promise<{ id: string; credentials: Credentials; client: Client }>;
  close(): Promise<void>;
}

export async function startTestApp(
  options: {
    signInLimits?: SignInLimits;
    trustedProxyHops?: number | undefined;
    /** Stands in for Scryfall's image host. Without it, any image fetch fails. */
    imageFetch?: FetchLike;
  } = {},
): Promise<TestApp> {
  const database = await createTestDatabase();
  const imageCacheDir = await mkdtemp(join(tmpdir(), 'arcana-test-images-'));
  const admin: Credentials = { username: 'admin', password: generatePassword() };
  const config: Config = {
    databaseUrl: database.url,
    appSecret: randomBytes(32).toString('hex'),
    adminUsername: admin.username,
    adminPassword: admin.password,
    trustedProxyHops: options.trustedProxyHops,
    imageCacheDir,
  };

  const prepared = await prepareDatabase(config);
  const db = new RuntimeDb(config.databaseUrl);
  const app = await buildApp({
    db,
    sessionKey: deriveKey(config.appSecret, 'session-token'),
    expectedMigration: latestVersion(prepared.migrations),
    logger: discardLogger(),
    signInLimits: options.signInLimits ?? { perUsername: 10_000, perAddress: 10_000 },
    trustedProxyHops: options.trustedProxyHops,
    imageCacheDir,
    imageFetch:
      options.imageFetch ??
      (() => Promise.reject(new Error('this test did not expect an image to be fetched'))),
  });
  await app.ready();

  const client = () => new Client(app);
  const adminClient = async () => {
    const c = client();
    const response = await c.login(admin);
    if (response.statusCode !== 200) throw new Error(`admin login failed: ${response.body}`);
    return c;
  };

  return {
    app,
    db,
    database,
    config,
    admin,
    client,
    adminClient,
    async createUser(username, role = 'user') {
      const credentials: Credentials = { username, password: generatePassword() };
      const created = await (
        await adminClient()
      ).request('POST', '/admin/users', {
        ...credentials,
        role,
      });
      if (created.statusCode !== 201) throw new Error(`create user failed: ${created.body}`);
      const c = client();
      const login = await c.login(credentials);
      if (login.statusCode !== 200) throw new Error(`login failed: ${login.body}`);
      return { id: created.json<{ user: { id: string } }>().user.id, credentials, client: c };
    },
    async close() {
      await app.close();
      await db.destroy();
      await database.drop();
      await rm(imageCacheDir, { recursive: true, force: true });
    },
  };
}
