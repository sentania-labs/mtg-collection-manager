import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { startTestApp, type TestApp } from './support/app.js';
import { loadSample, sampleCards, type SampleCard } from './support/catalog.js';
import { Api, printingFinder, type Location } from './support/inventory.js';

interface Priced extends SampleCard {
  prices?: { usd?: string | null; usd_foil?: string | null; usd_etched?: string | null };
}

/** Browsing a collection: search, filters, grouping, sorting, paging and totals. */
describe('collection API', () => {
  let t: TestApp;
  let cards: Priced[];
  let api: Api;
  let binder: Location;
  let box: Location;
  let total = 0;

  /** [name, set, number, finish, quantity, condition, location] */
  const OWNED = [
    ['Force of Will', 'all', '28', 'nonfoil', 2, 'NM', 'binder'],
    ['Force of Will', 'ema', '49', 'foil', 1, 'NM', 'binder'],
    ['Force of Will', '2xm', '51', 'nonfoil', 1, 'NM', 'box'],
    ['Null Rod', 'wth', '154', 'nonfoil', 3, 'NM', null],
    ['Oko, Thief of Crowns', 'eld', '197', 'nonfoil', 2, 'NM', 'box'],
    ['Fire // Ice', 'mh2', '290', 'etched', 1, 'NM', null],
    ['Stony Silence', 'isd', '36', 'nonfoil', 4, 'LP', 'binder'],
  ] as const;

  const price = (name: string, set: string, number: string, finish: string): number => {
    const card = cards.find(
      (c) => c.name === name && c.set === set && c.collector_number === number,
    );
    const text =
      finish === 'foil'
        ? card?.prices?.usd_foil
        : finish === 'etched'
          ? card?.prices?.usd_etched
          : card?.prices?.usd;
    return Number(text ?? 0);
  };

  beforeAll(async () => {
    t = await startTestApp();
    cards = await sampleCards();
    await loadSample(t.database);
    const printing = printingFinder(cards);
    api = new Api((await t.createUser('browser')).client);
    binder = await api.addLocation('Legacy binder', { kind: 'binder' });
    box = await api.addLocation('Bulk box', { kind: 'box' });
    for (const [name, set, number, finish, quantity, condition, place] of OWNED) {
      await api.add({
        printingId: printing(name, set, number),
        finish,
        quantity,
        condition,
        locationId: place === 'binder' ? binder.id : place === 'box' ? box.id : null,
      });
      total += quantity * price(name, set, number, finish);
    }
  });

  afterAll(async () => {
    await t.close();
  });

  it('is empty for an account that owns nothing', async () => {
    const empty = await new Api((await t.createUser('newcomer')).client).collection();
    expect(empty).toMatchObject({
      collection: { cards: 0, distinctCards: 0, printings: 0, value: '0.00' },
      matched: { rows: 0, cards: 0, lots: 0, copies: 0, value: '0.00', ownedInAll: 0 },
      cards: [],
      lots: [],
      hasMore: false,
    });
  });

  it('counts the whole collection and prices it with Scryfall’s estimate and its date', async () => {
    const all = await api.collection();
    expect(all.collection).toEqual({
      cards: 14,
      distinctCards: 5,
      printings: 7,
      value: total.toFixed(2),
    });
    expect(all.matched).toMatchObject({ rows: 5, cards: 5, lots: 7, copies: 14, ownedInAll: 14 });
    expect(all.pricesAsOf).toMatch(/^\d{4}-\d{2}-\d{2}T/);
  });

  it('lists one row per card, by name, with every printing owned underneath', async () => {
    const all = await api.collection();
    expect(all.group).toBe('card');
    expect(all.cards.map((card) => [card.name, card.quantity])).toEqual([
      ['Fire // Ice', 1],
      ['Force of Will', 4],
      ['Null Rod', 3],
      ['Oko, Thief of Crowns', 2],
      ['Stony Silence', 4],
    ]);
    const force = all.cards[1];
    expect(force).toMatchObject({ ownedTotal: 4, typeLine: 'Instant', lotCount: 3 });
    // Oldest printing first: Alliances, Eternal Masters, Double Masters.
    expect(
      force?.lots.map((lot) => [
        lot.printing.set.code,
        lot.finish,
        lot.condition,
        lot.location?.name,
        lot.quantity,
      ]),
    ).toEqual([
      ['all', 'nonfoil', 'NM', 'Legacy binder', 2],
      ['ema', 'foil', 'NM', 'Legacy binder', 1],
      ['2xm', 'nonfoil', 'NM', 'Bulk box', 1],
    ]);
    expect(Number(force?.value)).toBeCloseTo(
      2 * price('Force of Will', 'all', '28', 'nonfoil') +
        price('Force of Will', 'ema', '49', 'foil') +
        price('Force of Will', '2xm', '51', 'nonfoil'),
      2,
    );
  });

  it('finds a card by part of its name and says how many are owned', async () => {
    const found = await api.collection('q=force%20of%20w');
    expect(found.cards.map((card) => card.name)).toEqual(['Force of Will']);
    expect(found.matched).toMatchObject({ cards: 1, lots: 3, copies: 4, ownedInAll: 4 });
    // Accents and punctuation do not matter, as in the catalog.
    expect((await api.collection('q=FIRE%20ice')).cards.map((card) => card.name)).toEqual([
      'Fire // Ice',
    ]);
    expect((await api.collection('q=nothing%20like%20this')).cards).toEqual([]);
  });

  it('searches type, set, location and finish too, and every word must match', async () => {
    const names = async (q: string) =>
      (await api.collection(`q=${encodeURIComponent(q)}`)).cards.map((card) => card.name);
    expect(await names('planeswalker')).toEqual(['Oko, Thief of Crowns']);
    expect(await names('alliances')).toEqual(['Force of Will']);
    expect(await names('ema')).toEqual(['Force of Will']);
    expect(await names('bulk')).toEqual(['Force of Will', 'Oko, Thief of Crowns']);
    expect(await names('etched')).toEqual(['Fire // Ice']);
    expect(await names('foil')).toEqual(['Force of Will']);
    expect(await names('force bulk')).toEqual(['Force of Will']);
    expect(await names('force planeswalker')).toEqual([]);
  });

  it('counts only what a filter matches, and says how many of those cards are owned in all', async () => {
    const ema = await api.collection('set=EMA');
    expect(ema.cards).toHaveLength(1);
    expect(ema.cards[0]).toMatchObject({
      name: 'Force of Will',
      quantity: 1,
      ownedTotal: 4,
      lotCount: 1,
    });
    expect(ema.cards[0]?.lots.map((lot) => lot.printing.set.code)).toEqual(['ema']);
    expect(ema.matched).toMatchObject({ cards: 1, lots: 1, copies: 1, ownedInAll: 4 });
    // The whole collection is described the same whatever the filter.
    expect(ema.collection.cards).toBe(14);
  });

  it('filters by colour, finish, condition, language and location', async () => {
    const names = async (query: string) =>
      (await api.collection(query)).cards.map((card) => card.name);
    expect(await names('colors=W')).toEqual(['Stony Silence']);
    expect(await names('colors=C')).toEqual(['Null Rod']);
    expect(await names('colors=w,c')).toEqual(['Null Rod', 'Stony Silence']);
    expect(await names('colors=R')).toEqual(['Fire // Ice']);
    expect(await names('finish=foil')).toEqual(['Force of Will']);
    expect(await names('finish=etched')).toEqual(['Fire // Ice']);
    expect(await names('condition=LP')).toEqual(['Stony Silence']);
    expect(await names('language=ja')).toEqual([]);
    expect(await names(`location=${binder.id}`)).toEqual(['Force of Will', 'Stony Silence']);
    expect(await names('location=none')).toEqual(['Fire // Ice', 'Null Rod']);
    expect(await names(`location=${box.id}&finish=nonfoil&q=force`)).toEqual(['Force of Will']);
  });

  it('narrows to one card by its id', async () => {
    const oracleId = cards.find((card) => card.name === 'Force of Will')?.oracle_id ?? '';
    const one = await api.collection(`card=${oracleId}`);
    expect(one.cards.map((card) => card.name)).toEqual(['Force of Will']);
    expect(one.cards[0]?.lots).toHaveLength(3);
  });

  it('sorts cards by quantity, type and value', async () => {
    const order = async (query: string) =>
      (await api.collection(query)).cards.map((card) => card.name);
    // Most first by default, then by name.
    expect(await order('sort=quantity')).toEqual([
      'Force of Will',
      'Stony Silence',
      'Null Rod',
      'Oko, Thief of Crowns',
      'Fire // Ice',
    ]);
    expect((await order('sort=quantity&dir=asc'))[0]).toBe('Fire // Ice');
    expect(await order('sort=name&dir=desc')).toEqual([
      'Stony Silence',
      'Oko, Thief of Crowns',
      'Null Rod',
      'Force of Will',
      'Fire // Ice',
    ]);
    const byValue = (await api.collection('sort=value')).cards.map((card) => Number(card.value));
    expect(byValue).toEqual([...byValue].sort((a, b) => b - a));
    const byType = (await api.collection('sort=type')).cards.map((card) => card.typeLine);
    expect(byType).toEqual([...byType].sort());
  });

  it('lists one row per lot when grouped by printing', async () => {
    const flat = await api.collection('group=printing');
    expect(flat.group).toBe('printing');
    expect(flat.cards).toEqual([]);
    expect(flat.matched.rows).toBe(7);
    expect(flat.lots.map((lot) => `${lot.printing.name} ${lot.printing.set.code}`)).toEqual([
      'Fire // Ice mh2',
      'Force of Will all',
      'Force of Will ema',
      'Force of Will 2xm',
      'Null Rod wth',
      'Oko, Thief of Crowns eld',
      'Stony Silence isd',
    ]);
    const stony = flat.lots.at(-1);
    expect(stony).toMatchObject({ quantity: 4, condition: 'LP', unitPrice: '1.40', value: '5.60' });
  });

  it('sorts lots by quantity, set, location and value', async () => {
    const lots = async (query: string) => (await api.collection(`group=printing&${query}`)).lots;
    expect((await lots('sort=quantity'))[0]?.printing.name).toBe('Stony Silence');
    expect((await lots('sort=set')).map((lot) => lot.printing.set.code)).toEqual([
      '2xm',
      'all',
      'eld',
      'ema',
      'isd',
      'mh2',
      'wth',
    ]);
    // Named places first, by name; cards kept nowhere in particular last.
    expect((await lots('sort=location')).map((lot) => lot.location?.name ?? null)).toEqual([
      'Bulk box',
      'Bulk box',
      'Legacy binder',
      'Legacy binder',
      'Legacy binder',
      null,
      null,
    ]);
    const values = (await lots('sort=value')).map((lot) => Number(lot.value));
    expect(values).toEqual([...values].sort((a, b) => b - a));
  });

  it('refuses a sort that does not belong to the grouping', async () => {
    const byCard = await api.fails('GET', '/collection?sort=location', undefined, 400);
    expect(byCard.message).toMatch(/grouped by card sort by: name, quantity, type, value/);
    await api.fails('GET', '/collection?group=printing&sort=type', undefined, 400);
    await api.fails('GET', '/collection?colors=X', undefined, 400);
    await api.fails('GET', '/collection?location=somewhere', undefined, 400);
    await api.fails('GET', '/collection?limit=0', undefined, 400);
  });

  it('pages, and says whether there is more', async () => {
    const first = await api.collection('limit=2');
    expect(first.cards.map((card) => card.name)).toEqual(['Fire // Ice', 'Force of Will']);
    expect(first.hasMore).toBe(true);
    expect(first.matched.rows).toBe(5);
    const last = await api.collection('limit=2&offset=4');
    expect(last.cards.map((card) => card.name)).toEqual(['Stony Silence']);
    expect(last.hasMore).toBe(false);

    const lots = await api.collection('group=printing&limit=3&offset=3');
    expect(lots.lots).toHaveLength(3);
    expect(lots.hasMore).toBe(true);
    expect((await api.collection('group=printing&limit=3&offset=6')).hasMore).toBe(false);
  });

  it('lists the sets owned, newest first, for a filter to offer', async () => {
    const { sets } = await api.call<{ sets: { code: string; name: string; cards: number }[] }>(
      'GET',
      '/collection/sets',
    );
    expect(sets.map((set) => [set.code, set.cards])).toEqual([
      ['mh2', 1],
      ['2xm', 1],
      ['eld', 2],
      ['ema', 1],
      ['isd', 4],
      ['wth', 3],
      ['all', 2],
    ]);
    expect(sets[0]?.name).toBe('Modern Horizons 2');
  });

  it('lists at most a hundred lots under one card, and says how many there are', async () => {
    // One card in more lots than a page of cards should carry: every paper
    // printing of Force of Will, in every finish, in each of five conditions.
    const hoarder = new Api((await t.createUser('hoarder')).client);
    const lines = ['Name,Set code,Collector number,Foil,Quantity,Condition,Scryfall ID'];
    for (const condition of ['mint', 'excellent', 'good', 'Heavily Played', 'poor']) {
      for (const card of cards as (Priced & { digital: boolean; finishes: string[] })[]) {
        if (card.name !== 'Force of Will' || card.digital) continue;
        for (const finish of card.finishes) {
          lines.push(
            `${card.name},${card.set},${card.collector_number},${finish},1,${condition},${card.id}`,
          );
        }
      }
    }
    const preview = await hoarder.preview({ text: lines.join('\n') });
    const lots = preview.summary.new;
    expect(lots).toBeGreaterThan(100);
    await hoarder.commit(preview.id);

    const page = await hoarder.collection();
    expect(page.cards).toHaveLength(1);
    expect(page.cards[0]).toMatchObject({ name: 'Force of Will', quantity: lots, lotCount: lots });
    expect(page.cards[0]?.lots).toHaveLength(100);
    expect(page.matched).toMatchObject({ lots, copies: lots });
    // Oldest printing first, so the cut is at the newest.
    expect(page.cards[0]?.lots[0]?.printing.set.code).toBe('all');

    // The rest are a request away, a page at a time.
    const oracleId = page.cards[0]?.oracleId ?? '';
    const seen = new Set<string>();
    for (let offset = 0; ; offset += 60) {
      const more = await hoarder.collection(
        `group=printing&card=${oracleId}&limit=60&offset=${offset}`,
      );
      for (const lot of more.lots) seen.add(lot.id);
      if (!more.hasMore) break;
    }
    expect(seen.size).toBe(lots);
  });

  it('shows a dozen rows and more in one request, as the collection screen needs', async () => {
    const page = await api.collection('group=printing&limit=200');
    expect(page.lots).toHaveLength(7);
    await api.fails('GET', '/collection?limit=201', undefined, 400);
  });
});
