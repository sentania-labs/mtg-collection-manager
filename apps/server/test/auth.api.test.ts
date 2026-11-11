import { sql } from 'kysely';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import {
  deriveKey,
  encodeSessionCookie,
  hashSessionToken,
  newSessionToken,
  SESSION_COOKIE,
} from '../src/identity/tokens.js';
import { type Client, generatePassword, startTestApp, type TestApp } from './support/app.js';

interface UserBody {
  user: { id: string; username: string; role: string; disabled: boolean };
}
interface SessionsBody {
  sessions: { id: string; current: boolean; userAgent: string | null }[];
}
interface ErrorBody {
  error: { code: string; message: string; details?: unknown };
}

describe('authentication', () => {
  let t: TestApp;

  beforeAll(async () => {
    t = await startTestApp();
  });

  afterAll(async () => {
    await t.close();
  });

  describe('sign-in', () => {
    it('starts a session and sets an HttpOnly, SameSite cookie', async () => {
      const client = t.client();
      const response = await client.login(t.admin);
      expect(response.statusCode).toBe(200);
      expect(response.json<UserBody>().user).toMatchObject({ username: 'admin', role: 'admin' });

      const cookie = response.cookies.find((c) => c.name === SESSION_COOKIE);
      expect(cookie).toMatchObject({ httpOnly: true, sameSite: 'Lax', path: '/' });
      expect(cookie?.expires).toBeInstanceOf(Date);
      // Plain HTTP in this test, so the cookie must not demand HTTPS.
      expect(cookie?.secure).toBeUndefined();
    });

    it('marks the cookie Secure when the request came over HTTPS through a proxy', async () => {
      const response = await t.client().request('POST', '/auth/login', t.admin, {
        headers: { 'x-forwarded-proto': 'https' },
      });
      expect(response.cookies.find((c) => c.name === SESSION_COOKIE)?.secure).toBe(true);
    });

    it('never returns or stores the password', async () => {
      const response = await t.client().login(t.admin);
      expect(response.body).not.toContain(t.admin.password);
      expect(response.body).not.toMatch(/password|hash/i);
      const stored = await t.database.asOwner((client) =>
        client.query<{ password_hash: string }>('SELECT password_hash FROM app_user'),
      );
      for (const row of stored.rows) {
        expect(row.password_hash).toMatch(/^\$argon2id\$v=19\$m=19456,t=2,p=1\$/);
      }
    });

    it('stores only a keyed hash of the session token', async () => {
      const client = t.client();
      await client.login(t.admin);
      const token = client.cookie?.split('.')[1] ?? '';
      expect(token).toHaveLength(43);
      const stored = await t.database.asOwner(async (owner) => {
        // The owning role cannot see sessions either; read them as the account.
        const admin = await owner.query<{ id: string }>(
          "SELECT id FROM app_user WHERE username = 'admin'",
        );
        return t.db.withActor({ userId: admin.rows[0]?.id ?? '' }, (scope) =>
          scope.trx.selectFrom('session').select('token_hash').execute(),
        );
      });
      expect(stored.length).toBeGreaterThan(0);
      for (const row of stored) {
        expect(row.token_hash).toHaveLength(32);
        expect(row.token_hash.toString('base64url')).not.toBe(token);
      }
    });

    it('is case-insensitive about the username', async () => {
      const response = await t.client().login({ ...t.admin, username: ' ADMIN ' });
      expect(response.statusCode).toBe(200);
    });

    it.each([
      ['a wrong password', () => ({ username: 'admin', password: generatePassword() })],
      ['an unknown username', () => ({ username: 'nobody', password: generatePassword() })],
      ['a username that could never exist', () => ({ username: '!!', password: 'x' })],
    ])('rejects %s with the same answer', async (_label, credentials) => {
      const response = await t.client().login(credentials());
      expect(response.statusCode).toBe(401);
      expect(response.json<ErrorBody>().error).toEqual({
        code: 'invalid_credentials',
        message: 'Incorrect username or password.',
      });
      expect(response.cookies).toEqual([]);
    });

    it('rejects a malformed body with a validation error', async () => {
      const response = await t.client().request('POST', '/auth/login', { username: 'admin' });
      expect(response.statusCode).toBe(400);
      expect(response.json<ErrorBody>().error.code).toBe('validation_failed');
    });

    it('has no sign-up route', async () => {
      for (const path of ['/auth/register', '/auth/signup', '/users']) {
        const response = await t.client().request('POST', path, {
          username: 'intruder',
          password: generatePassword(),
        });
        expect(response.statusCode).toBe(404);
      }
    });
  });

  describe('a session', () => {
    it('identifies the account on later requests', async () => {
      const client = await t.adminClient();
      const me = await client.request('GET', '/me');
      expect(me.statusCode).toBe(200);
      expect(me.json<UserBody>().user.username).toBe('admin');
    });

    it('is required, and checked before the request body is looked at', async () => {
      for (const [method, path] of [
        ['GET', '/me'],
        ['GET', '/sessions'],
        ['POST', '/me/password'],
        ['GET', '/admin/users'],
      ] as const) {
        const response = await t.client().request(method, path, {});
        expect(response.statusCode, `${method} ${path}`).toBe(401);
        expect(response.json<ErrorBody>().error.code).toBe('unauthenticated');
      }
    });

    it.each([
      'garbage',
      '00000000-0000-4000-8000-000000000000.' + 'A'.repeat(43),
      "' OR 1=1 --." + 'A'.repeat(43),
    ])('ignores a forged cookie: %j', async (cookie) => {
      const client = t.client();
      client.cookie = cookie;
      expect((await client.request('GET', '/me')).statusCode).toBe(401);
    });

    it('cannot be moved to another account by editing the cookie', async () => {
      const alice = await t.createUser('cookie-alice');
      const bob = await t.createUser('cookie-bob');
      const token = alice.client.cookie?.split('.')[1] ?? '';
      const forged = t.client();
      forged.cookie = `${bob.id}.${token}`;
      expect((await forged.request('GET', '/me')).statusCode).toBe(401);
    });

    it('ends at sign-out', async () => {
      const client = await t.adminClient();
      const cookie = client.cookie;
      const logout = await client.request('POST', '/auth/logout');
      expect(logout.statusCode).toBe(204);
      expect(client.cookie).toBeUndefined();

      // The old cookie is dead on the server, not merely cleared in the browser.
      const replay = t.client();
      replay.cookie = cookie;
      expect((await replay.request('GET', '/me')).statusCode).toBe(401);
    });

    it('sign-out succeeds when nobody is signed in', async () => {
      expect((await t.client().request('POST', '/auth/logout')).statusCode).toBe(204);
    });

    it('expires', async () => {
      const user = await t.createUser('expiring');
      // Sessions cannot be edited, so plant one that is already past its expiry.
      const token = newSessionToken();
      const key = deriveKey(t.config.appSecret, 'session-token');
      await t.db.withActor({ userId: user.id }, (scope) =>
        sql`INSERT INTO session (owner_id, token_hash, expires_at)
            VALUES (${user.id}, ${hashSessionToken(key, token)}, now() - interval '1 second')`.execute(
          scope.trx,
        ),
      );
      const expired = t.client();
      expired.cookie = encodeSessionCookie(user.id, token);
      expect((await expired.request('GET', '/me')).statusCode).toBe(401);
      // The same account's live session still works.
      expect((await user.client.request('GET', '/me')).statusCode).toBe(200);
    });

    it('cannot be extended or reassigned once created', async () => {
      const user = await t.createUser('immutable');
      await expect(
        t.db.withActor({ userId: user.id }, (scope) =>
          sql`UPDATE session SET expires_at = now() + interval '10 years'`.execute(scope.trx),
        ),
      ).rejects.toThrow(/permission denied/);
    });

    it('lasts as long as the administrator’s setting says', async () => {
      const admin = await t.adminClient();
      const put = await admin.request('PUT', '/admin/settings/session.lifetime_hours', {
        value: 2,
      });
      expect(put.statusCode).toBe(204);
      const response = await t.client().login(t.admin);
      const expires = response.cookies.find((c) => c.name === SESSION_COOKIE)?.expires;
      const hours = ((expires?.getTime() ?? 0) - Date.now()) / 3_600_000;
      expect(hours).toBeGreaterThan(1.9);
      expect(hours).toBeLessThan(2.1);
    });
  });

  describe('session list', () => {
    it('shows the account’s sessions and marks the current one', async () => {
      const user = await t.createUser('lister');
      const second = t.client();
      await second.request('POST', '/auth/login', user.credentials, {
        headers: { 'user-agent': 'second-browser' },
      });

      const list = (await user.client.request('GET', '/sessions')).json<SessionsBody>().sessions;
      expect(list).toHaveLength(2);
      expect(list.filter((s) => s.current)).toHaveLength(1);
      expect(list.map((s) => s.userAgent)).toContain('second-browser');
    });

    it('lets an account end one of its other sessions', async () => {
      const user = await t.createUser('revoker');
      const second = t.client();
      await second.login(user.credentials);
      const list = (await user.client.request('GET', '/sessions')).json<SessionsBody>().sessions;
      const other = list.find((s) => !s.current);

      const revoke = await user.client.request('DELETE', `/sessions/${other?.id ?? ''}`);
      expect(revoke.statusCode).toBe(204);
      expect((await second.request('GET', '/me')).statusCode).toBe(401);
      expect((await user.client.request('GET', '/me')).statusCode).toBe(200);
    });

    it('rejects an id that is not a uuid', async () => {
      const client = await t.adminClient();
      const response = await client.request('DELETE', '/sessions/not-a-uuid');
      expect(response.statusCode).toBe(400);
    });
  });

  describe('changing your own password', () => {
    it('requires the current password', async () => {
      const user = await t.createUser('changer-one');
      const response = await user.client.request('POST', '/me/password', {
        currentPassword: generatePassword(),
        newPassword: generatePassword(),
      });
      expect(response.statusCode).toBe(400);
      expect(response.json<ErrorBody>().error.code).toBe('wrong_password');
      expect((await t.client().login(user.credentials)).statusCode).toBe(200);
    });

    it('rejects a new password that is too short', async () => {
      const user = await t.createUser('changer-two');
      const response = await user.client.request('POST', '/me/password', {
        currentPassword: user.credentials.password,
        newPassword: 'short',
      });
      expect(response.statusCode).toBe(400);
      expect(response.json<ErrorBody>().error.code).toBe('validation_failed');
    });

    it('replaces the password and ends the account’s other sessions', async () => {
      const user = await t.createUser('changer-three');
      const other = t.client();
      await other.login(user.credentials);
      const newPassword = generatePassword();

      const response = await user.client.request('POST', '/me/password', {
        currentPassword: user.credentials.password,
        newPassword,
      });
      expect(response.statusCode).toBe(204);

      expect((await user.client.request('GET', '/me')).statusCode).toBe(200);
      expect((await other.request('GET', '/me')).statusCode).toBe(401);
      expect((await t.client().login(user.credentials)).statusCode).toBe(401);
      expect(
        (await t.client().login({ username: user.credentials.username, password: newPassword }))
          .statusCode,
      ).toBe(200);
    });
  });

  describe('cross-site requests', () => {
    it('are refused when a browser says they came from another site', async () => {
      const client = await t.adminClient();
      const response = await client.request('POST', '/auth/logout', undefined, {
        headers: { origin: 'https://evil.example', host: 'arcana.example' },
      });
      expect(response.statusCode).toBe(403);
      expect((await client.request('GET', '/me')).statusCode).toBe(200);
    });

    it('are accepted from the same origin, including behind a proxy', async () => {
      const response = await t.client().request('POST', '/auth/login', t.admin, {
        headers: {
          origin: 'https://arcana.example',
          host: 'internal:8080',
          'x-forwarded-host': 'arcana.example',
          'x-forwarded-proto': 'https',
        },
      });
      expect(response.statusCode).toBe(200);
    });

    it('do not block safe requests', async () => {
      const client = await t.adminClient();
      const response = await client.request('GET', '/me', undefined, {
        headers: { origin: 'https://elsewhere.example' },
      });
      expect(response.statusCode).toBe(200);
    });
  });
});

describe('sign-in throttling', () => {
  let t: TestApp;

  // A fresh server per test, so one test's attempts do not count in the next.
  beforeEach(async () => {
    t = await startTestApp({ loginAttemptsPerMinute: 3 });
  });

  afterEach(async () => {
    await t.close();
  });

  const attempt = (username: string, extra: Parameters<Client['request']>[3] = {}) =>
    t.client().request('POST', '/auth/login', { username, password: generatePassword() }, extra);

  it('limits attempts from one address, and only that address', async () => {
    const from = (address: string, username: string) =>
      attempt(username, { remoteAddress: address });

    // Different usernames each time, so only the per-address limit is in play.
    for (const username of ['guess-one', 'guess-two', 'guess-three']) {
      expect((await from('203.0.113.7', username)).statusCode).toBe(401);
    }
    const limited = await from('203.0.113.7', 'guess-four');
    expect(limited.statusCode).toBe(429);
    expect(limited.json<ErrorBody>().error.code).toBe('rate_limited');

    expect((await from('203.0.113.8', 'guess-five')).statusCode).toBe(401);
  });

  it('limits attempts on one username even when the client forges a new address each time', async () => {
    const spoofed = (n: number) =>
      attempt('admin', { headers: { 'x-forwarded-for': `198.51.100.${n}` } });

    for (let n = 1; n <= 3; n += 1) {
      expect((await spoofed(n)).statusCode).toBe(401);
    }
    const limited = await spoofed(4);
    expect(limited.statusCode).toBe(429);
    expect(limited.json<ErrorBody>().error.code).toBe('rate_limited');

    // Capitalisation and padding are the same username.
    const disguised = await t
      .client()
      .request(
        'POST',
        '/auth/login',
        { username: '  ADMIN ', password: generatePassword() },
        { headers: { 'x-forwarded-for': '198.51.100.99' } },
      );
    expect(disguised.statusCode).toBe(429);

    // Another account is unaffected.
    expect(
      (await attempt('someone-else', { headers: { 'x-forwarded-for': '198.51.100.200' } }))
        .statusCode,
    ).toBe(401);
  });

  it('limits guesses at the current password from a signed-in session', async () => {
    const client = await t.adminClient();
    const guess = () =>
      client.request('POST', '/me/password', {
        currentPassword: generatePassword(),
        newPassword: generatePassword(),
      });
    for (let n = 0; n < 3; n += 1) {
      expect((await guess()).statusCode).toBe(400);
    }
    expect((await guess()).statusCode).toBe(429);
  });
});
