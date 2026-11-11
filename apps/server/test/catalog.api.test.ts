import { sql } from 'kysely';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { requestSync } from '../src/catalog/queries.js';
import { Client, startTestApp, type TestApp } from './support/app.js';
import { loadSample, sampleCards, type SampleCard } from './support/catalog.js';

interface Printing {
  printingId: string;
  oracleId: string;
  name: string;
  set: { code: string; name: string };
  collectorNumber: string;
  lang: string;
  releasedAt: string;
  finishes: string[];
  digital: boolean;
  faces: { name: string; artist: string | null; image: boolean }[];
  prices: { usd: string | null; usdFoil: string | null; usdEtched: string | null; asOf: string };
  withdrawn: boolean;
  replacedBy: string | null;
}
interface Card {
  oracleId: string;
  name: string;
  typeLine: string;
  manaCost: string | null;
  layout: string;
  extra: boolean;
  printingCount: number;
  printings?: Printing[];
}
interface CardDetail extends Card {
  oracleText: string | null;
  faces: { name: string; oracleText: string | null }[];
  legalities: Record<string, string>;
  withdrawn: boolean;
}
interface SearchBody {
  cards: Card[];
  hasMore: boolean;
  fuzzy: boolean;
}
interface ErrorBody {
  error: { code: string; message: string };
}
interface Sync {
  id: string;
  status: string;
  trigger: string;
  force: boolean;
  requestedBy: string | null;
}

/** The catalog over HTTP, against real card data. */
describe('catalog API', () => {
  let t: TestApp;
  let cards: SampleCard[];
  let user: Client;
  let admin: Client;
  let forceOfWill: string;

  const search = async (query: string) => {
    const response = await user.request('GET', `/catalog/cards?${query}`);
    expect(response.statusCode, response.body).toBe(200);
    return response.json<SearchBody>();
  };
  const names = async (query: string) => (await search(query)).cards.map((card) => card.name);
  const oracleId = (name: string) => {
    const id = cards.find((card) => card.name === name)?.oracle_id;
    if (id === undefined) throw new Error(`no ${name} in the sample`);
    return id;
  };

  beforeAll(async () => {
    t = await startTestApp();
    cards = await sampleCards();
    await loadSample(t.database);
    user = (await t.createUser('reader')).client;
    admin = await t.adminClient();
    forceOfWill = oracleId('Force of Will');
  });

  afterAll(async () => {
    await t.close();
  });

  describe('access', () => {
    it('needs a signed-in account, and nothing more', async () => {
      const anonymous = t.client();
      for (const [method, path, body] of [
        ['GET', '/catalog/status', undefined],
        ['GET', '/catalog/cards?q=force', undefined],
        ['GET', `/catalog/cards/${forceOfWill}`, undefined],
        ['GET', `/catalog/cards/${forceOfWill}/printings`, undefined],
        ['GET', '/catalog/printings?set=all&number=28', undefined],
        ['GET', `/catalog/printings/${cards[0]?.id ?? ''}`, undefined],
        ['GET', `/catalog/printings/${cards[0]?.id ?? ''}/image`, undefined],
        ['GET', '/catalog/sets', undefined],
        ['GET', '/catalog/formats', undefined],
        ['POST', '/catalog/legality', { format: 'legacy', oracleIds: [forceOfWill] }],
      ] as const) {
        expect((await anonymous.request(method, path, body)).statusCode, path).toBe(401);
        const signedIn = await user.request(method, path, body);
        expect([200, 503], `${method} ${path}: ${signedIn.statusCode}`).toContain(
          signedIn.statusCode,
        );
      }
    });

    it('keeps card data administration for administrators', async () => {
      for (const [method, path, body] of [
        ['GET', '/admin/catalog/syncs', undefined],
        ['POST', '/admin/catalog/syncs', {}],
        ['GET', '/admin/catalog/image-cache', undefined],
        ['DELETE', '/admin/catalog/image-cache', undefined],
      ] as const) {
        expect((await t.client().request(method, path, body)).statusCode, path).toBe(401);
        const response = await user.request(method, path, body);
        expect(response.statusCode, `${method} ${path}`).toBe(403);
      }
    });

    it('is read-only to the application role, in the database as well', async () => {
      const actor = { userId: (await t.createUser('prober')).id };
      for (const statement of [
        sql`UPDATE oracle_card SET name = 'Changed'`,
        sql`DELETE FROM printing`,
        sql`INSERT INTO card_set (set_code, name, set_type) VALUES ('zzz', 'Z', 'core')`,
        sql`UPDATE catalog_sync SET status = 'failed'`,
        sql`DELETE FROM printing_migration`,
      ]) {
        await expect(
          t.db.withActor(actor, (scope) => statement.execute(scope.trx)),
        ).rejects.toThrow(/permission denied/);
      }
    });

    it('lets only an administrator ask for a sync, in the database as well', async () => {
      const actor = { userId: (await t.createUser('wannabe')).id };
      await expect(t.db.withActor(actor, (scope) => requestSync(scope, false))).rejects.toThrow(
        /row-level security/,
      );
      const adminId = (await admin.request('GET', '/me')).json<{ user: { id: string } }>().user.id;
      // Nor can an administrator fill in the columns that record an outcome.
      for (const statement of [
        sql`INSERT INTO catalog_sync (trigger, status, requested_by, error) VALUES ('manual', 'queued', ${adminId}, 'made up')`,
        sql`INSERT INTO catalog_sync (trigger, status, requested_by, bulk_type) VALUES ('manual', 'queued', ${adminId}, 'x')`,
        sql`INSERT INTO catalog_sync (trigger, status, requested_by, counts) VALUES ('manual', 'queued', ${adminId}, '{"printings": 1}')`,
      ]) {
        await expect(
          t.db.withActor({ userId: adminId }, (scope) => statement.execute(scope.trx)),
        ).rejects.toThrow(/permission denied/);
      }
      // An administrator cannot write a finished run, or one in someone else's name.
      for (const statement of [
        sql`INSERT INTO catalog_sync (trigger, status, requested_by) VALUES ('manual', 'succeeded', ${adminId})`,
        sql`INSERT INTO catalog_sync (trigger, status, requested_by) VALUES ('schedule', 'queued', ${adminId})`,
        sql`INSERT INTO catalog_sync (trigger, status, requested_by) VALUES ('manual', 'queued', ${actor.userId})`,
      ]) {
        await expect(
          t.db.withActor({ userId: adminId }, (scope) => statement.execute(scope.trx)),
        ).rejects.toThrow(/row-level security/);
      }
    });
  });

  describe('search', () => {
    it('finds Force of Will from "force of w", with every printing', async () => {
      const body = await search('q=force+of+w&include=printings');
      expect(body.fuzzy).toBe(false);
      expect(body.cards.map((card) => card.name)).toEqual(['Force of Will']);
      const [card] = body.cards;
      expect(card).toMatchObject({
        oracleId: forceOfWill,
        typeLine: 'Instant',
        manaCost: '{3}{U}{U}',
        extra: false,
        printingCount: 20,
      });
      expect(card?.printings).toHaveLength(20);
      expect(new Set(card?.printings?.map((printing) => printing.printingId)).size).toBe(20);
      expect(card?.printings?.map((printing) => printing.printingId).sort()).toEqual(
        cards
          .filter((c) => c.name === 'Force of Will')
          .map((c) => c.id)
          .sort(),
      );
      expect(card?.printings?.every((printing) => printing.oracleId === forceOfWill)).toBe(true);
    });

    it('ranks an exact name first, then names that start with what was typed', async () => {
      expect(await names('q=force+of')).toEqual([
        'Force of Will',
        'Force of Vigor',
        'Force of Negation',
      ]);
      // A word inside the name matches too, after names that start with it.
      expect(await names('q=will')).toEqual(['Force of Will']);
      expect((await names('q=fire'))[0]).toBe('Fire // Ice');
      expect(await names('q=Force+of+Will')).toEqual(['Force of Will']);
    });

    it('ignores case, accents and punctuation', async () => {
      expect(await names('q=LIM+DUL')).toEqual(["Lim-Dûl's Vault"]);
      expect(await names(`q=${encodeURIComponent("lim-dûl's")}`)).toEqual(["Lim-Dûl's Vault"]);
      expect(await names('q=jotun')).toEqual(['Jötun Grunt']);
      expect(await names('q=seance')).toEqual(['Séance']);
      expect(await names('q=urzas+saga')).toEqual(["Urza's Saga"]);
      expect(await names('q=oko+thief')).toEqual(['Oko, Thief of Crowns']);
    });

    it('offers the nearest names when nothing contains what was typed', async () => {
      const body = await search('q=force+of+wil1');
      expect(body.fuzzy).toBe(true);
      expect(body.cards[0]?.name).toBe('Force of Will');
      const typo = await search('q=blakc+lotus');
      expect(typo.fuzzy).toBe(true);
      expect(typo.cards[0]?.name).toBe('Black Lotus');
    });

    it('pages through the nearest names the same way as any other result', async () => {
      // "forse of" is in no name, and is near more than one of the Force cards.
      const all = await search('q=forse+of&limit=50');
      expect(all.fuzzy).toBe(true);
      expect(all.cards.length).toBeGreaterThanOrEqual(2);

      const first = await search('q=forse+of&limit=1');
      expect(first).toMatchObject({ fuzzy: true, hasMore: true });
      expect(first.cards).toHaveLength(1);
      // The second page is the next nearest name, not an empty page.
      const second = await search('q=forse+of&limit=1&offset=1');
      expect(second.fuzzy).toBe(true);
      expect([...first.cards, ...second.cards].map((card) => card.name)).toEqual(
        all.cards.slice(0, 2).map((card) => card.name),
      );
      // And past the last of them, an empty page.
      const beyond = await search(`q=forse+of&limit=1&offset=${all.cards.length}`);
      expect(beyond).toEqual({ cards: [], hasMore: false, fuzzy: false });

      // A page beyond the end of an ordinary result is empty, not a guess.
      expect(await search('q=force+of&offset=10')).toEqual({
        cards: [],
        hasMore: false,
        fuzzy: false,
      });
    });

    it('finds nothing for something that is not near any name', async () => {
      expect(await search('q=zzzzqqqq')).toEqual({ cards: [], hasMore: false, fuzzy: false });
      expect(await search('q=%21%21%21')).toEqual({ cards: [], hasMore: false, fuzzy: false });
    });

    it('lists extras after real cards, and leaves them out on request', async () => {
      const withExtras = await search('q=marit');
      expect(withExtras.cards.map((card) => [card.name, card.extra])).toEqual([
        ['Marit Lage', true],
      ]);
      expect(await names('q=marit&extras=false')).toEqual([]);
      const all = await search('limit=50');
      const firstExtra = all.cards.findIndex((card) => card.extra);
      expect(firstExtra).toBeGreaterThan(-1);
    });

    it('filters by format: banned cards are not playable', async () => {
      expect(await names('q=oko&format=legacy')).toEqual([]);
      expect(await names('q=oko&format=vintage')).toEqual(['Oko, Thief of Crowns']);
      // Restricted still counts as playable.
      expect(await names('q=black+lotus&format=vintage')).toEqual(['Black Lotus']);
      expect(await names('q=black+lotus&format=legacy')).toEqual([]);
    });

    it('searches rules text and type line', async () => {
      expect(await names(`text=${encodeURIComponent('exile a blue card')}`)).toEqual([
        'Force of Negation',
        'Force of Will',
      ]);
      expect(await names('type=saga&extras=false')).toEqual(["Urza's Saga"]);
      expect(await names('type=planeswalker&q=oko')).toEqual(['Oko, Thief of Crowns']);
      expect(await names('type=100%25')).toEqual([]);
    });

    it('pages, and says whether there is more', async () => {
      const first = await search('limit=5');
      const second = await search('limit=5&offset=5');
      expect(first.cards).toHaveLength(5);
      expect(first.hasMore).toBe(true);
      expect(second.cards).toHaveLength(5);
      const seen = new Set([...first.cards, ...second.cards].map((card) => card.oracleId));
      expect(seen.size).toBe(10);
      const everything = await search('limit=50');
      expect(everything.hasMore).toBe(false);
      expect(everything.cards).toHaveLength(27);
    });

    it('keeps the page short when printings are attached', async () => {
      const body = await search('limit=50&include=printings');
      expect(body.cards).toHaveLength(10);
      expect(body.hasMore).toBe(true);
      expect(body.cards.every((card) => card.printings?.length === card.printingCount)).toBe(true);
    });

    it.each([
      ['an empty name', 'q='],
      ['a limit that is too large', 'limit=500'],
      ['a format that is not a format name', 'format=Legacy%27'],
      ['an unknown include', 'include=everything'],
    ])('rejects %s', async (_label, query) => {
      const response = await user.request('GET', `/catalog/cards?${query}`);
      expect(response.statusCode).toBe(400);
      expect(response.json<ErrorBody>().error.code).toBe('validation_failed');
    });
  });

  describe('cards and printings', () => {
    it('gives a card’s rules text, faces and legality in every format', async () => {
      const response = await user.request('GET', `/catalog/cards/${forceOfWill}`);
      expect(response.statusCode).toBe(200);
      const card = response.json<{ card: CardDetail }>().card;
      expect(card).toMatchObject({ name: 'Force of Will', printingCount: 20, withdrawn: false });
      expect(card.oracleText).toContain('Counter target spell');
      expect(card.legalities).toMatchObject({
        legacy: 'legal',
        vintage: 'legal',
        modern: 'not_legal',
      });
      expect(Object.keys(card.legalities).length).toBeGreaterThan(15);

      const delver = (
        await user.request(
          'GET',
          `/catalog/cards/${oracleId('Delver of Secrets // Insectile Aberration')}`,
        )
      ).json<{ card: CardDetail }>().card;
      expect(delver.faces.map((face) => face.name)).toEqual([
        'Delver of Secrets',
        'Insectile Aberration',
      ]);
    });

    it('lists a card’s printings newest first, with set, number, language and finishes', async () => {
      const response = await user.request('GET', `/catalog/cards/${forceOfWill}/printings`);
      const printings = response.json<{ printings: Printing[] }>().printings;
      expect(printings).toHaveLength(20);
      const dates = printings.map((printing) => printing.releasedAt);
      expect(dates).toEqual([...dates].sort().reverse());
      expect(printings.at(-1)).toMatchObject({
        set: { code: 'all', name: 'Alliances' },
        lang: 'en',
        finishes: ['nonfoil'],
        releasedAt: '1996-06-10',
        withdrawn: false,
        replacedBy: null,
      });
      expect(printings.map((printing) => printing.lang)).toContain('ja');
      expect(printings.some((printing) => printing.finishes.includes('foil'))).toBe(true);
      for (const printing of printings) {
        expect(printing.faces[0]).toMatchObject({ name: 'Force of Will', image: true });
        expect(printing.faces[0]?.artist).toBeTruthy();
      }
    });

    it('never hands a client Scryfall’s image addresses', async () => {
      const response = await user.request('GET', `/catalog/cards/${forceOfWill}/printings`);
      expect(response.body).not.toContain('scryfall.io');
      const found = await search('q=force+of+w&include=printings');
      expect(JSON.stringify(found)).not.toContain('scryfall.io');
    });

    it('labels prices as an estimate with the date they were taken', async () => {
      const response = await user.request('GET', `/catalog/cards/${forceOfWill}/printings`);
      const alliances = response.json<{ printings: Printing[] }>().printings.at(-1);
      expect(alliances?.prices.usd).toMatch(/^\d+\.\d{2}$/);
      expect(alliances?.prices.usdFoil).toBeNull();
      expect(Number.isNaN(Date.parse(alliances?.prices.asOf ?? ''))).toBe(false);
    });

    it('finds a printing by set code and collector number, as printed on the card', async () => {
      const source = cards.find((card) => card.name === 'Force of Will' && card.set === 'all');
      const found = await user.request(
        'GET',
        `/catalog/printings?set=ALL&number=${source?.collector_number ?? ''}`,
      );
      expect(found.json<{ printings: Printing[] }>().printings.map((p) => p.printingId)).toEqual([
        source?.id,
      ]);

      const star = await user.request(
        'GET',
        `/catalog/printings?set=war&number=${encodeURIComponent('97★')}`,
      );
      expect(star.json<{ printings: Printing[] }>().printings).toMatchObject([
        { name: 'Liliana, Dreadhorde General', lang: 'ja', collectorNumber: '97★' },
      ]);
      const wrongLanguage = await user.request(
        'GET',
        `/catalog/printings?set=war&number=${encodeURIComponent('97★')}&lang=en`,
      );
      expect(wrongLanguage.json<{ printings: Printing[] }>().printings).toEqual([]);
      const none = await user.request('GET', '/catalog/printings?set=all&number=9999');
      expect(none.json<{ printings: Printing[] }>().printings).toEqual([]);
    });

    it('gives one printing by id', async () => {
      const source = cards.find((card) => card.layout === 'transform');
      const response = await user.request('GET', `/catalog/printings/${source?.id ?? ''}`);
      expect(response.statusCode).toBe(200);
      const printing = response.json<{ printing: Printing }>().printing;
      expect(printing.name).toBe('Delver of Secrets // Insectile Aberration');
      expect(printing.faces).toHaveLength(2);
    });

    it('answers 404 for ids that are not in the catalog, and 400 for things that are not ids', async () => {
      const unknown = '00000000-0000-4000-8000-000000000000';
      for (const path of [
        `/catalog/cards/${unknown}`,
        `/catalog/cards/${unknown}/printings`,
        `/catalog/printings/${unknown}`,
        `/catalog/printings/${unknown}/image`,
      ]) {
        const response = await user.request('GET', path);
        expect(response.statusCode, path).toBe(404);
        expect(response.json<ErrorBody>().error.code).toBe('not_found');
      }
      expect((await user.request('GET', '/catalog/cards/force-of-will')).statusCode).toBe(400);
      expect((await user.request('GET', "/catalog/printings/1'%20OR%201=1")).statusCode).toBe(400);
    });
  });

  describe('sets and formats', () => {
    it('lists sets newest first, with how many printings each has', async () => {
      const response = await user.request('GET', '/catalog/sets');
      const sets = response.json<{
        sets: { code: string; name: string; releasedAt: string; printingCount: number }[];
      }>().sets;
      expect(sets).toHaveLength(new Set(cards.map((card) => card.set)).size);
      const dates = sets.map((set) => set.releasedAt);
      expect(dates).toEqual([...dates].sort().reverse());
      expect(sets.find((set) => set.code === 'all')).toMatchObject({
        name: 'Alliances',
        printingCount: cards.filter((card) => card.set === 'all').length,
      });
      expect(sets.reduce((total, set) => total + set.printingCount, 0)).toBe(188);
    });

    it('lists the formats there is legality for', async () => {
      const formats = (await user.request('GET', '/catalog/formats')).json<{ formats: string[] }>()
        .formats;
      expect(formats).toEqual(expect.arrayContaining(['legacy', 'vintage', 'modern', 'commander']));
      expect(formats).toEqual([...formats].sort());
    });
  });

  describe('legality', () => {
    it('says what a format makes of each card in a list', async () => {
      const unknown = '00000000-0000-4000-8000-000000000000';
      const response = await user.request('POST', '/catalog/legality', {
        format: 'legacy',
        oracleIds: [
          forceOfWill,
          oracleId('Oko, Thief of Crowns'),
          oracleId('Black Lotus'),
          oracleId("Kemba's Outfitter"),
          forceOfWill,
          unknown,
        ],
      });
      expect(response.statusCode).toBe(200);
      expect(response.json()).toEqual({
        format: 'legacy',
        cards: [
          { oracleId: oracleId('Black Lotus'), name: 'Black Lotus', status: 'banned' },
          { oracleId: forceOfWill, name: 'Force of Will', status: 'legal' },
          {
            oracleId: oracleId("Kemba's Outfitter"),
            name: "Kemba's Outfitter",
            status: 'not_legal',
          },
          {
            oracleId: oracleId('Oko, Thief of Crowns'),
            name: 'Oko, Thief of Crowns',
            status: 'banned',
          },
        ],
        unknown: [unknown],
      });

      const vintage = await user.request('POST', '/catalog/legality', {
        format: 'vintage',
        oracleIds: [oracleId('Black Lotus')],
      });
      expect(vintage.json<{ cards: { status: string }[] }>().cards[0]?.status).toBe('restricted');
    });

    it('reports a status it does not know as not_legal instead of failing', async () => {
      const silence = oracleId('Stony Silence');
      const store = (status: string) =>
        t.database.asOwner((client) =>
          client.query(
            `UPDATE oracle_card SET legalities = jsonb_set(legalities, '{legacy}', to_jsonb($2::text))
              WHERE oracle_id = $1`,
            [silence, status],
          ),
        );
      // As if a later Scryfall status had reached the table.
      await store('suspended');
      try {
        const card = await user.request('GET', `/catalog/cards/${silence}`);
        expect(card.statusCode, card.body).toBe(200);
        expect(card.json<{ card: CardDetail }>().card.legalities).toMatchObject({
          legacy: 'not_legal',
          vintage: 'legal',
        });

        const checked = await user.request('POST', '/catalog/legality', {
          format: 'legacy',
          oracleIds: [silence],
        });
        expect(checked.statusCode, checked.body).toBe(200);
        expect(checked.json<{ cards: { status: string }[] }>().cards).toMatchObject([
          { status: 'not_legal' },
        ]);
        // Not playable, so the format filter leaves it out.
        expect(await names('q=stony+silence&format=legacy')).toEqual([]);
      } finally {
        await store('legal');
      }
      expect(await names('q=stony+silence&format=legacy')).toEqual(['Stony Silence']);
    });

    it('answers 404 for a format the catalog does not have', async () => {
      const response = await user.request('POST', '/catalog/legality', {
        format: 'tiny_leaders',
        oracleIds: [forceOfWill],
      });
      expect(response.statusCode).toBe(404);
    });

    it('rejects an empty list, a huge one, and ids that are not ids', async () => {
      for (const oracleIds of [[], Array.from({ length: 501 }, () => forceOfWill), ['x']]) {
        const response = await user.request('POST', '/catalog/legality', {
          format: 'legacy',
          oracleIds,
        });
        expect(response.statusCode).toBe(400);
      }
    });
  });

  describe('status', () => {
    it('says how current the data is and who to credit', async () => {
      const response = await user.request('GET', '/catalog/status');
      const body = response.json<{
        dataAsOf: string;
        lastCheckedAt: string;
        syncing: boolean;
        sets: number;
        cards: number;
        printings: number;
        attribution: {
          source: string;
          sourceUrl: string;
          notice: string;
          fanContentNotice: string;
        };
      }>();
      expect(body).toMatchObject({ syncing: false, cards: 27, printings: 188 });
      expect(Number.isNaN(Date.parse(body.dataAsOf))).toBe(false);
      expect(Number.isNaN(Date.parse(body.lastCheckedAt))).toBe(false);
      expect(body.attribution.source).toBe('Scryfall');
      expect(body.attribution.notice).toMatch(/not affiliated with or endorsed by Scryfall/);
      expect(body.attribution.fanContentNotice).toMatch(/Fan Content Policy/);
    });
  });

  describe('sync now', () => {
    it('queues a request, once, and records who asked', async () => {
      const adminId = (await admin.request('GET', '/me')).json<{ user: { id: string } }>().user.id;
      const first = await admin.request('POST', '/admin/catalog/syncs', { force: true });
      expect(first.statusCode).toBe(202);
      const created = first.json<{ sync: Sync; created: boolean }>();
      expect(created).toMatchObject({
        created: true,
        sync: { status: 'queued', trigger: 'manual', force: true, requestedBy: adminId },
      });

      // Asking again while one waits returns the same one. A body is optional.
      const again = await admin.request('POST', '/admin/catalog/syncs');
      expect(again.statusCode, again.body).toBe(202);
      expect(again.json<{ sync: Sync; created: boolean }>()).toMatchObject({
        created: false,
        sync: { id: created.sync.id, status: 'queued' },
      });

      const status = (await user.request('GET', '/catalog/status')).json<{ syncing: boolean }>();
      expect(status.syncing).toBe(true);

      const history = (await admin.request('GET', '/admin/catalog/syncs?limit=2')).json<{
        syncs: Sync[];
      }>().syncs;
      expect(history.map((sync) => [sync.status, sync.trigger])).toEqual([
        ['queued', 'manual'],
        ['succeeded', 'cli'],
      ]);

      // A run in progress counts the same way: asking returns it, not a second one.
      await t.database.asOwner((client) =>
        client.query(
          "UPDATE catalog_sync SET status = 'running', started_at = now() WHERE id = $1",
          [created.sync.id],
        ),
      );
      const during = await admin.request('POST', '/admin/catalog/syncs');
      expect(during.json<{ sync: Sync; created: boolean }>()).toMatchObject({
        created: false,
        sync: { id: created.sync.id, status: 'running' },
      });

      const audit = (await admin.request('GET', '/admin/audit-events?limit=5')).json<{
        events: { action: string; actorId: string; targetId: string | null; detail: unknown }[];
      }>().events;
      expect(audit.filter((event) => event.action === 'catalog.sync_requested')).toEqual([
        {
          ...audit.find((event) => event.action === 'catalog.sync_requested'),
          actorId: adminId,
          targetId: created.sync.id,
          detail: { force: true },
        },
      ]);
    });
  });
});
