import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { Client, generatePassword, startTestApp, type TestApp } from './support/app.js';

interface SessionsBody {
  sessions: { id: string; current: boolean }[];
}

/**
 * Multi-user isolation through the HTTP API: one account replays requests
 * using another account's identifiers and must learn and change nothing.
 *
 * Sessions are the only owner-scoped resource so far. Each later milestone
 * that adds one (locations, lots, imports, decks, revisions) adds its routes
 * here in the same shape: list, read, change and delete with the other
 * account's identifiers.
 */
describe('multi-user isolation over HTTP', () => {
  let t: TestApp;
  let alice: { id: string; client: Client };
  let bob: { id: string; client: Client };
  let admin: Client;

  const sessionIds = async (client: Client) =>
    (await client.request('GET', '/sessions')).json<SessionsBody>().sessions.map((s) => s.id);

  beforeAll(async () => {
    t = await startTestApp();
    alice = await t.createUser('alice');
    bob = await t.createUser('bob');
    admin = await t.adminClient();
  });

  afterAll(async () => {
    await t.close();
  });

  it('each account’s session list contains only its own sessions', async () => {
    const aliceSessions = await sessionIds(alice.client);
    const bobSessions = await sessionIds(bob.client);
    expect(aliceSessions.length).toBeGreaterThan(0);
    expect(bobSessions.length).toBeGreaterThan(0);
    expect(aliceSessions.filter((id) => bobSessions.includes(id))).toEqual([]);
  });

  it('an account cannot end another account’s session, and is told only "not found"', async () => {
    const [aliceSession] = await sessionIds(alice.client);
    const response = await bob.client.request('DELETE', `/sessions/${aliceSession ?? ''}`);
    expect(response.statusCode).toBe(404);

    const missing = await bob.client.request(
      'DELETE',
      '/sessions/00000000-0000-4000-8000-000000000000',
    );
    // Someone else's session and a session that never existed look identical.
    expect(response.json()).toEqual(missing.json());
    expect(await sessionIds(alice.client)).toContain(aliceSession);
  });

  it('an administrator gets no special access to another account’s sessions', async () => {
    const [aliceSession] = await sessionIds(alice.client);
    const response = await admin.request('DELETE', `/sessions/${aliceSession ?? ''}`);
    expect(response.statusCode).toBe(404);
    expect(await sessionIds(admin)).not.toContain(aliceSession);
    expect((await alice.client.request('GET', '/me')).statusCode).toBe(200);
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
