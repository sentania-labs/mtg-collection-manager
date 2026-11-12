import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { startTestApp, type TestApp } from './support/app.js';
import { loadSample, sampleCards, type SampleCard } from './support/catalog.js';
import { Api, printingFinder, type Copy } from './support/inventory.js';

/** Locations, lots, the ledger and identified copies over HTTP, against real card data. */
describe('inventory API', () => {
  let t: TestApp;
  let cards: SampleCard[];
  let printing: ReturnType<typeof printingFinder>;
  let serial = 0;

  /** A new account with nothing in it, so each group of tests starts from empty. */
  const account = async () => new Api((await t.createUser(`collector${++serial}`)).client);

  beforeAll(async () => {
    t = await startTestApp();
    cards = await sampleCards();
    await loadSample(t.database);
    printing = printingFinder(cards);
  });

  afterAll(async () => {
    await t.close();
  });

  it('needs a signed-in account', async () => {
    const anonymous = t.client();
    for (const [method, path] of [
      ['GET', '/locations'],
      ['POST', '/locations'],
      ['GET', '/collection'],
      ['GET', '/collection/sets'],
      ['POST', '/collection/lots'],
    ] as const) {
      expect((await anonymous.request(method, path, {})).statusCode, `${method} ${path}`).toBe(401);
    }
  });

  describe('locations', () => {
    let api: Api;

    beforeAll(async () => {
      api = await account();
    });

    it('start empty', async () => {
      expect(await api.locations()).toEqual([]);
    });

    it('are created with a name and a kind', async () => {
      const binder = await api.addLocation('Legacy binder', { kind: 'binder' });
      expect(binder).toMatchObject({
        name: 'Legacy binder',
        kind: 'binder',
        parentId: null,
        path: ['Legacy binder'],
        lots: 0,
        cards: 0,
      });
      expect((await api.addLocation('  Bulk box  ')).name).toBe('Bulk box');
      expect((await api.addLocation('Shelf')).kind).toBe('other');
    });

    it('nest, and are listed in path order', async () => {
      const binder = (await api.locations()).find((l) => l.name === 'Legacy binder');
      const page = await api.addLocation('Page 1', { parentId: binder?.id });
      expect(page.path).toEqual(['Legacy binder', 'Page 1']);
      expect((await api.locations()).map((l) => l.path.join(' / '))).toEqual([
        'Bulk box',
        'Legacy binder',
        'Legacy binder / Page 1',
        'Shelf',
      ]);
    });

    it('keep a location with the locations inside it, even when sibling names start the same', async () => {
      const other = await account();
      const box = await other.addLocation('Box');
      await other.addLocation('Box 2');
      await other.addLocation('Box-b');
      await other.addLocation('Aaa', { parentId: box.id });
      await other.addLocation('Shelf', { parentId: box.id });
      expect((await other.locations()).map((l) => l.path.join(' / '))).toEqual([
        'Box',
        'Box / Aaa',
        'Box / Shelf',
        'Box 2',
        'Box-b',
      ]);
    });

    it('cannot share a name with a location beside them, whatever the capitals', async () => {
      const error = await api.fails('POST', '/locations', { name: 'bulk BOX' }, 409);
      expect(error.message).toMatch(/already a location with that name/);
      // The same name inside another location is a different place.
      const shelf = (await api.locations()).find((l) => l.name === 'Shelf');
      expect((await api.addLocation('Page 1', { parentId: shelf?.id })).path).toEqual([
        'Shelf',
        'Page 1',
      ]);
    });

    it('are renamed, re-kinded and moved', async () => {
      const shelf = (await api.locations()).find((l) => l.name === 'Shelf');
      const box = (await api.locations()).find((l) => l.name === 'Bulk box');
      const moved = await api.call<{ location: { path: string[]; kind: string } }>(
        'PATCH',
        `/locations/${box?.id}`,
        { name: 'Bulk', kind: 'box', parentId: shelf?.id },
      );
      expect(moved.location).toMatchObject({ path: ['Shelf', 'Bulk'], kind: 'box' });
      const out = await api.call<{ location: { path: string[] } }>(
        'PATCH',
        `/locations/${box?.id}`,
        { parentId: null },
      );
      expect(out.location.path).toEqual(['Bulk']);
    });

    it('cannot be put inside themselves, directly or the long way round', async () => {
      const all = await api.locations();
      const binder = all.find((l) => l.path.join('/') === 'Legacy binder');
      const page = all.find((l) => l.path.join('/') === 'Legacy binder/Page 1');
      const self = await api.fails(
        'PATCH',
        `/locations/${binder?.id}`,
        { parentId: binder?.id },
        400,
      );
      expect(self.message).toMatch(/inside itself/);
      const loop = await api.fails(
        'PATCH',
        `/locations/${binder?.id}`,
        { parentId: page?.id },
        400,
      );
      expect(loop.message).toMatch(/inside itself/);
      expect((await api.locations()).find((l) => l.id === binder?.id)?.parentId).toBeNull();
    });

    it('cannot be put inside each other by two requests at once', async () => {
      const a = await api.addLocation('Ring A');
      const b = await api.addLocation('Ring B');
      const [first, second] = await Promise.all([
        api.client.request('PATCH', `/locations/${a.id}`, { parentId: b.id }),
        api.client.request('PATCH', `/locations/${b.id}`, { parentId: a.id }),
      ]);
      expect([first.statusCode, second.statusCode].sort()).toEqual([200, 400]);
      const paths = (await api.locations()).map((l) => l.path);
      expect(paths.every((path) => path.length <= 2)).toBe(true);
      for (const id of [a.id, b.id]) {
        await api.call('PATCH', `/locations/${id}`, { parentId: null });
        await api.call('DELETE', `/locations/${id}`, undefined, 204);
      }
    });

    it('refuse a parent that does not exist, and names that are empty or too long', async () => {
      await api.fails(
        'POST',
        '/locations',
        { name: 'Orphan', parentId: '00000000-0000-4000-8000-000000000000' },
        404,
      );
      await api.fails('POST', '/locations', { name: '   ' }, 400);
      await api.fails('POST', '/locations', { name: 'x'.repeat(81) }, 400);
      await api.fails('POST', '/locations', { name: 'Tin', kind: 'vault' }, 400);
    });

    it('are removed when empty, and not while they have locations inside', async () => {
      const all = await api.locations();
      const binder = all.find((l) => l.path.join('/') === 'Legacy binder');
      const page = all.find((l) => l.path.join('/') === 'Legacy binder/Page 1');
      const error = await api.fails('DELETE', `/locations/${binder?.id}`, undefined, 409);
      expect(error.message).toMatch(/other locations inside/);
      await api.call('DELETE', `/locations/${page?.id}`, undefined, 204);
      await api.call('DELETE', `/locations/${binder?.id}`, undefined, 204);
      expect((await api.locations()).map((l) => l.name)).not.toContain('Legacy binder');
      await api.fails('DELETE', `/locations/${binder?.id}`, undefined, 404);
    });
  });

  describe('lots', () => {
    let api: Api;
    let fowAll: string;
    let fowEma: string;

    beforeAll(async () => {
      api = await account();
      fowAll = printing('Force of Will', 'all', '28');
      fowEma = printing('Force of Will', 'ema', '49');
    });

    it('start when cards are added, and say what they are worth', async () => {
      const lot = await api.add({ printingId: fowAll, finish: 'nonfoil', quantity: 2 });
      expect(lot).toMatchObject({
        printing: {
          printingId: fowAll,
          name: 'Force of Will',
          set: { code: 'all', name: 'Alliances' },
          collectorNumber: '28',
          withdrawn: false,
        },
        finish: 'nonfoil',
        condition: 'NM',
        language: 'en',
        location: null,
        quantity: 2,
        copies: 0,
        unitPrice: '67.40',
        value: '134.80',
        lastImport: null,
        importedQuantity: null,
      });
    });

    it('grow when the same cards are added to the same place', async () => {
      const first = await api.add({ printingId: fowAll, finish: 'nonfoil' }, 200);
      expect(first.quantity).toBe(3);
      const collection = await api.collection();
      expect(collection.collection.cards).toBe(3);
      expect(collection.cards[0]?.lots).toHaveLength(1);
    });

    it('are separate for another finish, condition, language or place', async () => {
      const box = await api.addLocation('Box');
      const base = { printingId: fowEma, finish: 'nonfoil' };
      const ids = new Set([
        (await api.add(base)).id,
        (await api.add({ ...base, finish: 'foil' })).id,
        (await api.add({ ...base, condition: 'LP' })).id,
        (await api.add({ ...base, language: 'ja' })).id,
        (await api.add({ ...base, locationId: box.id })).id,
      ]);
      expect(ids.size).toBe(5);
      expect((await api.add({ ...base, locationId: box.id }, 200)).quantity).toBe(2);
    });

    it('refuse cards that cannot exist', async () => {
      const foil = await api.fails(
        'POST',
        '/collection/lots',
        { printingId: fowAll, finish: 'foil' },
        400,
      );
      expect(foil.message).toMatch(/does not exist in foil.*nonfoil/);
      await api.fails(
        'POST',
        '/collection/lots',
        { printingId: '00000000-0000-4000-8000-000000000000', finish: 'nonfoil' },
        404,
      );
      await api.fails(
        'POST',
        '/collection/lots',
        {
          printingId: fowAll,
          finish: 'nonfoil',
          locationId: '00000000-0000-4000-8000-000000000000',
        },
        404,
      );
      for (const bad of [
        { quantity: 0 },
        { quantity: 1.5 },
        { quantity: 100_001 },
        { condition: 'PERFECT' },
        { language: 'xx' },
        { finish: 'glossy' },
      ]) {
        await api.fails(
          'POST',
          '/collection/lots',
          { printingId: fowAll, finish: 'nonfoil', ...bad },
          400,
        );
      }
    });

    it('record every change of quantity in a ledger that adds up to it', async () => {
      const lot = await api.add({
        printingId: printing('Null Rod', 'wth', '154'),
        finish: 'nonfoil',
      });
      await api.add({ printingId: lot.printing.printingId, finish: 'nonfoil', quantity: 2 }, 200);
      expect((await api.patchLot(lot.id, { quantity: 7 })).quantity).toBe(7);
      expect((await api.patchLot(lot.id, { quantity: 4 })).quantity).toBe(4);
      expect((await api.patchLot(lot.id, { quantity: 4 })).quantity).toBe(4);
      const ledger = await api.ledger(lot.id);
      expect(ledger.map((entry) => [entry.reason, entry.delta])).toEqual([
        ['adjust', -3],
        ['adjust', 4],
        ['add', 2],
        ['add', 1],
      ]);
      expect(ledger.reduce((sum, entry) => sum + entry.delta, 0)).toBe(4);
    });

    it('can be emptied and brought back, keeping their history', async () => {
      const lot = await api.add({
        printingId: printing('Oko, Thief of Crowns', 'eld', '197'),
        finish: 'nonfoil',
      });
      const before = (await api.collection()).collection.cards;
      expect((await api.patchLot(lot.id, { quantity: 0 })).quantity).toBe(0);

      const emptied = await api.collection('q=oko');
      expect(emptied.cards).toEqual([]);
      expect(emptied.collection.cards).toBe(before - 1);
      expect((await api.lot(lot.id)).quantity).toBe(0);

      const back = await api.patchLot(lot.id, { quantity: 1 });
      expect(back).toMatchObject({ id: lot.id, quantity: 1 });
      expect((await api.collection('q=oko')).cards[0]?.quantity).toBe(1);
      expect((await api.ledger(lot.id)).map((entry) => entry.delta)).toEqual([1, -1, 1]);
    });

    it('do not come back twice: refilling an emptied lot joins the cards added since', async () => {
      const card = { printingId: printing('Stony Silence', 'isd', '36'), finish: 'nonfoil' };
      const old = await api.add(card);
      await api.patchLot(old.id, { quantity: 0 });
      const fresh = await api.add({ ...card, quantity: 2 });
      expect(fresh.id).not.toBe(old.id);
      const refilled = await api.patchLot(old.id, { quantity: 1 });
      expect(refilled).toMatchObject({ id: fresh.id, quantity: 3 });
      expect((await api.lot(old.id)).quantity).toBe(0);
    });

    it('move as a whole to another place, keeping their id', async () => {
      const shelf = await api.addLocation('Shelf');
      const lot = await api.add({
        printingId: printing('Fire // Ice', 'mh2', '290'),
        finish: 'etched',
        quantity: 2,
      });
      const moved = await api.patchLot(lot.id, { locationId: shelf.id });
      expect(moved).toMatchObject({ id: lot.id, quantity: 2, location: { name: 'Shelf' } });
      // Nothing was added or removed, so the ledger has nothing new to say.
      expect(await api.ledger(lot.id)).toHaveLength(1);
      expect((await api.patchLot(lot.id, { locationId: null })).location).toBeNull();
    });

    it('become one lot when moved to where the same cards already are', async () => {
      const here = await api.addLocation('Here');
      const there = await api.addLocation('There');
      const card = { printingId: printing('Séance', 'dka', '20'), finish: 'nonfoil' };
      const a = await api.add({ ...card, locationId: here.id, quantity: 2 });
      const b = await api.add({ ...card, locationId: there.id, quantity: 3 });

      const merged = await api.patchLot(a.id, { locationId: there.id });
      expect(merged).toMatchObject({ id: b.id, quantity: 5, location: { name: 'There' } });
      expect((await api.lot(a.id)).quantity).toBe(0);
      expect((await api.ledger(a.id)).map((e) => [e.reason, e.delta])).toEqual([
        ['move', -2],
        ['add', 2],
      ]);
      expect((await api.ledger(b.id)).map((e) => [e.reason, e.delta])).toEqual([
        ['move', 2],
        ['add', 3],
      ]);
    });

    it('change condition, finish and language the same way', async () => {
      const card = { printingId: fowEma, finish: 'nonfoil' };
      const lp = (await api.collection('q=force&condition=LP')).cards[0]?.lots[0];
      const nm = (
        await api.collection(
          'q=force&condition=NM&finish=nonfoil&language=en&location=none&set=ema',
        )
      ).cards[0]?.lots[0];
      if (!lp || !nm) throw new Error('the lots added earlier are missing');
      // LP becomes NM, where a lot already is: the two become one.
      const merged = await api.patchLot(lp.id, { condition: 'NM' });
      expect(merged).toMatchObject({ id: nm.id, quantity: nm.quantity + lp.quantity });
      // A finish the printing was not made in is refused.
      await api.fails('PATCH', `/collection/lots/${merged.id}`, { finish: 'etched' }, 400);
      // And a move and a new quantity can be asked for at once.
      const both = await api.patchLot(merged.id, { condition: 'HP', quantity: 9 });
      expect(both).toMatchObject({ id: merged.id, condition: 'HP', quantity: 9 });
      expect(card.printingId).toBe(both.printing.printingId);
    });

    it('keep every card when a move that joins another lot comes with a quantity', async () => {
      const l = await api.addLocation('L');
      const m = await api.addLocation('M');
      const card = { printingId: printing('Jötun Grunt', 'csp', '8'), finish: 'nonfoil' };
      const x = await api.add({ ...card, locationId: l.id, quantity: 4 });
      const y = await api.add({ ...card, locationId: m.id, quantity: 3 });
      // A form that sends the whole lot back: its own quantity, and a new place.
      const moved = await api.patchLot(x.id, { quantity: 4, locationId: m.id });
      expect(moved).toMatchObject({ id: y.id, quantity: 7 });
      // And with a new quantity: five of Z, joining Y's seven.
      const z = await api.add({ ...card, locationId: l.id, quantity: 1 });
      expect(await api.patchLot(z.id, { quantity: 5, locationId: m.id })).toMatchObject({
        id: y.id,
        quantity: 12,
      });
    });

    it('leave the lot that took an emptied lot’s place alone when that lot is refilled elsewhere', async () => {
      const here = await api.addLocation('Refill here');
      const elsewhere = await api.addLocation('Refill elsewhere');
      const card = {
        printingId: printing('Bruna, the Fading Light', 'emn', '15'),
        finish: 'nonfoil',
      };
      // A is emptied; five of the same cards then start B in A's old place.
      const a = await api.add({ ...card, locationId: here.id, quantity: 1 });
      await api.patchLot(a.id, { quantity: 0 });
      const b = await api.add({ ...card, locationId: here.id, quantity: 5 });
      expect(b.id).not.toBe(a.id);
      const copy = await api.call<{ copy: Copy }>(
        'POST',
        `/collection/lots/${b.id}/copies`,
        { label: 'Stays put' },
        201,
      );

      // Two are restored to A, somewhere else.
      const restored = await api.patchLot(a.id, { quantity: 2, locationId: elsewhere.id });
      expect(restored).toMatchObject({
        id: a.id,
        quantity: 2,
        copies: 0,
        location: { name: 'Refill elsewhere' },
      });
      // B keeps its five, its place, and its identified copy.
      expect(await api.lot(b.id)).toMatchObject({
        quantity: 5,
        copies: 1,
        condition: 'NM',
        location: { name: 'Refill here' },
      });
      expect(
        (await api.call<{ copy: Copy }>('GET', `/collection/copies/${copy.copy.id}`)).copy.lotId,
      ).toBe(b.id);
      expect((await api.ledger(b.id)).map((e) => [e.reason, e.delta])).toEqual([['add', 5]]);
      expect((await api.ledger(a.id)).map((e) => [e.reason, e.delta])).toEqual([
        ['adjust', 2],
        ['adjust', -1],
        ['add', 1],
      ]);
    });

    it('do the same when the refill comes with a condition, and join a lot already at the destination', async () => {
      const here = await api.addLocation('Twin here');
      const card = {
        printingId: printing('Gisela, the Broken Blade', 'emn', '28'),
        finish: 'nonfoil',
      };
      const a = await api.add({ ...card, locationId: here.id, quantity: 1 });
      await api.patchLot(a.id, { quantity: 0 });
      const b = await api.add({ ...card, locationId: here.id, quantity: 5 });
      // Three more of the same cards are already there in played condition.
      const played = await api.add({ ...card, locationId: here.id, condition: 'MP', quantity: 3 });

      const restored = await api.patchLot(a.id, { quantity: 2, condition: 'MP' });
      expect(restored).toMatchObject({ id: played.id, quantity: 5, condition: 'MP' });
      expect(await api.lot(b.id)).toMatchObject({ quantity: 5, condition: 'NM' });
      expect((await api.lot(a.id)).quantity).toBe(0);
      // A finish the printing was never made in is still refused, and nothing changes.
      await api.fails('PATCH', `/collection/lots/${a.id}`, { quantity: 1, finish: 'etched' }, 400);
      expect((await api.lot(a.id)).quantity).toBe(0);
    });

    it('answer 404 for a lot that does not exist', async () => {
      const nobody = '00000000-0000-4000-8000-000000000000';
      await api.fails('GET', `/collection/lots/${nobody}`, undefined, 404);
      await api.fails('PATCH', `/collection/lots/${nobody}`, { quantity: 1 }, 404);
      await api.fails('GET', `/collection/lots/${nobody}/ledger`, undefined, 404);
      await api.fails('GET', '/collection/lots/not-an-id', undefined, 400);
    });
  });

  describe('removing a location that holds cards', () => {
    it('is refused until the caller says where the cards go', async () => {
      const api = await account();
      const tin = await api.addLocation('Tin');
      await api.add({
        printingId: printing('Null Rod', 'wth', '154'),
        finish: 'nonfoil',
        locationId: tin.id,
        quantity: 3,
      });
      const error = await api.fails('DELETE', `/locations/${tin.id}`, undefined, 409);
      expect(error).toMatchObject({ code: 'location_in_use', details: { lots: 1, cards: 3 } });
      expect((await api.locations()).find((l) => l.id === tin.id)).toMatchObject({
        lots: 1,
        cards: 3,
      });
    });

    it('moves the cards to another location, joining the same cards already there', async () => {
      const api = await account();
      const tin = await api.addLocation('Tin');
      const box = await api.addLocation('Box');
      const rod = { printingId: printing('Null Rod', 'wth', '154'), finish: 'nonfoil' };
      await api.add({ ...rod, locationId: tin.id, quantity: 3 });
      const inBox = await api.add({ ...rod, locationId: box.id, quantity: 1 });
      const oko = await api.add({
        printingId: printing('Oko, Thief of Crowns', 'eld', '197'),
        finish: 'foil',
        locationId: tin.id,
      });

      await api.fails('DELETE', `/locations/${tin.id}?moveLotsTo=${tin.id}`, undefined, 400);
      await api.call('DELETE', `/locations/${tin.id}?moveLotsTo=${box.id}`, undefined, 204);

      expect((await api.locations()).map((l) => [l.name, l.cards])).toEqual([['Box', 5]]);
      expect(await api.lot(inBox.id)).toMatchObject({ quantity: 4, location: { name: 'Box' } });
      expect(await api.lot(oko.id)).toMatchObject({ quantity: 1, location: { name: 'Box' } });
      expect((await api.collection()).collection.cards).toBe(5);
    });

    it('or leaves them nowhere in particular', async () => {
      const api = await account();
      const tin = await api.addLocation('Tin');
      const lot = await api.add({
        printingId: printing('Null Rod', 'wth', '154'),
        finish: 'nonfoil',
        locationId: tin.id,
        quantity: 2,
      });
      // A lot emptied while it was here must not stand in the way either.
      const gone = await api.add({
        printingId: printing('Séance', 'dka', '20'),
        finish: 'nonfoil',
        locationId: tin.id,
      });
      await api.patchLot(gone.id, { quantity: 0 });

      await api.call('DELETE', `/locations/${tin.id}?moveLotsTo=none`, undefined, 204);
      expect(await api.locations()).toEqual([]);
      expect(await api.lot(lot.id)).toMatchObject({ quantity: 2, location: null });
      expect(await api.lot(gone.id)).toMatchObject({ quantity: 0, location: null });
    });
  });

  describe('individually identified copies', () => {
    let api: Api;
    let lotId: string;
    const copies = async (id: string) =>
      (await api.call<{ copies: Copy[] }>('GET', `/collection/lots/${id}/copies`)).copies;
    const identify = async (id: string, label: string, note?: string) =>
      (
        await api.call<{ copy: Copy }>(
          'POST',
          `/collection/lots/${id}/copies`,
          { label, ...(note === undefined ? {} : { note }) },
          201,
        )
      ).copy;

    beforeAll(async () => {
      api = await account();
      lotId = (
        await api.add({
          printingId: printing('Force of Will', 'all', '28'),
          finish: 'nonfoil',
          quantity: 3,
        })
      ).id;
    });

    it('are members of their lot: identifying one does not add a card', async () => {
      const copy = await identify(lotId, 'Signed by Terese Nielsen', 'GP Columbus 2019');
      expect(copy).toMatchObject({
        lotId,
        label: 'Signed by Terese Nielsen',
        note: 'GP Columbus 2019',
      });
      expect(await api.lot(lotId)).toMatchObject({ quantity: 3, copies: 1 });
      expect((await api.collection()).collection.cards).toBe(3);
      expect(await copies(lotId)).toEqual([expect.objectContaining({ id: copy.id })]);
    });

    it('cannot outnumber the cards in the lot', async () => {
      await identify(lotId, 'Playset, first');
      await identify(lotId, 'Playset, second');
      const error = await api.fails(
        'POST',
        `/collection/lots/${lotId}/copies`,
        { label: 'One too many' },
        409,
      );
      expect(error.message).toMatch(/All 3 of these cards are already individually identified/);
      expect(await copies(lotId)).toHaveLength(3);
    });

    it('keep the lot from shrinking below them', async () => {
      const error = await api.fails('PATCH', `/collection/lots/${lotId}`, { quantity: 2 }, 409);
      expect(error.message).toMatch(/3 of these are individually identified copies/);
      expect((await api.lot(lotId)).quantity).toBe(3);
      expect((await api.patchLot(lotId, { quantity: 5 })).quantity).toBe(5);
    });

    it('are relabelled without moving', async () => {
      const [first] = await copies(lotId);
      const changed = await api.call<{ copy: Copy }>('PATCH', `/collection/copies/${first?.id}`, {
        label: 'Signed, artist proof',
        note: '   ',
      });
      expect(changed.copy).toMatchObject({
        id: first?.id,
        lotId,
        label: 'Signed, artist proof',
        note: null,
      });
    });

    it('move to a lot of one when given a condition of their own, and keep their id', async () => {
      const [first] = await copies(lotId);
      const moved = await api.call<{ copy: Copy }>('PATCH', `/collection/copies/${first?.id}`, {
        condition: 'HP',
      });
      expect(moved.copy.id).toBe(first?.id);
      expect(moved.copy.lotId).not.toBe(lotId);

      expect(await api.lot(lotId)).toMatchObject({ quantity: 4, copies: 2, condition: 'NM' });
      expect(await api.lot(moved.copy.lotId)).toMatchObject({
        quantity: 1,
        copies: 1,
        condition: 'HP',
      });
      // Still five cards: the copy moved, it was not added.
      expect((await api.collection()).collection.cards).toBe(5);
      expect((await api.ledger(moved.copy.lotId)).map((e) => [e.reason, e.delta])).toEqual([
        ['move', 1],
      ]);
    });

    it('join a lot that is already there when moved to its place', async () => {
      const shelf = await api.addLocation('Shelf');
      const [first, second] = await copies(lotId);
      const a = await api.call<{ copy: Copy }>('PATCH', `/collection/copies/${first?.id}`, {
        locationId: shelf.id,
      });
      const b = await api.call<{ copy: Copy }>('PATCH', `/collection/copies/${second?.id}`, {
        locationId: shelf.id,
      });
      expect(b.copy.lotId).toBe(a.copy.lotId);
      expect(await api.lot(a.copy.lotId)).toMatchObject({
        quantity: 2,
        copies: 2,
        location: { name: 'Shelf' },
      });
      expect(await api.lot(lotId)).toMatchObject({ quantity: 2, copies: 0 });
    });

    it('follow their lot when the whole lot joins another', async () => {
      const shelfLot = (await api.collection('q=shelf&group=printing')).lots[0];
      if (!shelfLot) throw new Error('the lot on the shelf is missing');
      const merged = await api.patchLot(shelfLot.id, { locationId: null });
      expect(merged).toMatchObject({ id: lotId, quantity: 4, copies: 2 });
      expect((await copies(lotId)).map((copy) => copy.lotId)).toEqual([lotId, lotId]);
    });

    it('stop being identified without the card going anywhere', async () => {
      const [first] = await copies(lotId);
      await api.call('DELETE', `/collection/copies/${first?.id}`, undefined, 204);
      expect(await api.lot(lotId)).toMatchObject({ quantity: 4, copies: 1 });
      await api.fails('DELETE', `/collection/copies/${first?.id}`, undefined, 404);
      await api.fails('GET', `/collection/copies/${first?.id}`, undefined, 404);
    });

    it('need a card to identify, and a label', async () => {
      const empty = await api.add({
        printingId: printing('Null Rod', 'wth', '154'),
        finish: 'nonfoil',
      });
      await api.patchLot(empty.id, { quantity: 0 });
      const error = await api.fails(
        'POST',
        `/collection/lots/${empty.id}/copies`,
        { label: 'Ghost' },
        409,
      );
      expect(error.message).toMatch(/empty/);
      await api.fails('POST', `/collection/lots/${lotId}/copies`, { label: '  ' }, 400);
      await api.fails(
        'POST',
        '/collection/lots/00000000-0000-4000-8000-000000000000/copies',
        { label: 'x' },
        404,
      );
    });
  });
});
