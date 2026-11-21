import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { deriveKey, hashSessionToken, newSessionToken } from '../src/identity/tokens.js';
import { hashPassword } from '../src/identity/passwords.js';
import { startTestApp, generatePassword, type TestApp } from './support/app.js';

describe('registration and administrator boundaries', () => {
  let t: TestApp;
  beforeAll(async () => {
    t = await startTestApp();
  });
  afterAll(async () => {
    await t.close();
  });

  it('registers email case-insensitively without enumerating duplicates', async () => {
    const client = t.client();
    const password = generatePassword();
    const body = { email: 'New.User@example.com', password };
    const first = await client.request('POST', '/auth/register', body);
    const duplicate = await client.request('POST', '/auth/register', body);
    expect(first.statusCode).toBe(200);
    expect(duplicate.statusCode).toBe(200);
    expect(duplicate.json()).toEqual(first.json());
    expect((await client.login({ username: 'NEW.USER@example.com', password })).statusCode).toBe(
      200,
    );
  });

  it('lets an administrator mark a pending account verified, and a reset link does the same', async () => {
    const key = deriveKey(t.config.appSecret, 'session-token');
    const admin = await t.adminClient();
    const register = async (email: string, password: string) =>
      t.db.register(
        email,
        await hashPassword(password),
        hashSessionToken(key, newSessionToken()),
        true,
      );

    const stuckPassword = generatePassword();
    const stuckId = await register('stuck@example.com', stuckPassword);
    const stuck = t.client();
    const stuckLogin = { username: 'stuck@example.com', password: stuckPassword };
    expect((await stuck.login(stuckLogin)).statusCode).toBe(401);
    expect((await stuck.request('POST', `/admin/users/${stuckId}/verify`)).statusCode).toBe(401);
    expect((await admin.request('POST', `/admin/users/${stuckId}/verify`)).statusCode).toBe(204);
    expect((await stuck.login(stuckLogin)).statusCode).toBe(200);
    expect((await admin.request('POST', `/admin/users/${stuckId}/verify`)).statusCode).toBe(400);
    expect((await admin.request('GET', '/admin/audit-events')).body).toContain(
      'user.email_verified',
    );

    await register('forgot@example.com', generatePassword());
    const reset = newSessionToken();
    expect(await t.db.issueToken('forgot@example.com', 'reset', hashSessionToken(key, reset))).toBe(
      true,
    );
    const next = generatePassword();
    const forgot = t.client();
    const consumed = await forgot.request('POST', '/auth/consume-link', {
      purpose: 'reset',
      token: reset,
      password: next,
    });
    expect(consumed.statusCode).toBe(200);
    expect(
      (await forgot.login({ username: 'forgot@example.com', password: next })).statusCode,
    ).toBe(200);
  });

  it('rejects addresses the stored username rule refuses with a 400', async () => {
    const client = t.client();
    for (const email of ['x@a-.com', 'x@sub-.example.com']) {
      const res = await client.request('POST', '/auth/register', {
        email,
        password: generatePassword(),
      });
      expect(res.statusCode).toBe(400);
    }
  });

  it('does not require email verification without tested SMTP and can close registration', async () => {
    const admin = await t.adminClient();
    expect(
      (
        await admin.request('PUT', '/admin/settings/registration.require_verification', {
          value: true,
        })
      ).statusCode,
    ).toBe(400);
    expect(
      (await admin.request('PUT', '/admin/settings/registration.enabled', { value: false }))
        .statusCode,
    ).toBe(204);
    expect(
      (
        await t.client().request('POST', '/auth/register', {
          email: 'closed@example.com',
          password: generatePassword(),
        })
      ).statusCode,
    ).toBe(403);
    expect(
      (await admin.request('PUT', '/admin/settings/registration.enabled', { value: true }))
        .statusCode,
    ).toBe(204);
  });

  it('requires a single-use verification link and resets passwords with a single-use link', async () => {
    const key = deriveKey(t.config.appSecret, 'session-token');
    const token = newSessionToken();
    const password = generatePassword();
    const email = 'pending@example.com';
    const id = await t.db.register(
      email,
      await hashPassword(password),
      hashSessionToken(key, token),
      true,
    );
    expect(id).toBeTruthy();
    const client = t.client();
    expect((await client.login({ username: email, password })).statusCode).toBe(401);
    expect(
      (await client.request('POST', '/auth/consume-link', { purpose: 'verify', token })).statusCode,
    ).toBe(200);
    expect(
      (await client.request('POST', '/auth/consume-link', { purpose: 'verify', token })).statusCode,
    ).toBe(400);
    expect((await client.login({ username: email, password })).statusCode).toBe(200);
    const reset = newSessionToken();
    expect(await t.db.issueToken(email, 'reset', hashSessionToken(key, reset))).toBe(true);
    const next = generatePassword();
    expect(
      (
        await client.request('POST', '/auth/consume-link', {
          purpose: 'reset',
          token: reset,
          password: next,
        })
      ).statusCode,
    ).toBe(200);
    expect((await client.request('GET', '/me')).statusCode).toBe(401);
    expect(
      (
        await client.request('POST', '/auth/consume-link', {
          purpose: 'reset',
          token: reset,
          password: next,
        })
      ).statusCode,
    ).toBe(400);
    expect((await t.client().login({ username: email, password: next })).statusCode).toBe(200);
  });

  it('revokes every reset link on own, administrator, and emailed password changes', async () => {
    const key = deriveKey(t.config.appSecret, 'session-token');
    const user = await t.createUser('revocation@example.com');
    const admin = await t.adminClient();
    const issue = async () => {
      const tokens = [newSessionToken(), newSessionToken()];
      await t.database.asOwner(async (client) => {
        for (const token of tokens)
          await client.query(
            "INSERT INTO auth_action_token(token_hash,user_id,purpose,expires_at) VALUES ($1,$2,'reset',now() + interval '1 hour')",
            [hashSessionToken(key, token), user.id],
          );
      });
      return tokens;
    };
    const consume = async (token: string) =>
      (
        await t.client().request('POST', '/auth/consume-link', {
          purpose: 'reset',
          token,
          password: generatePassword(),
        })
      ).statusCode;
    const own = await issue();
    const next = generatePassword();
    expect(
      (
        await user.client.request('POST', '/me/password', {
          currentPassword: user.credentials.password,
          newPassword: next,
        })
      ).statusCode,
    ).toBe(204);
    for (const token of own) expect(await consume(token)).toBe(400);
    const administrative = await issue();
    expect(
      (
        await admin.request('POST', `/admin/users/${user.id}/password`, {
          password: generatePassword(),
        })
      ).statusCode,
    ).toBe(204);
    for (const token of administrative) expect(await consume(token)).toBe(400);
    const emailed = await issue();
    expect(await consume(emailed[0] ?? '')).toBe(200);
    expect(await consume(emailed[1] ?? '')).toBe(400);
  });

  it('reports the minimum password length on registration', async () => {
    const result = await t
      .client()
      .request('POST', '/auth/register', { email: 'short@example.com', password: 'short' });
    expect(result.statusCode).toBe(400);
    expect(result.json<{ error: { message: string } }>().error.message).toMatch(
      /at least 12 characters/i,
    );
  });

  it('keeps SMTP passwords encrypted and out of admin responses', async () => {
    const admin = await t.adminClient();
    const secret = generatePassword();
    const invalid = await admin.request('PUT', '/admin/smtp', {
      host: 'smtp.example.com',
      port: 587,
      security: 'starttls',
      username: '',
      from: 'arcana@example.com',
      baseUrl: 'not-a-url',
    });
    expect(invalid.statusCode).toBe(400);
    const saved = await admin.request('PUT', '/admin/smtp', {
      host: 'smtp.example.com',
      port: 587,
      security: 'starttls',
      username: 'mailer',
      password: secret,
      from: 'arcana@example.com',
      baseUrl: 'https://arcana.example.com',
    });
    expect(saved.statusCode).toBe(204);
    const registration = await t.client().request('GET', '/auth/registration');
    expect(registration.json<{ mailConfigured: boolean }>().mailConfigured).toBe(true);
    const fetched = await admin.request('GET', '/admin/smtp');
    expect(fetched.body).not.toContain(secret);
    expect(fetched.body).not.toContain('passwordEncrypted');
    expect(fetched.json<{ smtp: { passwordSet: boolean; tested: boolean } }>().smtp).toMatchObject({
      passwordSet: true,
      tested: false,
    });
    const settings = await admin.request('GET', '/admin/settings');
    expect(settings.body).not.toContain(secret);
    const stored = await t.database.asOwner((client) =>
      client.query<{ value: unknown }>("SELECT value FROM app_setting WHERE key = 'mail.smtp'"),
    );
    expect(JSON.stringify(stored.rows)).not.toContain(secret);
  });

  it('denies collection routes to an administrator and promotion of an account with data', async () => {
    const admin = await t.adminClient();
    for (const path of ['/collection', '/locations', '/decks', '/imports']) {
      const response = await admin.request('GET', path);
      expect(response.statusCode).toBe(403);
      expect(response.body).toContain('separate user account');
    }
    const user = await t.createUser('owns-cards');
    expect(
      (await user.client.request('POST', '/locations', { name: 'Binder', kind: 'binder' }))
        .statusCode,
    ).toBe(201);
    const response = await admin.request('PATCH', `/admin/users/${user.id}`, { role: 'admin' });
    expect(response.statusCode).toBe(409);
    expect(response.body).toContain('separate administrator account');
    expect((await user.client.request('GET', '/locations')).body).toContain('Binder');
  });
});
