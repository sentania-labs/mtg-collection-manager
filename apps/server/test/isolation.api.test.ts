import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { Client, generatePassword, startTestApp, type TestApp } from './support/app.js';

/**
 * Multi-user isolation through the HTTP API: one account replays requests
 * using another account's identifiers and must learn and change nothing.
 *
 * Sessions are the only owner-scoped resource so far, and they have no routes of
their own, so what is exercised here is how they behave when one account's
credentials are presented as, or acted on, another's. Each later milestone
 * that adds one (locations, lots, imports, decks, revisions) adds its routes
 * here in the same shape: list, read, change and delete with the other
 * account's identifiers.
 */
describe('multi-user isolation over HTTP', () => {
  let t: TestApp;
  let alice: { id: string; client: Client };
  let bob: { id: string; client: Client };
  let admin: Client;

  beforeAll(async () => {
    t = await startTestApp();
    alice = await t.createUser('alice');
    bob = await t.createUser('bob');
    admin = await t.adminClient();
  });

  afterAll(async () => {
    await t.close();
  });

  const token = (client: Client) => client.cookie?.split('.')[1] ?? '';

  it('one account’s session token does not work under another account’s id', async () => {
    const forged = t.client();
    forged.cookie = `${bob.id}.${token(alice.client)}`;
    expect((await forged.request('GET', '/me')).statusCode).toBe(401);
    forged.cookie = `${admin.cookie?.split('.')[0] ?? ''}.${token(alice.client)}`;
    expect((await forged.request('GET', '/me')).statusCode).toBe(401);
    expect((await alice.client.request('GET', '/me')).statusCode).toBe(200);
  });

  it('signing out ends the caller’s own session and nobody else’s', async () => {
    const carol = await t.createUser('carol-out');
    expect((await carol.client.request('POST', '/auth/logout')).statusCode).toBe(204);
    expect((await alice.client.request('GET', '/me')).statusCode).toBe(200);
    expect((await bob.client.request('GET', '/me')).statusCode).toBe(200);
    expect((await admin.request('GET', '/me')).statusCode).toBe(200);
  });

  it('an administrator disabling one account ends that account’s sessions only', async () => {
    const dave = await t.createUser('dave-disabled');
    const response = await admin.request('PATCH', `/admin/users/${dave.id}`, { disabled: true });
    expect(response.statusCode).toBe(200);
    expect((await dave.client.request('GET', '/me')).statusCode).toBe(401);
    expect((await alice.client.request('GET', '/me')).statusCode).toBe(200);
    expect((await bob.client.request('GET', '/me')).statusCode).toBe(200);
  });

  it('/me always describes the caller', async () => {
    const aliceMe = (await alice.client.request('GET', '/me')).json<{ user: { id: string } }>();
    const bobMe = (await bob.client.request('GET', '/me')).json<{ user: { id: string } }>();
    expect(aliceMe.user.id).toBe(alice.id);
    expect(bobMe.user.id).toBe(bob.id);
  });

  it('an account cannot look up or change another account', async () => {
    for (const [method, path, body] of [
      ['GET', `/admin/users/${alice.id}`, undefined],
      ['PATCH', `/admin/users/${alice.id}`, { disabled: true }],
      ['POST', `/admin/users/${alice.id}/password`, { password: generatePassword() }],
    ] as const) {
      const response = await bob.client.request(method, path, body);
      expect(response.statusCode, `${method} ${path}`).toBe(403);
    }
    expect((await alice.client.request('GET', '/me')).statusCode).toBe(200);
  });

  it('changing one account’s password leaves the other account’s sessions alone', async () => {
    const carol = await t.createUser('carol');
    const response = await carol.client.request('POST', '/me/password', {
      currentPassword: carol.credentials.password,
      newPassword: generatePassword(),
    });
    expect(response.statusCode).toBe(204);
    expect((await alice.client.request('GET', '/me')).statusCode).toBe(200);
    expect((await bob.client.request('GET', '/me')).statusCode).toBe(200);
  });
});
