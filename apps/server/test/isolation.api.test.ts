import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { Client, generatePassword, startTestApp, type TestApp } from './support/app.js';
import { loadSample, sampleCards } from './support/catalog.js';
import { Api, printingFinder, type Copy, type Import } from './support/inventory.js';

/**
 * Multi-user isolation through the HTTP API: one account replays requests
 * using another account's identifiers and must learn and change nothing.
 *
 * Sessions have no routes of their own, so what is exercised for them is how
 * they behave when one account's credentials are presented as, or acted on,
 * another's. Inventory (locations, lots, copies, imports) has routes, and
 * every one of them is replayed here with the other account's identifiers.
 * Each later milestone that adds an owner-scoped resource (decks, revisions)
 * adds its routes in the same shape.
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

  describe('inventory', () => {
    const NOBODY = '00000000-0000-4000-8000-000000000000';
    type Method = 'GET' | 'POST' | 'PATCH' | 'DELETE';
    type Replay = readonly [method: Method, route: string, path: string, body?: unknown];

    let hers: Api;
    let his: Api;
    // Everything Alice owns that has an id.
    let location: string;
    let lot: string;
    let copy: string;
    let preview: string;
    let committed: string;
    // Something of Bob's own, to try to attach to Alice's things.
    let hisLocation: string;
    let hisLot: string;
    let hisPreview: string;

    /** Everything Alice can see of her own inventory, to compare before and after. */
    const everythingOfHers = async () => ({
      collection: await hers.collection('group=printing&limit=200'),
      locations: await hers.locations(),
      imports: await hers.call('GET', '/imports?previews=true'),
      previewRows: await hers.rows(preview),
      committedRows: await hers.rows(committed),
      copies: await hers.call('GET', `/collection/lots/${lot}/copies`),
      ledger: await hers.ledger(lot),
    });

    /** Every inventory route that takes an identifier, with Alice's in it. */
    const replays = (): Replay[] => [
      ['PATCH', '/locations/{id}', `/locations/${location}`, { name: 'Taken' }],
      ['DELETE', '/locations/{id}', `/locations/${location}?moveLotsTo=none`],
      ['GET', '/collection/lots/{id}', `/collection/lots/${lot}`],
      ['PATCH', '/collection/lots/{id}', `/collection/lots/${lot}`, { quantity: 9 }],
      ['GET', '/collection/lots/{id}/ledger', `/collection/lots/${lot}/ledger`],
      ['GET', '/collection/lots/{id}/copies', `/collection/lots/${lot}/copies`],
      ['POST', '/collection/lots/{id}/copies', `/collection/lots/${lot}/copies`, { label: 'x' }],
      ['GET', '/collection/copies/{id}', `/collection/copies/${copy}`],
      ['PATCH', '/collection/copies/{id}', `/collection/copies/${copy}`, { label: 'Taken' }],
      ['DELETE', '/collection/copies/{id}', `/collection/copies/${copy}`],
      ['GET', '/imports/{id}', `/imports/${preview}`],
      ['PATCH', '/imports/{id}', `/imports/${preview}`, { mode: 'set' }],
      ['DELETE', '/imports/{id}', `/imports/${preview}`],
      ['GET', '/imports/{id}/rows', `/imports/${preview}/rows`],
      ['PATCH', '/imports/{id}/rows/{line}', `/imports/${preview}/rows/1`, { finish: 'foil' }],
      ['GET', '/imports/{id}/rows/{line}/printings', `/imports/${preview}/rows/1/printings`],
      ['POST', '/imports/{id}/commit', `/imports/${preview}/commit`, { confirmDuplicate: true }],
      ['POST', '/imports/{id}/undo', `/imports/${committed}/undo`],
    ];

    beforeAll(async () => {
      await loadSample(t.database);
      const printing = printingFinder(await sampleCards());
      hers = new Api(alice.client);
      his = new Api(bob.client);

      location = (await hers.addLocation('Alice’s binder')).id;
      lot = (
        await hers.add({
          printingId: printing('Force of Will', 'all', '28'),
          finish: 'nonfoil',
          quantity: 3,
          locationId: location,
        })
      ).id;
      copy = (
        await hers.call<{ copy: Copy }>(
          'POST',
          `/collection/lots/${lot}/copies`,
          { label: 'Signed' },
          201,
        )
      ).copy.id;
      committed = (
        await hers.commit((await hers.preview({ text: '2 Force of Negation (MH1) 52' })).id)
      ).id;
      preview = (await hers.preview({ text: '1 Force of Negation\n2 Null Rod (WTH) 154' })).id;

      hisLocation = (await his.addLocation('Bob’s box')).id;
      hisLot = (
        await his.add({
          printingId: printing('Null Rod', 'wth', '154'),
          finish: 'nonfoil',
          locationId: hisLocation,
        })
      ).id;
      hisPreview = (await his.preview({ text: '1 Séance (DKA) 20' })).id;
    });

    it('replays every route that takes an identifier', () => {
      // The routes the server documents. One added later without a replay
      // here fails this test, before it can ship unexamined.
      const paths = (
        t.app as unknown as { swagger(): { paths: Record<string, Record<string, unknown>> } }
      ).swagger().paths;
      const documented = Object.entries(paths)
        .filter(([path]) => /^\/api\/v1\/(locations|collection|imports)\/.*\{/.test(path))
        .flatMap(([path, methods]) =>
          Object.keys(methods).map(
            (method) => `${method.toUpperCase()} ${path.replace('/api/v1', '')}`,
          ),
        )
        .sort();
      expect(documented.length).toBeGreaterThan(0);
      expect(
        replays()
          .map(([method, route]) => `${method} ${route}`)
          .sort(),
      ).toEqual(documented);
    });

    it('answers 404 to another account’s identifiers, exactly as to ones that do not exist', async () => {
      const before = await everythingOfHers();
      for (const [who, client] of [
        ['another account', bob.client],
        ['an administrator', admin],
      ] as const) {
        for (const [method, , path, body] of replays()) {
          const response = await client.request(method, path, body);
          expect(response.statusCode, `${who}: ${method} ${path}: ${response.body}`).toBe(404);
          // The same answer as for an identifier nobody has.
          const unknown = await client.request(
            method,
            path.replace(/[0-9a-f]{8}-[0-9a-f-]{27}/, NOBODY),
            body,
          );
          expect(unknown.statusCode, `${who}: ${method} ${path} with no such id`).toBe(404);
          expect(response.json()).toEqual(unknown.json());
        }
      }
      expect(await everythingOfHers()).toEqual(before);
    });

    it('shows an account nothing of another’s in any list', async () => {
      for (const client of [bob.client, admin]) {
        const api = new Api(client);
        const collection = await api.collection('group=printing&limit=200');
        expect(collection.lots.map((entry) => entry.id)).not.toContain(lot);
        expect(collection.lots.map((entry) => entry.printing.name)).not.toContain('Force of Will');
        expect((await api.locations()).map((entry) => entry.id)).not.toContain(location);
        const imports = await api.call<{ imports: Import[] }>('GET', '/imports?previews=true');
        expect(imports.imports.map((entry) => entry.id)).not.toContain(preview);
        expect(imports.imports.map((entry) => entry.id)).not.toContain(committed);
        const sets = await api.call<{ sets: { code: string }[] }>('GET', '/collection/sets');
        expect(sets.sets.map((set) => set.code)).not.toContain('all');
      }
      const bobs = await his.collection();
      expect(bobs.collection).toMatchObject({ cards: 1, distinctCards: 1 });
    });

    it('finds nothing when filtering by another account’s location or import', async () => {
      const byLocation = await his.collection(`location=${location}`);
      expect(byLocation.matched).toMatchObject({ rows: 0, copies: 0 });
      // Totals for the whole collection are still only the caller's own.
      expect(byLocation.collection.cards).toBe(1);
      await his.fails('GET', `/collection?import=${committed}`, undefined, 404);
    });

    it('will not attach an account’s own things to another account’s', async () => {
      const before = await everythingOfHers();
      const printingId = (await his.lot(hisLot)).printing.printingId;
      for (const [method, path, body] of [
        ['POST', '/locations', { name: 'Inside hers', parentId: location }],
        ['PATCH', `/locations/${hisLocation}`, { parentId: location }],
        ['DELETE', `/locations/${hisLocation}?moveLotsTo=${location}`, undefined],
        ['POST', '/collection/lots', { printingId, finish: 'nonfoil', locationId: location }],
        ['PATCH', `/collection/lots/${hisLot}`, { locationId: location }],
        ['POST', '/imports', { text: '1 Null Rod (WTH) 154', locationId: location }],
        ['PATCH', `/imports/${hisPreview}`, { locationId: location }],
      ] as const) {
        const response = await bob.client.request(method, path, body);
        expect(response.statusCode, `${method} ${path}: ${response.body}`).toBe(404);
      }
      expect(await everythingOfHers()).toEqual(before);
      // And Bob's own things are where they were.
      expect(await his.lot(hisLot)).toMatchObject({ quantity: 1, location: { id: hisLocation } });
      expect((await his.locations()).map((entry) => entry.id)).toEqual([hisLocation]);
    });

    it('leaves the owner able to do all of it', async () => {
      for (const [method, , path, body] of replays()) {
        // Left for last: they end what the others act on.
        if (method === 'DELETE' || path.endsWith('/undo')) continue;
        const response = await alice.client.request(method, path, body);
        expect(response.statusCode, `${method} ${path}: ${response.body}`).toBeLessThan(300);
      }
    });
  });
});
