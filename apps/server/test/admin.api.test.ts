import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { Client, generatePassword, startTestApp, type TestApp } from './support/app.js';

interface User {
  id: string;
  username: string;
  role: 'admin' | 'user';
  disabled: boolean;
}
interface ErrorBody {
  error: { code: string; message: string };
}
interface AuditBody {
  events: {
    id: string;
    action: string;
    actorId: string;
    targetId: string | null;
    detail: unknown;
  }[];
}
interface SettingsBody {
  settings: { key: string; value: unknown; default: unknown; description: string }[];
}

describe('administration', () => {
  let t: TestApp;
  let admin: Client;

  beforeAll(async () => {
    t = await startTestApp();
    admin = await t.adminClient();
  });

  afterAll(async () => {
    await t.close();
  });

  describe('accounts', () => {
    it('are created by an administrator and can sign in', async () => {
      const password = generatePassword();
      const created = await admin.request('POST', '/admin/users', {
        username: 'Newcomer',
        password,
      });
      expect(created.statusCode).toBe(201);
      const user = created.json<{ user: User }>().user;
      expect(user).toMatchObject({ username: 'newcomer', role: 'user', disabled: false });
      expect(created.body).not.toContain(password);

      expect((await t.client().login({ username: 'newcomer', password })).statusCode).toBe(200);
    });

    it('can be created as administrators', async () => {
      const second = await t.createUser('second-admin', 'admin');
      expect((await second.client.request('GET', '/admin/users')).statusCode).toBe(200);
    });

    it.each([
      ['a duplicate username', { username: 'admin' }, 409, 'conflict'],
      ['a username with bad characters', { username: 'no spaces' }, 400, 'validation_failed'],
      ['a short password', { username: 'shorty', password: 'short' }, 400, 'validation_failed'],
      ['an unknown role', { username: 'roley', role: 'owner' }, 400, 'validation_failed'],
    ])('rejects %s', async (_label, overrides, status, code) => {
      const response = await admin.request('POST', '/admin/users', {
        password: generatePassword(),
        ...overrides,
      });
      expect(response.statusCode).toBe(status);
      expect(response.json<ErrorBody>().error.code).toBe(code);
    });

    it('are listed and fetched', async () => {
      const list = (await admin.request('GET', '/admin/users')).json<{ users: User[] }>().users;
      expect(list.map((u) => u.username)).toContain('admin');
      const first = list[0];
      const one = await admin.request('GET', `/admin/users/${first?.id ?? ''}`);
      expect(one.json<{ user: User }>().user).toEqual(first);

      const missing = await admin.request(
        'GET',
        '/admin/users/00000000-0000-4000-8000-000000000000',
      );
      expect(missing.statusCode).toBe(404);
    });

    it('are off limits to ordinary accounts', async () => {
      const user = await t.createUser('ordinary');
      for (const [method, path, body] of [
        ['GET', '/admin/users', undefined],
        ['POST', '/admin/users', { username: 'sneaky', password: generatePassword() }],
        ['GET', `/admin/users/${user.id}`, undefined],
        ['PATCH', `/admin/users/${user.id}`, { role: 'admin' }],
        ['POST', `/admin/users/${user.id}/password`, { password: generatePassword() }],
        ['GET', '/admin/settings', undefined],
        ['PUT', '/admin/settings/log.level', { value: 'debug' }],
        ['GET', '/admin/audit-events', undefined],
      ] as const) {
        const response = await user.client.request(method, path, body);
        expect(response.statusCode, `${method} ${path}`).toBe(403);
        expect(response.json<ErrorBody>().error.code).toBe('forbidden');
      }
      const me = (await user.client.request('GET', '/me')).json<{ user: User }>().user;
      expect(me.role).toBe('user');
    });
  });

  describe('disabling an account', () => {
    it('ends its sessions and blocks sign-in until it is enabled again', async () => {
      const user = await t.createUser('disable-me');
      const disabled = await admin.request('PATCH', `/admin/users/${user.id}`, { disabled: true });
      expect(disabled.json<{ user: User }>().user.disabled).toBe(true);

      expect((await user.client.request('GET', '/me')).statusCode).toBe(401);
      expect((await t.client().login(user.credentials)).statusCode).toBe(401);

      const enabled = await admin.request('PATCH', `/admin/users/${user.id}`, { disabled: false });
      expect(enabled.json<{ user: User }>().user.disabled).toBe(false);
      // The old session stays dead; a fresh sign-in works.
      expect((await user.client.request('GET', '/me')).statusCode).toBe(401);
      expect((await t.client().login(user.credentials)).statusCode).toBe(200);
    });
  });

  describe('resetting a password', () => {
    it('replaces the password and ends the account’s sessions', async () => {
      const user = await t.createUser('reset-me');
      const password = generatePassword();
      const reset = await admin.request('POST', `/admin/users/${user.id}/password`, { password });
      expect(reset.statusCode).toBe(204);

      expect((await user.client.request('GET', '/me')).statusCode).toBe(401);
      expect((await t.client().login(user.credentials)).statusCode).toBe(401);
      expect(
        (await t.client().login({ username: user.credentials.username, password })).statusCode,
      ).toBe(200);
    });

    it('answers 404 for an account that does not exist', async () => {
      const response = await admin.request(
        'POST',
        '/admin/users/00000000-0000-4000-8000-000000000000/password',
        { password: generatePassword() },
      );
      expect(response.statusCode).toBe(404);
    });
  });

  describe('an administrator account', () => {
    // Spec: an administrator has no collection. The same route reached by a
    // percent-encoded spelling (%64 is "d", %6C is "l", %69 is "i", %63 is
    // "c") is still that route, so it is refused the same way and nothing is
    // created. A guard that matched the raw URL text would answer 200/201.
    it.each([
      ['GET', '/decks', undefined],
      ['GET', '/%64ecks', undefined],
      ['POST', '/%64ecks', { name: 'Sneaky' }],
      ['GET', '/%6Cocations', undefined],
      ['POST', '/%6Cocations', { name: 'Sneaky box', kind: 'box' }],
      ['GET', '/%69mports', undefined],
      ['GET', '/%63ollection', undefined],
      ['GET', '/%63ollection/sets', undefined],
    ] as const)('is refused %s %s', async (method, path, body) => {
      const response = await admin.request(method, path, body);
      expect(response.statusCode).toBe(403);
    });

    it('is refused where an ordinary account is let in by the same spelling', async () => {
      const user = await t.createUser('encoded-user');
      expect((await user.client.request('GET', '/%64ecks')).statusCode).toBe(200);
      expect((await user.client.request('GET', '/%6Cocations')).statusCode).toBe(200);
    });
  });

  describe('roles', () => {
    it('can be changed, and the change takes effect on the next request', async () => {
      const user = await t.createUser('promote-me');
      expect((await user.client.request('GET', '/admin/users')).statusCode).toBe(403);
      await admin.request('PATCH', `/admin/users/${user.id}`, { role: 'admin' });
      expect((await user.client.request('GET', '/admin/users')).statusCode).toBe(200);
      await admin.request('PATCH', `/admin/users/${user.id}`, { role: 'user' });
      expect((await user.client.request('GET', '/admin/users')).statusCode).toBe(403);
    });

    it('need at least one field', async () => {
      const user = await t.createUser('no-change');
      const response = await admin.request('PATCH', `/admin/users/${user.id}`, {});
      expect(response.statusCode).toBe(400);
    });
  });

  it('filters and pages the audit log by actor and action', async () => {
    const person = await t.createUser('audit-person');
    await person.client.request('POST', '/auth/logout');
    const filtered = await admin.request(
      'GET',
      `/admin/audit-events?actorId=${person.id}&action=auth.logout&limit=1`,
    );
    expect(filtered.statusCode).toBe(200);
    const events = filtered.json<AuditBody>().events;
    expect(events).toHaveLength(1);
    expect(events[0]).toMatchObject({ actorId: person.id, action: 'auth.logout' });
    const older = await admin.request(
      'GET',
      `/admin/audit-events?actorId=${person.id}&action=auth.logout&limit=1&before=${events[0]?.id ?? ''}`,
    );
    expect(older.json<AuditBody>().events).toHaveLength(0);
  });

  describe('settings', () => {
    it('list every setting with its value, default and description', async () => {
      const body = (await admin.request('GET', '/admin/settings')).json<SettingsBody>();
      expect(body.settings.map((s) => s.key).sort()).toEqual([
        'catalog.image_cache_max_mb',
        'catalog.sync_hour_utc',
        'catalog.sync_schedule',
        'decks.auto_revision_idle_minutes',
        'log.level',
        'network.trusted_proxy_hops',
        'registration.enabled',
        'registration.require_verification',
        'session.lifetime_hours',
      ]);
      for (const setting of body.settings) {
        expect(setting.description.length).toBeGreaterThan(10);
      }
    });

    it('can be changed, and the change is validated', async () => {
      expect(
        (await admin.request('PUT', '/admin/settings/log.level', { value: 'debug' })).statusCode,
      ).toBe(204);
      expect(t.app.log.level).toBe('debug');
      const body = (await admin.request('GET', '/admin/settings')).json<SettingsBody>();
      expect(body.settings.find((s) => s.key === 'log.level')?.value).toBe('debug');

      const invalid = await admin.request('PUT', '/admin/settings/log.level', { value: 'loud' });
      expect(invalid.statusCode).toBe(400);
      expect(t.app.log.level).toBe('debug');
      await admin.request('PUT', '/admin/settings/log.level', { value: 'error' });

      const wrongType = await admin.request('PUT', '/admin/settings/session.lifetime_hours', {
        value: '24',
      });
      expect(wrongType.statusCode).toBe(400);
    });

    it('answer 404 for a setting that does not exist', async () => {
      const response = await admin.request('PUT', '/admin/settings/no.such.setting', { value: 1 });
      expect(response.statusCode).toBe(404);
    });
  });

  describe('audit trail', () => {
    it('records account changes with who made them, and no secrets', async () => {
      const password = generatePassword();
      const created = await admin.request('POST', '/admin/users', {
        username: 'audited',
        password,
      });
      const id = created.json<{ user: User }>().user.id;
      const reset = generatePassword();
      await admin.request('POST', `/admin/users/${id}/password`, { password: reset });
      await admin.request('PATCH', `/admin/users/${id}`, { disabled: true });

      const response = await admin.request('GET', '/admin/audit-events?limit=200');
      expect(response.statusCode).toBe(200);
      const events = response.json<AuditBody>().events;
      const forUser = events.filter((e) => e.targetId === id).map((e) => e.action);
      expect(forUser).toEqual(['user.updated', 'user.password_reset', 'user.created']);
      expect(events.map((e) => e.action)).toContain('auth.login');
      expect(events.map((e) => e.action)).toContain('admin.bootstrap');
      expect(response.body).not.toContain(password);
      expect(response.body).not.toContain(reset);
      expect(response.body).not.toContain(t.admin.password);
    });

    it('pages backwards from an event id', async () => {
      const first = (await admin.request('GET', '/admin/audit-events?limit=2')).json<AuditBody>();
      expect(first.events).toHaveLength(2);
      const last = first.events.at(-1);
      const next = (
        await admin.request('GET', `/admin/audit-events?limit=2&before=${last?.id ?? ''}`)
      ).json<AuditBody>();
      for (const event of next.events) {
        expect(BigInt(event.id)).toBeLessThan(BigInt(last?.id ?? 0));
      }
    });

    it('rejects a bad page request', async () => {
      expect((await admin.request('GET', '/admin/audit-events?limit=0')).statusCode).toBe(400);
      expect((await admin.request('GET', '/admin/audit-events?before=abc')).statusCode).toBe(400);
    });
  });
});

describe('the last administrator', () => {
  let t: TestApp;
  let admin: Client;
  let adminId: string;

  beforeEach(async () => {
    t = await startTestApp();
    admin = await t.adminClient();
    adminId = (await admin.request('GET', '/me')).json<{ user: User }>().user.id;
  });

  afterEach(async () => {
    await t.close();
  });

  const activeAdmins = async () =>
    (
      await t.database.asOwner((client) =>
        client.query("SELECT 1 FROM app_user WHERE role = 'admin' AND disabled_at IS NULL"),
      )
    ).rowCount;

  it('cannot be demoted or disabled', async () => {
    for (const change of [{ role: 'user' }, { disabled: true }]) {
      const response = await admin.request('PATCH', `/admin/users/${adminId}`, change);
      expect(response.statusCode).toBe(409);
      expect(response.json<ErrorBody>().error.code).toBe('conflict');
    }
    expect((await admin.request('GET', '/admin/users')).statusCode).toBe(200);
    expect(await activeAdmins()).toBe(1);
  });

  it('can step down once another administrator exists', async () => {
    const second = await t.createUser('successor', 'admin');
    const response = await admin.request('PATCH', `/admin/users/${adminId}`, { role: 'user' });
    expect(response.statusCode).toBe(200);
    // And now the successor is the last one.
    const blocked = await second.client.request('PATCH', `/admin/users/${second.id}`, {
      disabled: true,
    });
    expect(blocked.statusCode).toBe(409);
    expect(await activeAdmins()).toBe(1);
  });

  it('holds when two administrators try to demote each other at once', async () => {
    const second = await t.createUser('duellist', 'admin');
    const results = await Promise.all([
      admin.request('PATCH', `/admin/users/${second.id}`, { role: 'user' }),
      second.client.request('PATCH', `/admin/users/${adminId}`, { role: 'user' }),
    ]);
    expect(await activeAdmins()).toBe(1);
    expect(results.filter((r) => r.statusCode === 200)).toHaveLength(1);
  });
});
