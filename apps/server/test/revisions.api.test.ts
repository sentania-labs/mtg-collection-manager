import { sql } from 'kysely';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { ActorScope } from '../src/db/runtime.js';
import { startTestApp, type TestApp } from './support/app.js';
import { loadSample, sampleCards } from './support/catalog.js';
import {
  cardFinder,
  DeckApi,
  deckFixture,
  listOf,
  type Comparison,
  type CompareRow,
  type Deck,
  type RevisionDetail,
} from './support/decks.js';
import { printingFinder } from './support/inventory.js';

/**
 * Deck history over HTTP, against the real card data in the catalog sample.
 *
 * What has to hold: a revision is the whole list at one moment and never
 * changes afterwards; any two revisions can be compared, printing-only
 * changes included; restoring one adds a revision and changes none; and
 * "what did this deck look like six weeks ago" has an answer.
 */
describe('deck revisions', () => {
  let t: TestApp;
  let api: DeckApi;
  let aliceId: string;
  let card: (name: string) => string;
  let printing: (name: string, set: string, number: string) => string;
  let legacyList: string;

  /** A revision as it must stay: everything about it that is not about the deck around it. */
  const frozen = (detail: RevisionDetail) => ({
    revision: {
      id: detail.revision.id,
      number: detail.revision.number,
      kind: detail.revision.kind,
      createdAt: detail.revision.createdAt,
      mainCount: detail.revision.mainCount,
      sideCount: detail.revision.sideCount,
      parent: detail.revision.parent,
      restoredFrom: detail.revision.restoredFrom,
    },
    changes: detail.changes,
    list: listOf(detail),
    main: detail.main.map((entry) => [entry.oracleId, entry.quantity, entry.printing?.printingId]),
    side: detail.side.map((entry) => [entry.oracleId, entry.quantity, entry.printing?.printingId]),
  });

  const everyRevision = async (deckId: string) => {
    const { revisions } = await api.history(deckId, '?limit=200');
    const details = [];
    for (const revision of [...revisions].reverse()) {
      details.push(frozen(await api.revision(deckId, revision.number)));
    }
    return details;
  };

  const rowOf = (rows: CompareRow[], name: string) => {
    const row = rows.find((candidate) => candidate.name === name);
    if (!row) throw new Error(`no row for ${name}`);
    return row;
  };

  /** The second list of a comparison, rebuilt from its rows alone. */
  const rebuiltTo = (comparison: Comparison) => {
    const line = (zone: string) => (row: CompareRow) =>
      `${zone} ${row.to} ${row.name}${
        row.toPrinting ? ` (${row.toPrinting.set.code}) ${row.toPrinting.collectorNumber}` : ''
      }`;
    return [
      ...comparison.main.filter((row) => row.to > 0).map(line('main')),
      ...comparison.side.filter((row) => row.to > 0).map(line('side')),
    ].sort();
  };

  beforeAll(async () => {
    t = await startTestApp();
    await loadSample(t.database);
    const sample = await sampleCards();
    card = cardFinder(sample);
    printing = printingFinder(sample);
    const alice = await t.createUser('alice');
    aliceId = alice.id;
    api = new DeckApi(alice.client);
    legacyList = await deckFixture('legacy-deck.txt');
  });

  afterAll(async () => {
    await t.close();
  });

  describe('saving', () => {
    let deckId: string;

    beforeAll(async () => {
      deckId = (await api.create('Bant Beanstalk')).id;
    });

    it('has nothing to save for an empty deck that was never saved', async () => {
      const refused = await api.fails('POST', `/decks/${deckId}/revisions`, {}, 409);
      expect(refused.code).toBe('no_changes');
      expect((await api.history(deckId)).revisions).toEqual([]);
    });

    it('keeps edits without making revisions of them', async () => {
      await api.paste(deckId, legacyList);
      for (let edits = 0; edits < 12; edits += 1) {
        await api.add(deckId, { oracleId: card('Black Lotus') });
        await api.remove(deckId, card('Black Lotus'));
      }
      const deck = await api.deck(deckId);
      expect(deck).toMatchObject({
        revisionCount: 0,
        head: null,
        dirty: true,
        changes: null,
        mainCount: 60,
        sideCount: 15,
      });
      expect((await api.history(deckId)).revisions).toEqual([]);
    });

    it('saves the list as revision 1, with a name', async () => {
      const saved = await api.call<{ deck: Deck; revision: unknown }>(
        'POST',
        `/decks/${deckId}/revisions`,
        { name: '  Opening list ', note: 'As registered' },
        201,
      );
      expect(saved.revision).toMatchObject({
        number: 1,
        name: 'Opening list',
        note: 'As registered',
        kind: 'saved',
        mainCount: 60,
        sideCount: 15,
        parent: null,
        restoredFrom: null,
      });
      expect(saved.deck).toMatchObject({
        revisionCount: 1,
        dirty: false,
        head: { number: 1, name: 'Opening list' },
        changes: { identical: true, changes: [] },
      });
      expect(saved.deck.main.every((entry) => entry.change === null)).toBe(true);
    });

    it('does not save the same list twice', async () => {
      const refused = await api.fails('POST', `/decks/${deckId}/revisions`, { name: 'Again' }, 409);
      expect(refused).toMatchObject({
        code: 'no_changes',
        message: 'Nothing has changed since r1, so there is nothing to save.',
        details: { head: 1 },
      });
      // An edit and its undoing leave the same list: still nothing to save.
      await api.add(deckId, { oracleId: card('Black Lotus') });
      await api.remove(deckId, card('Black Lotus'));
      expect((await api.deck(deckId)).dirty).toBe(false);
      await api.fails('POST', `/decks/${deckId}/revisions`, {}, 409);
      expect((await api.deck(deckId)).revisionCount).toBe(1);
    });

    it('says what has changed since the latest revision, card by card', async () => {
      await api.set(deckId, card('Dandân'), { main: 2 });
      await api.add(deckId, { oracleId: card('Oko, Thief of Crowns'), quantity: 2 });
      await api.set(deckId, card('Force of Will'), {
        printingId: printing('Force of Will', 'ema', '49'),
      });
      await api.remove(deckId, card('Null Rod'));
      const deck = await api.deck(deckId);
      expect(deck.dirty).toBe(true);
      expect(deck.changes).toEqual({
        identical: false,
        main: { from: 60, to: 60, added: 2, removed: 2, printingChanges: 1 },
        side: { from: 15, to: 11, added: 0, removed: 4, printingChanges: 0 },
        changes: [
          {
            zone: 'main',
            oracleId: card('Dandân'),
            name: 'Dandân',
            kind: 'changed',
            from: 4,
            to: 2,
            delta: -2,
          },
          {
            zone: 'main',
            oracleId: card('Oko, Thief of Crowns'),
            name: 'Oko, Thief of Crowns',
            kind: 'added',
            from: 0,
            to: 2,
            delta: 2,
          },
          {
            zone: 'main',
            oracleId: card('Force of Will'),
            name: 'Force of Will',
            kind: 'printing',
            from: 4,
            to: 4,
            delta: 0,
          },
          {
            zone: 'side',
            oracleId: card('Null Rod'),
            name: 'Null Rod',
            kind: 'removed',
            from: 4,
            to: 0,
            delta: -4,
          },
        ],
      });
      const change = (name: string) => deck.main.find((entry) => entry.name === name)?.change;
      expect(change('Dandân')).toEqual({ kind: 'changed', delta: -2 });
      expect(change('Oko, Thief of Crowns')).toEqual({ kind: 'added', delta: 2 });
      expect(change('Force of Will')).toEqual({ kind: 'printing', delta: 0 });
      expect(change('Séance')).toBeNull();
    });

    it('saves revision 2 on top of revision 1, without a name', async () => {
      const second = await api.save(deckId, { name: '   ' });
      expect(second).toMatchObject({
        number: 2,
        name: null,
        note: null,
        kind: 'saved',
        parent: 1,
        mainCount: 60,
        sideCount: 11,
      });
      expect(await api.deck(deckId)).toMatchObject({ revisionCount: 2, dirty: false });
    });

    it('saves an emptied list, which is a change like any other', async () => {
      const deck = await api.create('Emptied');
      await api.paste(deck.id, '1 Black Lotus');
      await api.save(deck.id);
      await api.remove(deck.id, card('Black Lotus'));
      expect(await api.save(deck.id)).toMatchObject({ number: 2, mainCount: 0, sideCount: 0 });
      const empty = await api.revision(deck.id, 2);
      expect(empty.main).toEqual([]);
      expect(empty.changes?.changes).toMatchObject([{ name: 'Black Lotus', kind: 'removed' }]);
    });

    it('refuses a name or a note that is too long, or that the database could not hold', async () => {
      await api.add(deckId, { oracleId: card('Black Lotus') });
      await api.fails('POST', `/decks/${deckId}/revisions`, { name: 'x'.repeat(101) }, 400);
      await api.fails('POST', `/decks/${deckId}/revisions`, { note: 'x'.repeat(2001) }, 400);
      await api.fails('POST', `/decks/${deckId}/revisions`, { name: 'a\u0000b' }, 400);
      await api.fails('POST', `/decks/${deckId}/revisions`, { note: 'a\u0000b' }, 400);
      await api.fails('PATCH', `/decks/${deckId}/revisions/1`, { name: 'a\u0000b' }, 400);
      expect((await api.deck(deckId)).revisionCount).toBe(2);
      await api.remove(deckId, card('Black Lotus'));
    });
  });

  describe('a history', () => {
    let deckId: string;
    const force = () => card('Force of Will');

    // Four revisions, each a different kind of change from the one before.
    beforeAll(async () => {
      deckId = (await api.create('Bant Beanstalk')).id;
      await api.paste(deckId, legacyList);
      await api.save(deckId, { name: 'Opening list' });

      // r2: quantities, an addition, a removal, in the main deck.
      await api.set(deckId, card('Dandân'), { main: 2 });
      await api.add(deckId, { oracleId: card('Oko, Thief of Crowns'), quantity: 2 });
      await api.remove(deckId, card('Séance'));
      await api.save(deckId);

      // r3: nothing but a printing.
      await api.set(deckId, force(), { printingId: printing('Force of Will', 'ema', '49') });
      await api.save(deckId, { name: 'Eternal Masters Forces' });

      // r4: the sideboard: a swap, and a card moved up to the main deck.
      await api.remove(deckId, card('Null Rod'));
      await api.set(deckId, card('Black Lotus'), { side: 1 });
      await api.set(deckId, card('Liliana, Dreadhorde General'), { main: 1, side: 2 });
      await api.save(deckId, { name: 'Pre-Challenge' });
    });

    it('lists the revisions newest first, each with what it changed', async () => {
      const history = await api.history(deckId);
      expect(history.deck).toMatchObject({ id: deckId, revisionCount: 4, dirty: false });
      expect(history.hasMore).toBe(false);
      expect(
        history.revisions.map(({ number, name, kind, parent, mainCount, sideCount, isHead }) => ({
          number,
          name,
          kind,
          parent,
          mainCount,
          sideCount,
          isHead,
        })),
      ).toEqual([
        {
          number: 4,
          name: 'Pre-Challenge',
          kind: 'saved',
          parent: 3,
          mainCount: 57,
          sideCount: 11,
          isHead: true,
        },
        {
          number: 3,
          name: 'Eternal Masters Forces',
          kind: 'saved',
          parent: 2,
          mainCount: 56,
          sideCount: 15,
          isHead: false,
        },
        {
          number: 2,
          name: null,
          kind: 'saved',
          parent: 1,
          mainCount: 56,
          sideCount: 15,
          isHead: false,
        },
        {
          number: 1,
          name: 'Opening list',
          kind: 'saved',
          parent: null,
          mainCount: 60,
          sideCount: 15,
          isHead: false,
        },
      ]);
      const words = (index: number) =>
        history.revisions[index]?.changes?.changes.map(
          (change) => `${change.zone} ${change.kind} ${change.delta} ${change.name}`,
        );
      expect(history.revisions[3]?.changes).toBeNull();
      expect(words(2)).toEqual([
        'main changed -2 Dandân',
        'main added 2 Oko, Thief of Crowns',
        'main removed -4 Séance',
      ]);
      expect(words(1)).toEqual(['main printing 0 Force of Will']);
      expect(words(0)).toEqual([
        'main added 1 Liliana, Dreadhorde General',
        'side changed -1 Liliana, Dreadhorde General',
        'side added 1 Black Lotus',
        'side removed -4 Null Rod',
      ]);
      expect(history.revisions.map((revision) => revision.matchesCurrent)).toEqual([
        true,
        false,
        false,
        false,
      ]);
      expect(history.current).toMatchObject({
        dirty: false,
        mainCount: 57,
        sideCount: 11,
        changes: { identical: true, changes: [] },
      });
    });

    it('pages a long history', async () => {
      const first = await api.history(deckId, '?limit=3');
      expect(first.revisions.map((revision) => revision.number)).toEqual([4, 3, 2]);
      expect(first.hasMore).toBe(true);
      const rest = await api.history(deckId, '?limit=3&offset=3');
      expect(rest.revisions.map((revision) => revision.number)).toEqual([1]);
      expect(rest.hasMore).toBe(false);
      // The first revision of a page still says what it changed from the one before.
      expect(first.revisions[2]?.changes?.changes.length).toBe(3);
    });

    it('shows one revision with its whole list, and the way to its neighbours', async () => {
      const second = await api.revision(deckId, 2);
      expect(second).toMatchObject({
        deck: { id: deckId, name: 'Bant Beanstalk' },
        revision: { number: 2, isHead: false, matchesCurrent: false },
        older: 1,
        newer: 3,
      });
      expect(second.main.find((entry) => entry.name === 'Force of Will')).toMatchObject({
        quantity: 4,
        typeGroup: 'Instant',
        printing: { set: { code: 'all' }, collectorNumber: '28' },
        legality: 'legal',
      });
      expect(second.main.find((entry) => entry.name === 'Dandân')?.quantity).toBe(2);
      expect(second.main.map((entry) => entry.name)).not.toContain('Séance');
      expect(second.legality.problems.map((problem) => problem.message)).toEqual([
        'main deck has 56 cards (60 minimum)',
        'Oko, Thief of Crowns is banned in Legacy',
      ]);
      expect((await api.revision(deckId, 1)).older).toBeNull();
      expect((await api.revision(deckId, 1)).changes).toBeNull();
      expect((await api.revision(deckId, 4)).newer).toBeNull();
      expect((await api.fails('GET', `/decks/${deckId}/revisions/5`, undefined, 404)).message).toBe(
        'Revision not found.',
      );
      await api.fails('GET', `/decks/${deckId}/revisions/0`, undefined, 400);
      await api.fails('GET', `/decks/${deckId}/revisions/latest`, undefined, 400);
    });

    it('writes a revision’s list out as text, whatever the deck holds now', async () => {
      const text = await api.exportText(deckId, 1);
      expect(text.split('\n')).toContain('4 Force of Will (ALL) 28');
      expect(text.split('\n')).toContain('4 Null Rod (WTH) 154');
      expect(text.split('\n')).toContain('4 Séance');
      const now = await api.exportText(deckId);
      expect(now.split('\n')).toContain('4 Force of Will (EMA) 49');
      expect(now.split('\n')).not.toContain('4 Séance');
      await api.fails('GET', `/decks/${deckId}/export?revision=9`, undefined, 404);
    });

    describe('comparing', () => {
      it('compares a revision with the next: quantities, an addition and a removal', async () => {
        const comparison = await api.compare(deckId, 1, 2);
        expect(comparison).toMatchObject({
          from: {
            ref: 1,
            revision: { number: 1, name: 'Opening list' },
            mainCount: 60,
            sideCount: 15,
          },
          to: { ref: 2, revision: { number: 2 }, mainCount: 56, sideCount: 15 },
          direction: 'forward',
          identical: false,
          summary: {
            main: { from: 60, to: 56, added: 2, removed: 6, printingChanges: 0 },
            side: { from: 15, to: 15, added: 0, removed: 0, printingChanges: 0 },
          },
        });
        expect(rowOf(comparison.main, 'Dandân')).toMatchObject({
          kind: 'changed',
          from: 4,
          to: 2,
          delta: -2,
        });
        expect(rowOf(comparison.main, 'Oko, Thief of Crowns')).toMatchObject({
          kind: 'added',
          from: 0,
          to: 2,
          delta: 2,
          typeGroup: 'Planeswalker',
        });
        expect(rowOf(comparison.main, 'Séance')).toMatchObject({
          kind: 'removed',
          from: 4,
          to: 0,
          delta: -4,
        });
        // Unchanged cards are there too, for the side-by-side reading.
        expect(rowOf(comparison.main, 'Force of Will')).toMatchObject({
          kind: 'same',
          from: 4,
          to: 4,
          delta: 0,
        });
        expect(comparison.main).toHaveLength(16);
        expect(comparison.side.every((row) => row.kind === 'same')).toBe(true);
        // By type, then by name.
        expect(comparison.main.slice(0, 3).map((row) => row.name)).toEqual([
          'Akki Lavarunner // Tok-Tok, Volcano Born',
          'Bonecrusher Giant // Stomp',
          'Bruna, the Fading Light',
        ]);
      });

      it('sees a change of printing that changes no count', async () => {
        const comparison = await api.compare(deckId, 2, 3);
        expect(comparison.identical).toBe(false);
        expect(comparison.summary).toEqual({
          main: { from: 56, to: 56, added: 0, removed: 0, printingChanges: 1 },
          side: { from: 15, to: 15, added: 0, removed: 0, printingChanges: 0 },
        });
        const changed = [...comparison.main, ...comparison.side].filter(
          (row) => row.kind !== 'same',
        );
        expect(changed).toHaveLength(1);
        expect(changed[0]).toMatchObject({
          oracleId: force(),
          name: 'Force of Will',
          kind: 'printing',
          from: 4,
          to: 4,
          delta: 0,
          printingChanged: true,
          fromPrinting: {
            printingId: printing('Force of Will', 'all', '28'),
            set: { code: 'all', name: 'Alliances' },
            collectorNumber: '28',
          },
          toPrinting: {
            printingId: printing('Force of Will', 'ema', '49'),
            set: { code: 'ema', name: 'Eternal Masters' },
            collectorNumber: '49',
          },
          displayPrinting: { printingId: printing('Force of Will', 'ema', '49') },
        });
      });

      it('sees a printing chosen where there was none, and one taken away', async () => {
        const deck = await api.create('Any printing');
        await api.paste(deck.id, '4 Force of Will\n2 Null Rod (WTH) 154');
        await api.save(deck.id);
        await api.set(deck.id, force(), { printingId: printing('Force of Will', '2xm', '51') });
        await api.set(deck.id, card('Null Rod'), { printingId: null });
        await api.save(deck.id);
        const comparison = await api.compare(deck.id, 1, 2);
        expect(comparison.summary.main).toEqual({
          from: 6,
          to: 6,
          added: 0,
          removed: 0,
          printingChanges: 2,
        });
        expect(rowOf(comparison.main, 'Force of Will')).toMatchObject({
          kind: 'printing',
          fromPrinting: null,
          toPrinting: { set: { code: '2xm' }, collectorNumber: '51' },
        });
        expect(rowOf(comparison.main, 'Null Rod')).toMatchObject({
          kind: 'printing',
          fromPrinting: { set: { code: 'wth' } },
          toPrinting: null,
        });
      });

      it('compares the sideboard, and a card moved between it and the main deck', async () => {
        const comparison = await api.compare(deckId, 3, 4);
        expect(comparison.summary).toEqual({
          main: { from: 56, to: 57, added: 1, removed: 0, printingChanges: 0 },
          side: { from: 15, to: 11, added: 1, removed: 5, printingChanges: 0 },
        });
        expect(rowOf(comparison.main, 'Liliana, Dreadhorde General')).toMatchObject({
          kind: 'added',
          delta: 1,
        });
        expect(rowOf(comparison.side, 'Liliana, Dreadhorde General')).toMatchObject({
          kind: 'changed',
          from: 3,
          to: 2,
          delta: -1,
        });
        expect(rowOf(comparison.side, 'Null Rod')).toMatchObject({ kind: 'removed', delta: -4 });
        expect(rowOf(comparison.side, 'Black Lotus')).toMatchObject({ kind: 'added', delta: 1 });
        expect(rowOf(comparison.side, 'Stony Silence')).toMatchObject({ kind: 'same' });
      });

      it('compares two revisions that are not next to each other', async () => {
        const comparison = await api.compare(deckId, 1, 4);
        expect(comparison.direction).toBe('forward');
        expect(comparison.summary).toEqual({
          main: { from: 60, to: 57, added: 3, removed: 6, printingChanges: 1 },
          side: { from: 15, to: 11, added: 1, removed: 5, printingChanges: 0 },
        });
        expect(
          [...comparison.main, ...comparison.side]
            .filter((row) => row.kind !== 'same')
            .map((row) => `${row.kind} ${row.delta} ${row.name}`),
        ).toEqual([
          'changed -2 Dandân',
          'added 1 Liliana, Dreadhorde General',
          'added 2 Oko, Thief of Crowns',
          'printing 0 Force of Will',
          'removed -4 Séance',
          'changed -1 Liliana, Dreadhorde General',
          'added 1 Black Lotus',
          'removed -4 Null Rod',
        ]);
      });

      it('compares any two revisions correctly: the rows of each comparison rebuild the second list', async () => {
        const lists = new Map<number, string[]>();
        for (const number of [1, 2, 3, 4])
          lists.set(number, listOf(await api.revision(deckId, number)));
        for (const from of [1, 2, 3, 4]) {
          for (const to of [1, 2, 3, 4]) {
            const comparison = await api.compare(deckId, from, to);
            const pair = `r${from} → r${to}`;
            expect(rebuiltTo(comparison), pair).toEqual(lists.get(to));
            expect(comparison.identical, pair).toBe(from === to);
            expect(comparison.direction, pair).toBe(
              from === to ? 'same' : from < to ? 'forward' : 'reversed',
            );
            for (const zone of ['main', 'side'] as const) {
              const summary = comparison.summary[zone];
              const rows = comparison[zone];
              expect(summary.from, pair).toBe(rows.reduce((sum, row) => sum + row.from, 0));
              expect(summary.to, pair).toBe(rows.reduce((sum, row) => sum + row.to, 0));
              expect(summary.to - summary.from, pair).toBe(summary.added - summary.removed);
              expect(
                rows.every((row) => row.delta === row.to - row.from),
                pair,
              ).toBe(true);
            }
          }
        }
      });

      it('reads a reversed comparison as the mirror image of the forward one', async () => {
        const forward = await api.compare(deckId, 1, 4);
        const backward = await api.compare(deckId, 4, 1);
        expect(backward.direction).toBe('reversed');
        expect(backward.summary.main).toEqual({
          from: 57,
          to: 60,
          added: 6,
          removed: 3,
          printingChanges: 1,
        });
        const mirror = { added: 'removed', removed: 'added' } as Record<string, string>;
        expect(
          backward.main.map((row) => [row.name, row.to, row.from, mirror[row.kind] ?? row.kind]),
        ).toEqual(forward.main.map((row) => [row.name, row.from, row.to, row.kind]));
        expect(rowOf(backward.main, 'Force of Will')).toMatchObject({
          fromPrinting: { set: { code: 'ema' } },
          toPrinting: { set: { code: 'all' } },
        });
      });

      it('compares a revision with the list being worked on', async () => {
        // Nothing unsaved: the current list is the latest revision's.
        let comparison = await api.compare(deckId, 4, 'current');
        expect(comparison).toMatchObject({
          to: { ref: 'current', revision: null, mainCount: 57, sideCount: 11 },
          direction: 'same',
          identical: true,
        });
        // `to` is the current list unless it says otherwise.
        const defaulted = await api.call<Comparison>('GET', `/decks/${deckId}/compare?from=1`);
        expect(defaulted.to.ref).toBe('current');
        expect(rebuiltTo(defaulted)).toEqual(listOf(await api.deck(deckId)));

        await api.add(deckId, { oracleId: card('Stony Silence'), zone: 'main' });
        comparison = await api.compare(deckId, 4, 'current');
        expect(comparison).toMatchObject({ direction: 'forward', identical: false });
        expect(rowOf(comparison.main, 'Stony Silence')).toMatchObject({ kind: 'added', delta: 1 });
        expect(rebuiltTo(comparison)).toEqual(listOf(await api.deck(deckId)));

        const reversed = await api.compare(deckId, 'current', 2);
        expect(reversed.direction).toBe('reversed');
        expect(rebuiltTo(reversed)).toEqual(listOf(await api.revision(deckId, 2)));

        expect((await api.compare(deckId, 'current', 'current')).direction).toBe('same');
        await api.remove(deckId, card('Stony Silence'));
        await api.set(deckId, card('Stony Silence'), { side: 4 });
        expect((await api.deck(deckId)).dirty).toBe(false);
      });

      it('answers 404 for a revision the deck does not have, and 400 for nonsense', async () => {
        expect(
          (await api.fails('GET', `/decks/${deckId}/compare?from=1&to=9`, undefined, 404)).message,
        ).toBe('Revision not found.');
        await api.fails('GET', `/decks/${deckId}/compare?from=9`, undefined, 404);
        await api.fails('GET', `/decks/${deckId}/compare`, undefined, 400);
        await api.fails('GET', `/decks/${deckId}/compare?from=first&to=2`, undefined, 400);
        await api.fails('GET', `/decks/${deckId}/compare?from=0&to=2`, undefined, 400);
      });
    });

    describe('naming', () => {
      it('names a revision and gives it a note, and changes nothing else about it', async () => {
        const before = frozen(await api.revision(deckId, 2));
        const named = await api.call<{ revision: { name: string; note: string; number: number } }>(
          'PATCH',
          `/decks/${deckId}/revisions/2`,
          { name: ' Oko test ', note: 'Two Okos for Dandân and Séance' },
        );
        expect(named.revision).toMatchObject({
          number: 2,
          name: 'Oko test',
          note: 'Two Okos for Dandân and Séance',
        });
        expect(frozen(await api.revision(deckId, 2))).toEqual(before);

        // One at a time; null, or nothing but spaces, takes a name away.
        const cleared = await api.call<{ revision: { name: null; note: string } }>(
          'PATCH',
          `/decks/${deckId}/revisions/2`,
          { name: null },
        );
        expect(cleared.revision).toMatchObject({
          name: null,
          note: 'Two Okos for Dandân and Séance',
        });
        await api.call('PATCH', `/decks/${deckId}/revisions/2`, { note: '  ' });
        expect((await api.revision(deckId, 2)).revision).toMatchObject({ name: null, note: null });
        expect(frozen(await api.revision(deckId, 2))).toEqual(before);
      });

      it('refuses a name that is too long, and a revision the deck does not have', async () => {
        await api.fails('PATCH', `/decks/${deckId}/revisions/2`, { name: 'x'.repeat(101) }, 400);
        await api.fails('PATCH', `/decks/${deckId}/revisions/9`, { name: 'Ghost' }, 404);
      });

      it('has no way to change anything else', async () => {
        const before = frozen(await api.revision(deckId, 1));
        // Fields a revision has, sent to the one route that changes a revision.
        const response = await api.client.request('PATCH', `/decks/${deckId}/revisions/1`, {
          number: 9,
          kind: 'auto',
          mainCount: 0,
          createdAt: '2020-01-01T00:00:00Z',
          main: [],
        });
        expect(response.statusCode).toBe(200);
        expect(frozen(await api.revision(deckId, 1))).toEqual(before);
        for (const method of ['PUT', 'DELETE'] as const) {
          expect(
            (await api.client.request(method, `/decks/${deckId}/revisions/1`)).statusCode,
          ).toBe(404);
        }
      });
    });

    describe('immutability', () => {
      it('leaves every revision exactly as it was saved, whatever is done to the deck', async () => {
        const before = await everyRevision(deckId);
        expect(before).toHaveLength(4);

        // Every kind of change the API offers.
        await api.set(deckId, force(), { main: 1, printingId: null });
        await api.add(deckId, { oracleId: card('Black Lotus'), quantity: 3 });
        await api.remove(deckId, card('Dandân'));
        await api.paste(deckId, '4 Stony Silence\n\n4 Null Rod');
        await api.call('PATCH', `/decks/${deckId}`, { name: 'Renamed', format: 'vintage' });
        await api.call('POST', `/decks/${deckId}/discard`);
        await api.call('PUT', `/decks/${deckId}/cards`, {
          cards: [{ oracleId: card('Dandân'), quantity: 60 }],
        });
        await api.call('POST', `/decks/${deckId}/discard`);
        await api.call('DELETE', `/decks/${deckId}`, undefined, 204);
        await api.call('POST', `/decks/${deckId}/undelete`);
        await api.call('PATCH', `/decks/${deckId}`, { name: 'Bant Beanstalk', format: 'legacy' });

        expect(await everyRevision(deckId)).toEqual(before);
        expect(await api.deck(deckId)).toMatchObject({ revisionCount: 4, dirty: false });
      });
    });

    describe('restoring', () => {
      it('brings an old list back as a new revision, and changes no old one', async () => {
        const before = await everyRevision(deckId);
        const first = await api.revision(deckId, 1);

        const restored = await api.restore(deckId, 1);
        expect(restored.autoSaved).toBeNull();
        expect(restored.revision).toMatchObject({
          number: 5,
          kind: 'restore',
          name: 'Restored r1',
          parent: 4,
          restoredFrom: 1,
          mainCount: 60,
          sideCount: 15,
        });
        expect(restored.deck).toMatchObject({
          revisionCount: 5,
          dirty: false,
          head: { number: 5 },
        });
        expect(listOf(restored.deck)).toEqual(listOf(first));

        // The four that were there are untouched, to the last field.
        const after = await everyRevision(deckId);
        expect(after).toHaveLength(5);
        expect(after.slice(0, 4)).toEqual(before);
        // The new one holds the first one's list, and the first one is still there too.
        expect(after[4]?.list).toEqual(before[0]?.list);
        expect((await api.compare(deckId, 1, 5)).identical).toBe(true);
        expect((await api.revision(deckId, 5)).changes?.changes.length).toBeGreaterThan(0);
        expect((await api.revision(deckId, 1)).revision).toMatchObject({
          isHead: false,
          matchesCurrent: true,
        });
      });

      it('saves unsaved changes as a revision of their own before it replaces them', async () => {
        await api.add(deckId, { oracleId: card('Black Lotus'), quantity: 2 });
        await api.set(deckId, card('Jötun Grunt'), { main: 1 });
        const unsaved = listOf(await api.deck(deckId));
        const before = await everyRevision(deckId);

        const restored = await api.restore(deckId, 3);
        expect(restored.autoSaved).toMatchObject({
          number: 6,
          kind: 'auto',
          name: null,
          parent: 5,
        });
        expect(restored.revision).toMatchObject({
          number: 7,
          kind: 'restore',
          name: 'Restored r3',
          parent: 6,
          restoredFrom: 3,
        });
        expect(listOf(restored.deck)).toEqual(listOf(await api.revision(deckId, 3)));
        // Nothing was lost: the unsaved list is revision 6.
        expect(listOf(await api.revision(deckId, 6))).toEqual(unsaved);

        const after = await everyRevision(deckId);
        expect(after.map((entry) => entry.revision.number)).toEqual([1, 2, 3, 4, 5, 6, 7]);
        expect(after.slice(0, 5)).toEqual(before);
        // Made in one request, and still in order.
        const [six, seven] = [after[5], after[6]];
        expect(Date.parse(six?.revision.createdAt ?? '')).toBeLessThanOrEqual(
          Date.parse(seven?.revision.createdAt ?? ''),
        );
      });

      it('has nothing to restore when the deck already holds that list', async () => {
        const before = await everyRevision(deckId);
        for (const number of [3, 7]) {
          const refused = await api.fails(
            'POST',
            `/decks/${deckId}/revisions/${number}/restore`,
            undefined,
            409,
          );
          expect(refused.code).toBe('already_current');
        }
        // Unsaved changes that happen to make the list an old revision's: the same answer,
        // and no automatic revision made on the way to it.
        await api.set(deckId, force(), { printingId: printing('Force of Will', 'all', '28') });
        expect((await api.deck(deckId)).dirty).toBe(true);
        expect(listOf(await api.deck(deckId))).toEqual(listOf(await api.revision(deckId, 2)));
        await api.fails('POST', `/decks/${deckId}/revisions/2/restore`, undefined, 409);
        expect(await everyRevision(deckId)).toEqual(before);
        await api.call('POST', `/decks/${deckId}/discard`);
      });

      it('answers 404 for a revision the deck does not have', async () => {
        await api.fails('POST', `/decks/${deckId}/revisions/99/restore`, undefined, 404);
        expect((await api.deck(deckId)).revisionCount).toBe(7);
      });
    });
  });

  describe('automatic revisions before unsaved work is overwritten', () => {
    it('saves unsaved changes before a pasted list replaces them', async () => {
      const deck = await api.create('Replaced by paste');
      await api.paste(deck.id, '4 Force of Will\n\n2 Null Rod');
      await api.save(deck.id, { name: 'First' });
      await api.add(deck.id, { oracleId: card('Dandân'), quantity: 3 });
      const unsaved = listOf(await api.deck(deck.id));

      const replaced = await api.paste(deck.id, '4 Stony Silence', 'replace');
      expect(replaced.autoSaved).toMatchObject({ number: 2, kind: 'auto', parent: 1 });
      expect(listOf(replaced.deck)).toEqual(['main 4 Stony Silence']);
      expect(replaced.deck).toMatchObject({ revisionCount: 2, dirty: true, head: { number: 2 } });
      expect(listOf(await api.revision(deck.id, 2))).toEqual(unsaved);
    });

    it('saves a first list that was never saved before it is replaced', async () => {
      const deck = await api.create('Never saved');
      await api.paste(deck.id, '4 Force of Will');
      const replaced = await api.paste(deck.id, '4 Null Rod', 'replace');
      expect(replaced.autoSaved).toMatchObject({ number: 1, kind: 'auto', parent: null });
      expect(listOf(await api.revision(deck.id, 1))).toEqual(['main 4 Force of Will']);
    });

    it('makes no revision when there is nothing unsaved, or when cards are only added', async () => {
      const deck = await api.create('Nothing unsaved');
      // An empty deck has nothing to keep.
      expect((await api.paste(deck.id, '4 Force of Will', 'replace')).autoSaved).toBeNull();
      await api.save(deck.id);
      expect((await api.paste(deck.id, '4 Null Rod', 'replace')).autoSaved).toBeNull();
      // Adding overwrites nothing.
      expect((await api.paste(deck.id, '1 Dandân', 'add')).autoSaved).toBeNull();
      expect((await api.deck(deck.id)).revisionCount).toBe(1);
    });

    it('does the same when the whole list is replaced, and there is no way to ask it not to', async () => {
      const deck = await api.create('Replaced whole');
      await api.paste(deck.id, '4 Force of Will');
      await api.save(deck.id);
      await api.add(deck.id, { oracleId: card('Dandân') });
      type Replaced = { deck: Deck; autoSaved: { number: number; kind: string } | null };

      const kept = await api.call<Replaced>('PUT', `/decks/${deck.id}/cards`, {
        cards: [{ oracleId: card('Null Rod'), quantity: 2 }],
      });
      expect(kept.autoSaved).toMatchObject({ number: 2, kind: 'auto' });
      expect(listOf(await api.revision(deck.id, 2))).toEqual([
        'main 1 Dandân',
        'main 4 Force of Will',
      ]);

      // The new list is unsaved work too. A field that claims otherwise is not a field.
      const again = await api.call<Replaced>('PUT', `/decks/${deck.id}/cards`, {
        cards: [{ oracleId: card('Stony Silence'), quantity: 1 }],
        saveUnsaved: false,
      });
      expect(again.autoSaved).toMatchObject({ number: 3, kind: 'auto' });
      expect(listOf(await api.revision(deck.id, 3))).toEqual(['main 2 Null Rod']);

      // Nothing unsaved, nothing to keep.
      await api.save(deck.id);
      const clean = await api.call<Replaced>('PUT', `/decks/${deck.id}/cards`, { cards: [] });
      expect(clean.autoSaved).toBeNull();
      expect(clean.deck.revisionCount).toBe(4);
    });
  });

  describe('discarding changes', () => {
    it('puts the list back to the latest revision and makes no revision of what was discarded', async () => {
      const deck = await api.create('Discarded');
      await api.paste(deck.id, '4 Force of Will (ALL) 28\n\n2 Null Rod');
      await api.save(deck.id);
      const saved = listOf(await api.deck(deck.id));
      await api.remove(deck.id, card('Null Rod'));
      await api.set(deck.id, card('Force of Will'), { main: 1, printingId: null });
      await api.add(deck.id, { oracleId: card('Dandân') });

      const { deck: back } = await api.call<{ deck: Deck }>('POST', `/decks/${deck.id}/discard`);
      expect(listOf(back)).toEqual(saved);
      expect(back).toMatchObject({ dirty: false, revisionCount: 1 });
      // Nothing to discard is no error.
      await api.call('POST', `/decks/${deck.id}/discard`);
    });

    it('has nothing to go back to for a deck that was never saved', async () => {
      const deck = await api.create('No revision');
      await api.paste(deck.id, '4 Force of Will');
      await api.fails('POST', `/decks/${deck.id}/discard`, undefined, 409);
      expect((await api.deck(deck.id)).mainCount).toBe(4);
    });
  });

  describe('the deck as it was on a date', () => {
    let deckId: string;

    /**
     * Takes a revision with the clock set by hand: the statements a save
     * runs, as the application role, with the time given. The database still
     * checks the revision against its list when the transaction commits.
     */
    const reviseAt = (at: string, kind: 'saved' | 'auto', name: string | null) =>
      t.db.withActor({ userId: aliceId }, async (scope: ActorScope) => {
        const inserted = await sql<{ id: string; number: number }>`
          INSERT INTO deck_revision
                 (owner_id, deck_id, number, parent_id, kind, name, content_hash,
                  main_count, side_count, created_at)
          SELECT d.owner_id, d.id, d.revision_count + 1, d.head_revision_id, ${kind}, ${name},
                 deck_list_hash(d.id),
                 (SELECT coalesce(sum(e.quantity) FILTER (WHERE e.zone = 'main'), 0)
                    FROM deck_entry e WHERE e.deck_id = d.id),
                 (SELECT coalesce(sum(e.quantity) FILTER (WHERE e.zone = 'side'), 0)
                    FROM deck_entry e WHERE e.deck_id = d.id),
                 ${at}::timestamptz
            FROM deck d WHERE d.id = ${deckId}
          RETURNING id, number`.execute(scope.trx);
        const revision = inserted.rows[0];
        if (!revision) throw new Error('no revision written');
        await sql`
          INSERT INTO deck_revision_entry (owner_id, revision_id, zone, oracle_id, printing_id, quantity)
          SELECT e.owner_id, ${revision.id}::uuid, e.zone, e.oracle_id, e.printing_id, e.quantity
            FROM deck_entry e WHERE e.deck_id = ${deckId}`.execute(scope.trx);
        await sql`
          UPDATE deck SET head_revision_id = ${revision.id}, revision_count = ${revision.number}
           WHERE id = ${deckId}`.execute(scope.trx);
      });

    // The history the approved mockup shows: 12 September, 3 October
    // (automatic), 21 October, 8 November.
    beforeAll(async () => {
      deckId = (await api.create('Bant Beanstalk')).id;
      await api.paste(deckId, legacyList);
      await reviseAt('2026-09-12T19:40:00-05:00', 'saved', 'Opening list');
      await api.set(deckId, card('Dandân'), { main: 2 });
      await api.add(deckId, { oracleId: card('Oko, Thief of Crowns'), quantity: 2 });
      await reviseAt('2026-10-03T23:05:00-05:00', 'auto', null);
      await api.set(deckId, card('Force of Will'), {
        printingId: printing('Force of Will', 'ema', '49'),
      });
      await reviseAt('2026-10-21T20:15:00-05:00', 'saved', 'Eternal Masters Forces');
      await api.remove(deckId, card('Null Rod'));
      await reviseAt('2026-11-08T09:00:00-06:00', 'saved', 'Pre-Challenge');
    });

    const asOf = (at: string) =>
      api.call<RevisionDetail>(
        'GET',
        `/decks/${deckId}/revisions/as-of?at=${encodeURIComponent(at)}`,
      );

    it('answers “what did this deck look like six weeks ago, and what changed?”', async () => {
      // Six weeks before 11 November 2026, to the end of that day in Chicago.
      const then = await asOf('2026-09-30T23:59:59-05:00');
      expect(then.revision).toMatchObject({ number: 1, name: 'Opening list', kind: 'saved' });
      expect(then.revision.createdAt).toBe('2026-09-13T00:40:00.000Z');
      expect(then).toMatchObject({ older: null, newer: 2 });
      expect(then.main.find((entry) => entry.name === 'Dandân')?.quantity).toBe(4);
      expect(then.main.find((entry) => entry.name === 'Force of Will')?.printing).toMatchObject({
        set: { code: 'all' },
      });

      // And what has changed since: that revision against the deck as it is now.
      const since = await api.compare(deckId, then.revision.number, 'current');
      expect(since.direction).toBe('forward');
      expect(
        [...since.main, ...since.side]
          .filter((row) => row.kind !== 'same')
          .map((row) => `${row.kind} ${row.delta} ${row.name}`),
      ).toEqual([
        'changed -2 Dandân',
        'added 2 Oko, Thief of Crowns',
        'printing 0 Force of Will',
        'removed -4 Null Rod',
      ]);
    });

    it('finds the latest revision at or before the moment asked for', async () => {
      const at = async (moment: string) => (await asOf(moment)).revision.number;
      expect(await at('2026-09-12T19:40:00-05:00')).toBe(1);
      expect(await at('2026-10-03T23:04:59-05:00')).toBe(1);
      expect(await at('2026-10-03T23:05:00-05:00')).toBe(2);
      expect(await at('2026-10-21T00:00:00Z')).toBe(2);
      expect(await at('2026-10-22T01:15:00Z')).toBe(3);
      expect(await at('2026-11-08T15:00:00Z')).toBe(4);
      expect(await at('2030-01-01T00:00:00Z')).toBe(4);
      // An automatic revision answers like any other.
      expect((await asOf('2026-10-10T12:00:00Z')).revision.kind).toBe('auto');
    });

    it('says the deck had no revision yet, and when its first was made', async () => {
      const early = await api.fails(
        'GET',
        `/decks/${deckId}/revisions/as-of?at=${encodeURIComponent('2026-09-12T19:39:59-05:00')}`,
        undefined,
        404,
      );
      expect(early).toMatchObject({
        code: 'no_revision_then',
        message: 'This deck had no revision yet at that time.',
        details: { firstRevisionAt: '2026-09-13T00:40:00.000Z' },
      });

      const never = await api.create('Never saved');
      const none = await api.fails(
        'GET',
        `/decks/${never.id}/revisions/as-of?at=${encodeURIComponent('2026-11-11T00:00:00Z')}`,
        undefined,
        404,
      );
      expect(none).toMatchObject({
        code: 'no_revision_then',
        message: 'This deck has no revisions yet.',
        details: { firstRevisionAt: null },
      });
    });

    it('wants a moment with its offset', async () => {
      await api.fails('GET', `/decks/${deckId}/revisions/as-of`, undefined, 400);
      await api.fails('GET', `/decks/${deckId}/revisions/as-of?at=2026-09-30`, undefined, 400);
      await api.fails('GET', `/decks/${deckId}/revisions/as-of?at=yesterday`, undefined, 400);
    });

    it('finds a revision at its own time, to the millisecond', async () => {
      await api.add(deckId, { oracleId: card('Black Lotus') });
      const saved = await api.save(deckId);
      expect((await asOf(saved.createdAt)).revision.number).toBe(saved.number);
    });
  });
});
