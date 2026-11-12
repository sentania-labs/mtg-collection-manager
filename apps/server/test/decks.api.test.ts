import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { startTestApp, type TestApp } from './support/app.js';
import { loadSample, sampleCards } from './support/catalog.js';
import { cardFinder, DeckApi, deckFixture, listOf, type Deck } from './support/decks.js';
import { Api, printingFinder } from './support/inventory.js';

/**
 * Decks over HTTP, against the real card data in the catalog sample: making
 * and changing decks, the list each one is working on, the printing chosen
 * for a card, what the account owns of it, the format check, and lists in
 * and out as text. Revisions have a file of their own.
 */
describe('decks', () => {
  let t: TestApp;
  let api: DeckApi;
  let inventory: Api;
  let card: (name: string) => string;
  let printing: (name: string, set: string, number: string) => string;
  let legacyList: string;

  const names = (cards: { name: string }[]) => cards.map((entry) => entry.name);
  const find = (deck: Deck, zone: 'main' | 'side', name: string) => {
    const found = deck[zone].find((entry) => entry.name === name);
    if (!found) throw new Error(`${name} is not in the ${zone} of ${deck.name}`);
    return found;
  };

  beforeAll(async () => {
    t = await startTestApp();
    await loadSample(t.database);
    const sample = await sampleCards();
    card = cardFinder(sample);
    printing = printingFinder(sample);
    const alice = await t.createUser('alice');
    api = new DeckApi(alice.client);
    inventory = new Api(alice.client);
    legacyList = await deckFixture('legacy-deck.txt');
  });

  afterAll(async () => {
    await t.close();
  });

  describe('formats', () => {
    it('offers the formats Arcana knows, then any others the card data has', async () => {
      const { formats } = await api.call<{
        formats: { format: string; name: string; deckRules: boolean; inCatalog: boolean }[];
      }>('GET', '/decks/formats');
      expect(formats.slice(0, 4)).toEqual([
        { format: 'legacy', name: 'Legacy', deckRules: true, inCatalog: true },
        { format: 'vintage', name: 'Vintage', deckRules: true, inCatalog: true },
        { format: 'modern', name: 'Modern', deckRules: true, inCatalog: true },
        { format: 'pioneer', name: 'Pioneer', deckRules: true, inCatalog: true },
      ]);
      expect(formats.find((entry) => entry.format === 'commander')).toEqual({
        format: 'commander',
        name: 'Commander',
        deckRules: false,
        inCatalog: true,
      });
      // A format Scryfall added that Arcana has no name for yet.
      expect(formats.at(-1)).toMatchObject({ format: 'tlr', deckRules: false, inCatalog: true });
      expect(new Set(formats.map((entry) => entry.format)).size).toBe(formats.length);
    });
  });

  describe('creating, renaming and deleting', () => {
    it('creates an empty Legacy deck by default', async () => {
      const deck = await api.create('  Bant Beanstalk ');
      expect(deck).toMatchObject({
        name: 'Bant Beanstalk',
        format: 'legacy',
        formatName: 'Legacy',
        mainCount: 0,
        sideCount: 0,
        revisionCount: 0,
        head: null,
        dirty: false,
        changes: null,
        main: [],
        side: [],
        ownership: { needed: 0, owned: 0, missing: [] },
        value: null,
      });
      // An empty deck is not a legal one, and says why.
      expect(deck.legality).toEqual({
        format: 'legacy',
        checked: 'deck',
        legal: false,
        problems: [
          { code: 'main_too_small', message: 'main deck has 0 cards (60 minimum)', oracleId: null },
        ],
      });
    });

    it('takes any format the card data has, and no other', async () => {
      expect((await api.create('Odd one', 'tlr')).format).toBe('tlr');
      expect(
        (await api.fails('POST', '/decks', { name: 'x', format: 'tiny_leaders' }, 400)).message,
      ).toMatch(/not a format Arcana knows/);
      await api.fails('POST', '/decks', { name: 'x', format: 'Legacy' }, 400);
    });

    it('wants a name', async () => {
      await api.fails('POST', '/decks', { name: '   ' }, 400);
      await api.fails('POST', '/decks', { name: 'x'.repeat(101) }, 400);
      await api.fails('POST', '/decks', { name: 'a\u0000b' }, 400);
      await api.fails('POST', '/decks', {}, 400);
    });

    it('renames a deck and changes its format', async () => {
      const deck = await api.create('Working title', 'modern');
      const renamed = await api.call<{ deck: Deck }>('PATCH', `/decks/${deck.id}`, {
        name: 'Izzet Delver',
        format: 'legacy',
      });
      expect(renamed.deck).toMatchObject({ name: 'Izzet Delver', format: 'legacy' });
      const onlyName = await api.call<{ deck: Deck }>('PATCH', `/decks/${deck.id}`, {
        name: 'Delver',
      });
      expect(onlyName.deck).toMatchObject({ name: 'Delver', format: 'legacy' });
      await api.fails('PATCH', `/decks/${deck.id}`, { format: 'nope' }, 400);
      await api.fails('PATCH', `/decks/${deck.id}`, { name: '' }, 400);
    });

    it('lists decks most recently changed first', async () => {
      const first = await api.create('Listed first');
      const second = await api.create('Listed second');
      expect((await api.list()).slice(0, 2).map((deck) => deck.name)).toEqual([
        'Listed second',
        'Listed first',
      ]);
      await api.add(first.id, { oracleId: card('Null Rod') });
      const [top] = await api.list();
      expect(top).toMatchObject({ id: first.id, mainCount: 1, sideCount: 0, dirty: true });
      expect(top).not.toHaveProperty('main');
      expect((await api.list()).map((deck) => deck.id)).toContain(second.id);
    });

    it('deletes a deck out of sight, and brings it back exactly as it was', async () => {
      const deck = await api.create('To be deleted');
      await api.paste(deck.id, '4 Force of Will (ALL) 28\n\n2 Null Rod');
      await api.save(deck.id, { name: 'Before deleting' });
      await api.add(deck.id, { oracleId: card('Stony Silence'), zone: 'side' });
      const before = await api.deck(deck.id);
      const historyBefore = await api.history(deck.id);

      await api.call('DELETE', `/decks/${deck.id}`, undefined, 204);
      expect((await api.list()).map((entry) => entry.id)).not.toContain(deck.id);
      for (const [method, path, body] of [
        ['GET', `/decks/${deck.id}`, undefined],
        ['PATCH', `/decks/${deck.id}`, { name: 'Ghost' }],
        ['DELETE', `/decks/${deck.id}`, undefined],
        ['POST', `/decks/${deck.id}/cards`, { oracleId: card('Null Rod') }],
        ['GET', `/decks/${deck.id}/revisions`, undefined],
        ['GET', `/decks/${deck.id}/revisions/1`, undefined],
        ['POST', `/decks/${deck.id}/revisions`, {}],
        ['POST', `/decks/${deck.id}/revisions/1/restore`, undefined],
        ['GET', `/decks/${deck.id}/compare?from=1`, undefined],
        ['GET', `/decks/${deck.id}/export`, undefined],
      ] as const) {
        expect((await api.fails(method, path, body, 404)).message).toBe('Deck not found.');
      }

      const back = await api.call<{ deck: Deck }>('POST', `/decks/${deck.id}/undelete`);
      expect({ ...back.deck, updatedAt: '' }).toEqual({ ...before, updatedAt: '' });
      const historyAfter = await api.history(deck.id);
      expect(historyAfter.revisions).toEqual(historyBefore.revisions);
      // Asking again is no error, and a deck nobody has is not found.
      await api.call('POST', `/decks/${deck.id}/undelete`);
      await api.fails(
        'POST',
        '/decks/00000000-0000-4000-8000-000000000000/undelete',
        undefined,
        404,
      );
    });
  });

  describe('the working list', () => {
    let deckId: string;

    beforeAll(async () => {
      deckId = (await api.create('Edits')).id;
    });

    it('adds a card to the main deck, one copy at a time unless told otherwise', async () => {
      const force = card('Force of Will');
      let deck = await api.add(deckId, { oracleId: force });
      expect(find(deck, 'main', 'Force of Will')).toMatchObject({
        oracleId: force,
        quantity: 1,
        typeLine: 'Instant',
        typeGroup: 'Instant',
        manaCost: '{3}{U}{U}',
        cmc: 5,
        colors: ['U'],
        printing: null,
        legality: 'legal',
        needed: 1,
      });
      deck = await api.add(deckId, { oracleId: force, quantity: 2 });
      expect(find(deck, 'main', 'Force of Will').quantity).toBe(3);
      deck = await api.add(deckId, { oracleId: force, zone: 'side' });
      expect(find(deck, 'side', 'Force of Will').quantity).toBe(1);
      expect(find(deck, 'main', 'Force of Will').needed).toBe(4);
      expect(deck).toMatchObject({ mainCount: 3, sideCount: 1, dirty: true });
    });

    it('sets what a zone holds, the same however many times it is said', async () => {
      const rod = card('Null Rod');
      for (let attempt = 0; attempt < 2; attempt += 1) {
        const deck = await api.set(deckId, rod, { main: 2 });
        expect(find(deck, 'main', 'Null Rod').quantity).toBe(2);
        expect(names(deck.side)).not.toContain('Null Rod');
      }
      // Moving it to the sideboard.
      let deck = await api.set(deckId, rod, { main: 0, side: 2 });
      expect(names(deck.main)).not.toContain('Null Rod');
      expect(find(deck, 'side', 'Null Rod').quantity).toBe(2);
      // What is left out stays as it is.
      deck = await api.set(deckId, rod, { main: 1 });
      expect(find(deck, 'main', 'Null Rod').quantity).toBe(1);
      expect(find(deck, 'side', 'Null Rod').quantity).toBe(2);
      // Zero everywhere takes the card out.
      deck = await api.set(deckId, rod, { main: 0, side: 0 });
      expect(names([...deck.main, ...deck.side])).not.toContain('Null Rod');
    });

    it('takes a card out of both zones, and does not mind one that is not there', async () => {
      const delver = card('Delver of Secrets // Insectile Aberration');
      await api.set(deckId, delver, { main: 4, side: 1 });
      let deck = await api.remove(deckId, delver);
      expect(names([...deck.main, ...deck.side])).not.toContain(
        'Delver of Secrets // Insectile Aberration',
      );
      const before = listOf(deck);
      deck = await api.remove(deckId, delver);
      expect(listOf(deck)).toEqual(before);
    });

    it('lists each zone by type and then by name', async () => {
      const deck = await api.create('Ordered');
      const pasted = await api.paste(
        deck.id,
        "1 Urza's Saga\n1 Null Rod\n1 Force of Will\n1 Dandân\n1 Fire // Ice\n1 Oko, Thief of Crowns\n1 Stony Silence\n1 Bonecrusher Giant",
      );
      expect(pasted.deck.main.map((entry) => [entry.typeGroup, entry.name])).toEqual([
        ['Creature', 'Bonecrusher Giant // Stomp'],
        ['Creature', 'Dandân'],
        ['Planeswalker', 'Oko, Thief of Crowns'],
        ['Instant', 'Fire // Ice'],
        ['Instant', 'Force of Will'],
        ['Artifact', 'Null Rod'],
        ['Enchantment', 'Stony Silence'],
        ['Land', "Urza's Saga"],
      ]);
    });

    it('refuses what cannot be in a deck', async () => {
      // A card nobody has printed.
      await api.fails(
        'POST',
        `/decks/${deckId}/cards`,
        { oracleId: '00000000-0000-4000-8000-000000000000' },
        404,
      );
      // A token.
      const token = await api.fails(
        'POST',
        `/decks/${deckId}/cards`,
        { oracleId: card('Marit Lage') },
        400,
      );
      expect(token.message).toMatch(/token, emblem or art card/);
      // More copies than a zone holds.
      await api.fails(
        'POST',
        `/decks/${deckId}/cards`,
        { oracleId: card('Dandân'), quantity: 1000 },
        400,
      );
      await api.set(deckId, card('Dandân'), { main: 999 });
      const full = await api.fails(
        'POST',
        `/decks/${deckId}/cards`,
        { oracleId: card('Dandân') },
        400,
      );
      expect(full.message).toMatch(/at most 999 copies/);
      await api.fails('PATCH', `/decks/${deckId}/cards/${card('Dandân')}`, { main: -1 }, 400);
      await api.fails('PATCH', `/decks/${deckId}/cards/${card('Dandân')}`, { main: 1.5 }, 400);
      await api.fails(
        'POST',
        `/decks/${deckId}/cards`,
        { oracleId: card('Dandân'), zone: 'maybe' },
        400,
      );
      await api.remove(deckId, card('Dandân'));
    });

    it('replaces the whole list with exactly what it is given', async () => {
      const deck = await api.create('Replaced');
      await api.paste(deck.id, '4 Force of Will\n2 Null Rod');
      const replaced = await api.call<{ deck: Deck }>('PUT', `/decks/${deck.id}/cards`, {
        cards: [
          { oracleId: card('Dandân'), quantity: 4 },
          { oracleId: card('Dandân'), quantity: 1 },
          { oracleId: card('Stony Silence'), zone: 'side', quantity: 2 },
        ],
      });
      expect(listOf(replaced.deck)).toEqual(['main 5 Dandân', 'side 2 Stony Silence']);
      const emptied = await api.call<{ deck: Deck }>('PUT', `/decks/${deck.id}/cards`, {
        cards: [],
      });
      expect(emptied.deck).toMatchObject({ mainCount: 0, sideCount: 0 });
      // One printing per card.
      const split = await api.fails(
        'PUT',
        `/decks/${deck.id}/cards`,
        {
          cards: [
            {
              oracleId: card('Force of Will'),
              quantity: 2,
              printingId: printing('Force of Will', 'all', '28'),
            },
            {
              oracleId: card('Force of Will'),
              quantity: 2,
              printingId: printing('Force of Will', 'ema', '49'),
            },
          ],
        },
        400,
      );
      expect(split.message).toMatch(/one printing of a card/);
    });
  });

  describe('printings', () => {
    let deckId: string;
    const force = () => card('Force of Will');

    beforeAll(async () => {
      deckId = (await api.create('Printings')).id;
      await api.set(deckId, force(), { main: 3, side: 1 });
    });

    it('shows the newest paper printing in English for a card with no printing chosen', async () => {
      const deck = await api.deck(deckId);
      const entry = find(deck, 'main', 'Force of Will');
      expect(entry.printing).toBeNull();
      // Secrets of Strixhaven, April 2026: newer than the Japanese printings beside it.
      expect(entry.displayPrinting).toMatchObject({
        set: { code: 'soa' },
        collectorNumber: '19',
        image: true,
        withdrawn: false,
      });
      expect(entry.unitPrice).toBe('62.46');
    });

    it('chooses one printing for a card, in both zones', async () => {
      const alliances = printing('Force of Will', 'all', '28');
      const deck = await api.set(deckId, force(), { printingId: alliances });
      for (const zone of ['main', 'side'] as const) {
        expect(find(deck, zone, 'Force of Will')).toMatchObject({
          printing: {
            printingId: alliances,
            set: { code: 'all', name: 'Alliances' },
            collectorNumber: '28',
            releasedAt: '1996-06-10',
          },
          displayPrinting: { printingId: alliances },
          unitPrice: '67.40',
        });
      }
      // Counts are untouched.
      expect(find(deck, 'main', 'Force of Will').quantity).toBe(3);
      expect(find(deck, 'side', 'Force of Will').quantity).toBe(1);
    });

    it('keeps the printing when copies are added, and changes it when one is named', async () => {
      const alliances = printing('Force of Will', 'all', '28');
      const eternal = printing('Force of Will', 'ema', '49');
      let deck = await api.add(deckId, { oracleId: force(), zone: 'side' });
      expect(find(deck, 'side', 'Force of Will')).toMatchObject({
        quantity: 2,
        printing: { printingId: alliances },
      });
      deck = await api.add(deckId, { oracleId: force(), zone: 'side', printingId: eternal });
      expect(find(deck, 'main', 'Force of Will').printing?.printingId).toBe(eternal);
      expect(find(deck, 'side', 'Force of Will')).toMatchObject({
        quantity: 3,
        printing: { printingId: eternal },
      });
    });

    it('goes back to any printing', async () => {
      const deck = await api.set(deckId, force(), { printingId: null });
      expect(find(deck, 'main', 'Force of Will').printing).toBeNull();
      expect(find(deck, 'side', 'Force of Will').printing).toBeNull();
    });

    it('refuses a printing of another card, and a printing nobody has printed', async () => {
      const wrong = await api.fails(
        'PATCH',
        `/decks/${deckId}/cards/${force()}`,
        { printingId: printing('Null Rod', 'wth', '154') },
        400,
      );
      expect(wrong.message).toBe('That printing is not a printing of Force of Will.');
      await api.fails(
        'PATCH',
        `/decks/${deckId}/cards/${force()}`,
        { printingId: '00000000-0000-4000-8000-000000000000' },
        404,
      );
      expect(find(await api.deck(deckId), 'main', 'Force of Will').printing).toBeNull();
    });
  });

  describe('what the account owns', () => {
    let deckId: string;

    beforeAll(async () => {
      const binder = await inventory.addLocation('Legacy binder');
      await inventory.add({
        printingId: printing('Force of Will', 'all', '28'),
        finish: 'nonfoil',
        quantity: 2,
        locationId: binder.id,
      });
      await inventory.add({
        printingId: printing('Force of Will', 'ema', '49'),
        finish: 'foil',
        quantity: 1,
      });
      await inventory.add({
        printingId: printing('Null Rod', 'wth', '154'),
        finish: 'nonfoil',
        quantity: 4,
      });
      deckId = (await api.create('Owned')).id;
      await api.paste(deckId, '4 Force of Will\n1 Dandân\n\n2 Null Rod\n1 Force of Will');
    });

    it('counts every copy of a card, whatever its printing, finish or place', async () => {
      const deck = await api.deck(deckId);
      const main = find(deck, 'main', 'Force of Will');
      expect(main).toMatchObject({ quantity: 4, owned: 3, needed: 5, missing: 2 });
      expect(main.ownedLots).toEqual([
        {
          printingId: printing('Force of Will', 'ema', '49'),
          set: { code: 'ema', name: 'Eternal Masters' },
          collectorNumber: '49',
          finish: 'foil',
          quantity: 1,
        },
        {
          printingId: printing('Force of Will', 'all', '28'),
          set: { code: 'all', name: 'Alliances' },
          collectorNumber: '28',
          finish: 'nonfoil',
          quantity: 2,
        },
      ]);
      // The sideboard copy is the same card: the same answer.
      expect(find(deck, 'side', 'Force of Will')).toMatchObject({
        owned: 3,
        needed: 5,
        missing: 2,
      });
      expect(find(deck, 'side', 'Null Rod')).toMatchObject({ owned: 4, needed: 2, missing: 0 });
      expect(find(deck, 'main', 'Dandân')).toMatchObject({ owned: 0, needed: 1, missing: 1 });
    });

    it('shows a printing the account owns when none is chosen', async () => {
      const deck = await api.deck(deckId);
      expect(find(deck, 'main', 'Force of Will').displayPrinting).toMatchObject({
        printingId: printing('Force of Will', 'ema', '49'),
      });
    });

    it('adds up what the deck needs against what is owned', async () => {
      const deck = await api.deck(deckId);
      expect(deck.ownership).toEqual({
        needed: 8,
        owned: 5,
        missing: [
          { oracleId: card('Dandân'), name: 'Dandân', quantity: 1 },
          { oracleId: card('Force of Will'), name: 'Force of Will', quantity: 2 },
        ],
      });
    });

    it('does not reserve cards: a second deck is told the same copies are owned', async () => {
      const other = await api.create('Also wants Force of Will');
      const pasted = await api.paste(other.id, '3 Force of Will\n4 Null Rod');
      expect(find(pasted.deck, 'main', 'Force of Will')).toMatchObject({ owned: 3, missing: 0 });
      expect(find(pasted.deck, 'main', 'Null Rod')).toMatchObject({ owned: 4, missing: 0 });
      expect(pasted.deck.ownership).toEqual({ needed: 7, owned: 7, missing: [] });
      // And the first deck's answer has not moved.
      expect(find(await api.deck(deckId), 'main', 'Force of Will')).toMatchObject({ owned: 3 });
      // Nor has the collection: decks do not touch it.
      const collection = await inventory.collection();
      expect(collection.collection.cards).toBe(7);
    });

    it('follows the collection as it changes', async () => {
      await inventory.add({ printingId: printing('Dandân', 'arn', '12'), finish: 'nonfoil' });
      const deck = await api.deck(deckId);
      expect(find(deck, 'main', 'Dandân')).toMatchObject({ owned: 1, missing: 0 });
      expect(deck.ownership.missing.map((entry) => entry.name)).toEqual(['Force of Will']);
    });

    it('prices the list at the chosen printing, or the newest', async () => {
      const priced = await api.create('Priced');
      let deck = (await api.paste(priced.id, '2 Null Rod\n1 Force of Will (ALL) 28')).deck;
      // 2 × 107.30 (Weatherlight) + 67.40 (Alliances).
      expect(deck.value).toBe('282.00');
      expect(deck.pricesAsOf).not.toBeNull();
      deck = await api.set(priced.id, card('Force of Will'), { printingId: null });
      // Any printing: priced at the newest, 62.46.
      expect(deck.value).toBe('277.06');
    });

    it('says which decks use a card', async () => {
      const usage = await api.call<{
        cards: {
          oracleId: string;
          decks: { id: string; name: string; main: number; side: number }[];
        }[];
      }>('POST', '/decks/usage', {
        oracleIds: [card('Dandân'), card('Black Lotus'), card('Dandân')],
      });
      expect(usage.cards.map((entry) => entry.oracleId)).toEqual([
        card('Dandân'),
        card('Black Lotus'),
      ]);
      const dandan = usage.cards[0]?.decks ?? [];
      expect(dandan).toContainEqual({ id: deckId, name: 'Owned', main: 1, side: 0 });
      expect(dandan.map((deck) => deck.name)).toEqual(
        [...dandan.map((deck) => deck.name)].sort((a, b) =>
          a.toLowerCase().localeCompare(b.toLowerCase()),
        ),
      );
      expect(usage.cards[1]?.decks).toEqual([]);
      await api.fails('POST', '/decks/usage', { oracleIds: [] }, 400);
    });
  });

  describe('the format check', () => {
    let deckId: string;

    beforeAll(async () => {
      deckId = (await api.create('Legacy pile')).id;
      await api.paste(deckId, legacyList, 'replace');
    });

    it('passes a sixty-card Legacy deck with a fifteen-card sideboard', async () => {
      const deck = await api.deck(deckId);
      expect(deck).toMatchObject({ mainCount: 60, sideCount: 15 });
      expect(deck.legality).toEqual({
        format: 'legacy',
        checked: 'deck',
        legal: true,
        problems: [],
      });
      expect(new Set([...deck.main, ...deck.side].map((entry) => entry.legality))).toEqual(
        new Set(['legal']),
      );
    });

    it('names a banned card, a fifth copy and a short main deck', async () => {
      let deck = await api.add(deckId, { oracleId: card('Oko, Thief of Crowns') });
      expect(find(deck, 'main', 'Oko, Thief of Crowns').legality).toBe('banned');
      expect(deck.legality.problems).toEqual([
        {
          code: 'banned',
          message: 'Oko, Thief of Crowns is banned in Legacy',
          oracleId: card('Oko, Thief of Crowns'),
        },
      ]);

      deck = await api.add(deckId, { oracleId: card('Force of Will'), zone: 'side' });
      expect(deck.legality.problems.map((problem) => problem.message)).toEqual([
        'sideboard has 16 cards (15 maximum)',
        '5 copies of Force of Will (4 maximum)',
        'Oko, Thief of Crowns is banned in Legacy',
      ]);

      await api.remove(deckId, card('Force of Will'));
      deck = await api.remove(deckId, card('Oko, Thief of Crowns'));
      expect(deck.legality).toMatchObject({
        legal: false,
        problems: [{ code: 'main_too_small', message: 'main deck has 56 cards (60 minimum)' }],
      });
      await api.paste(deckId, legacyList, 'replace');
    });

    it('checks against the deck’s own format: Vintage restricts what Legacy allows', async () => {
      const { deck } = await api.call<{ deck: Deck }>('PATCH', `/decks/${deckId}`, {
        format: 'vintage',
      });
      expect(find(deck, 'main', "Urza's Saga").legality).toBe('restricted');
      expect(deck.legality).toEqual({
        format: 'vintage',
        checked: 'deck',
        legal: false,
        problems: [
          {
            code: 'restricted',
            message: "4 copies of Urza's Saga, which is restricted in Vintage (1 maximum)",
            oracleId: card("Urza's Saga"),
          },
        ],
      });
      // One copy of a restricted card is fine.
      const lotus = await api.add(deckId, { oracleId: card('Black Lotus') });
      expect(lotus.legality.problems.map((problem) => problem.code)).toEqual(['restricted']);
      await api.remove(deckId, card('Black Lotus'));
    });

    it('checks only the cards, one by one, for a format with other deck rules', async () => {
      const { deck } = await api.call<{ deck: Deck }>('PATCH', `/decks/${deckId}`, {
        format: 'commander',
      });
      expect(deck.legality).toEqual({
        format: 'commander',
        checked: 'cards',
        legal: true,
        problems: [],
      });
      const lotus = await api.add(deckId, { oracleId: card('Black Lotus') });
      expect(lotus.legality).toMatchObject({
        checked: 'cards',
        legal: false,
        problems: [{ code: 'banned', message: 'Black Lotus is banned in Commander' }],
      });
      await api.remove(deckId, card('Black Lotus'));
      await api.call('PATCH', `/decks/${deckId}`, { format: 'legacy' });
    });

    it('says so when the card data has no word on the format', async () => {
      // As when Scryfall stops listing a format a deck was built for.
      await t.database.asOwner((owner) =>
        owner.query("UPDATE oracle_card SET legalities = legalities - 'premodern'"),
      );
      const { deck } = await api.call<{ deck: Deck }>('PATCH', `/decks/${deckId}`, {
        format: 'premodern',
      });
      expect(deck.legality).toEqual({
        format: 'premodern',
        checked: 'none',
        legal: null,
        problems: [],
      });
      expect(find(deck, 'main', 'Force of Will').legality).toBeNull();
      const { formats } = await api.call<{ formats: { format: string; inCatalog: boolean }[] }>(
        'GET',
        '/decks/formats',
      );
      expect(formats.find((entry) => entry.format === 'premodern')?.inCatalog).toBe(false);
      await api.call('PATCH', `/decks/${deckId}`, { format: 'legacy' });
    });
  });

  describe('lists as text', () => {
    it('reads a pasted Legacy deck, sideboard and printings and all', async () => {
      const deck = await api.create('Pasted');
      const pasted = await api.paste(deck.id, legacyList);
      expect(pasted).toMatchObject({
        imported: { cards: 75, lines: 19 },
        unrecognised: [],
        ignored: 0,
        autoSaved: null,
      });
      expect(pasted.deck).toMatchObject({ mainCount: 60, sideCount: 15 });
      expect(listOf(pasted.deck)).toEqual([
        'main 4 Akki Lavarunner // Tok-Tok, Volcano Born',
        'main 4 Bonecrusher Giant // Stomp',
        'main 4 Bruna, the Fading Light',
        'main 4 Dandân',
        'main 4 Delver of Secrets // Insectile Aberration (isd) 51',
        'main 4 Fire // Ice (apc) 128',
        'main 4 Force of Negation (mh1) 52',
        'main 4 Force of Will (all) 28',
        'main 4 Gisela, the Broken Blade',
        "main 4 Jinnie Fay, Jetmir's Second",
        'main 4 Jötun Grunt',
        "main 4 Lim-Dûl's Vault",
        'main 4 Séance',
        "main 4 Urza's Saga (mh2) 259",
        'main 4 Valki, God of Lies // Tibalt, Cosmic Impostor',
        'side 3 Liliana, Dreadhorde General',
        'side 4 Force of Vigor',
        'side 4 Null Rod (wth) 154',
        'side 4 Stony Silence',
      ]);
    });

    it('adds to the list, or replaces it', async () => {
      const deck = await api.create('Add or replace');
      await api.paste(deck.id, '2 Force of Will\n\n1 Null Rod');
      const added = await api.paste(deck.id, '2 Force of Will\n1 Dandân\nSB: 1 Null Rod');
      expect(listOf(added.deck)).toEqual([
        'main 1 Dandân',
        'main 4 Force of Will',
        'side 2 Null Rod',
      ]);
      const replaced = await api.paste(deck.id, '3 Stony Silence', 'replace');
      expect(listOf(replaced.deck)).toEqual(['main 3 Stony Silence']);
    });

    it('reads the names tools write: one face of two, any case, no accents', async () => {
      const deck = await api.create('Names');
      const pasted = await api.paste(
        deck.id,
        '4 delver of secrets\n2 Fire / Ice\n1 LIM-DUL’S VAULT\n1 Valki, God of Lies\n1 Jotun Grunt',
      );
      expect(pasted.unrecognised).toEqual([]);
      expect(names(pasted.deck.main).sort()).toEqual([
        'Delver of Secrets // Insectile Aberration',
        'Fire // Ice',
        'Jötun Grunt',
        "Lim-Dûl's Vault",
        'Valki, God of Lies // Tibalt, Cosmic Impostor',
      ]);
    });

    it('applies the lines it can read and reports the ones it cannot', async () => {
      const deck = await api.create('Partly read');
      const pasted = await api.paste(
        deck.id,
        '4 Force of Will\n4 Force of Wil\n2 Brainstorm\n1 Marit Lage\n0 Null Rod\nMaybeboard\n1 Black Lotus',
      );
      expect(listOf(pasted.deck)).toEqual(['main 4 Force of Will']);
      expect(pasted.imported).toEqual({ cards: 4, lines: 1 });
      expect(pasted.ignored).toBe(1);
      expect(pasted.unrecognised).toEqual([
        { line: 2, text: '4 Force of Wil', message: 'No card named “Force of Wil”' },
        { line: 3, text: '2 Brainstorm', message: 'No card named “Brainstorm”' },
        {
          line: 4,
          text: '1 Marit Lage',
          message: '“Marit Lage” is a token, emblem or art card, not a card for a deck',
        },
        { line: 5, text: '0 Null Rod', message: expect.stringMatching(/^Quantity “0”/) as string },
      ]);
    });

    it('changes nothing when no line names a card', async () => {
      const deck = await api.create('Nothing read');
      await api.paste(deck.id, '4 Force of Will');
      const before = await api.deck(deck.id);
      const none = await api.fails(
        'POST',
        `/decks/${deck.id}/import`,
        { text: '4 Brainstorm\n4 Ponder', mode: 'replace' },
        400,
      );
      expect(none).toMatchObject({
        code: 'no_cards',
        details: {
          unrecognised: [
            { line: 1, text: '4 Brainstorm' },
            { line: 2, text: '4 Ponder' },
          ],
        },
      });
      expect(
        (await api.fails('POST', `/decks/${deck.id}/import`, { text: ' \n ' }, 400)).code,
      ).toBe('no_cards');
      await api.fails('POST', `/decks/${deck.id}/import`, { text: 'x'.repeat(50_001) }, 400);
      expect(await api.deck(deck.id)).toEqual(before);
    });

    it('never guesses a printing: a line that names none, or one that is not there, is any printing', async () => {
      const deck = await api.create('Printing lines');
      const pasted = await api.paste(
        deck.id,
        [
          '1 Force of Will (EMA) 49',
          '1 Null Rod (WTH)',
          '1 Stony Silence (MM3) 999',
          "1 Urza's Saga (MH2)",
          '1 Dandân (XYZ) 1',
          '1 Fire // Ice',
        ].join('\n'),
      );
      expect(pasted.unrecognised).toEqual([]);
      expect(listOf(pasted.deck)).toEqual([
        'main 1 Dandân',
        'main 1 Fire // Ice',
        'main 1 Force of Will (ema) 49',
        // The one printing of Null Rod in Weatherlight.
        'main 1 Null Rod (wth) 154',
        // No such collector number in Modern Masters 2017.
        'main 1 Stony Silence',
        // Two printings in Modern Horizons 2.
        "main 1 Urza's Saga",
      ]);
    });

    it('keeps one printing per card: the last one a pasted list names', async () => {
      const deck = await api.create('One printing');
      await api.paste(deck.id, '2 Force of Will (ALL) 28');
      let pasted = await api.paste(deck.id, '1 Force of Will\n\n1 Force of Will');
      expect(listOf(pasted.deck)).toEqual([
        'main 3 Force of Will (all) 28',
        'side 1 Force of Will (all) 28',
      ]);
      pasted = await api.paste(deck.id, '1 Force of Will (EMA) 49');
      expect(listOf(pasted.deck)).toEqual([
        'main 4 Force of Will (ema) 49',
        'side 1 Force of Will (ema) 49',
      ]);
    });

    it('writes a list out as the text it read', async () => {
      const deck = await api.create('Exported');
      await api.paste(deck.id, legacyList);
      const exported = await api.call<{ name: string; revision: number | null; text: string }>(
        'GET',
        `/decks/${deck.id}/export`,
      );
      expect(exported).toMatchObject({ name: 'Exported', revision: null });
      expect(exported.text).toBe(
        [
          '4 Akki Lavarunner // Tok-Tok, Volcano Born',
          '4 Bonecrusher Giant // Stomp',
          '4 Bruna, the Fading Light',
          '4 Dandân',
          '4 Delver of Secrets // Insectile Aberration (ISD) 51',
          '4 Fire // Ice (APC) 128',
          '4 Force of Negation (MH1) 52',
          '4 Force of Will (ALL) 28',
          '4 Gisela, the Broken Blade',
          "4 Jinnie Fay, Jetmir's Second",
          '4 Jötun Grunt',
          "4 Lim-Dûl's Vault",
          '4 Séance',
          "4 Urza's Saga (MH2) 259",
          '4 Valki, God of Lies // Tibalt, Cosmic Impostor',
          '',
          'Sideboard',
          '4 Force of Vigor',
          '3 Liliana, Dreadhorde General',
          '4 Null Rod (WTH) 154',
          '4 Stony Silence',
        ].join('\n'),
      );
      expect(await api.exportText((await api.create('Blank')).id)).toBe('');
    });

    it('reads its own export back as the same list', async () => {
      const source = await api.create('Round trip, out');
      await api.paste(
        source.id,
        `${legacyList}\n1 Liliana, Dreadhorde General (WAR) 97★\n1 Force of Vigor (PLST) MH1-164`,
      );
      const text = await api.exportText(source.id);
      const copy = await api.create('Round trip, back');
      const pasted = await api.paste(copy.id, text);
      expect(pasted.unrecognised).toEqual([]);
      expect(listOf(pasted.deck)).toEqual(listOf(await api.deck(source.id)));
      expect(await api.exportText(copy.id)).toBe(text);
    });
  });

  describe('finding cards to add', () => {
    it('searches by part of a name, with ownership, legality and what the deck holds', async () => {
      const deck = await api.create('Searching');
      await api.paste(deck.id, '3 Force of Will\n\n1 Force of Will');
      const found = await api.call<{
        cards: {
          name: string;
          legality: string | null;
          owned: number;
          main: number;
          side: number;
        }[];
        hasMore: boolean;
        fuzzy: boolean;
      }>('GET', `/decks/${deck.id}/search?q=force+of`);
      expect(found.fuzzy).toBe(false);
      expect(
        found.cards.map(({ name, legality, owned, main, side }) => ({
          name,
          legality,
          owned,
          main,
          side,
        })),
      ).toEqual([
        { name: 'Force of Will', legality: 'legal', owned: 3, main: 3, side: 1 },
        { name: 'Force of Vigor', legality: 'legal', owned: 0, main: 0, side: 0 },
        { name: 'Force of Negation', legality: 'legal', owned: 0, main: 0, side: 0 },
      ]);

      const oko = await api.call<{ cards: { name: string; legality: string }[] }>(
        'GET',
        `/decks/${deck.id}/search?q=oko`,
      );
      expect(oko.cards).toMatchObject([{ name: 'Oko, Thief of Crowns', legality: 'banned' }]);
    });

    it('leaves out tokens, pages its results and offers the nearest names', async () => {
      const deck = await api.create('Searching more');
      const token = await api.call<{ cards: unknown[] }>(
        'GET',
        `/decks/${deck.id}/search?q=marit+lage`,
      );
      expect(token.cards).toEqual([]);
      const one = await api.call<{ cards: unknown[]; hasMore: boolean }>(
        'GET',
        `/decks/${deck.id}/search?q=force+of&limit=1`,
      );
      expect(one.cards).toHaveLength(1);
      expect(one.hasMore).toBe(true);
      const near = await api.call<{ cards: { name: string }[]; fuzzy: boolean }>(
        'GET',
        `/decks/${deck.id}/search?q=force+of+wil+l`,
      );
      expect(near.cards[0]?.name).toBe('Force of Will');
      await api.fails('GET', `/decks/${deck.id}/search`, undefined, 400);
    });
  });

  it('needs a signed-in account for every route', async () => {
    const anonymous = t.client();
    for (const [method, path] of [
      ['GET', '/decks'],
      ['POST', '/decks'],
      ['GET', '/decks/formats'],
      ['POST', '/decks/usage'],
      ['GET', '/decks/00000000-0000-4000-8000-000000000000'],
      ['GET', '/decks/00000000-0000-4000-8000-000000000000/revisions'],
      ['GET', '/decks/00000000-0000-4000-8000-000000000000/compare?from=1'],
    ] as const) {
      expect((await anonymous.request(method, path)).statusCode, `${method} ${path}`).toBe(401);
    }
  });
});
