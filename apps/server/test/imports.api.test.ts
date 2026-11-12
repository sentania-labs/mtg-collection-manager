import { sql } from 'kysely';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { startTestApp, type TestApp } from './support/app.js';
import { loadSample, sampleCards, type SampleCard } from './support/catalog.js';
import {
  Api,
  importFixture,
  printingFinder,
  type Import,
  type ImportRow,
} from './support/inventory.js';

/**
 * Importing a collection over HTTP, against real card data: preview,
 * reconcile, commit, undo, and importing the same file again.
 *
 * The export files are in test/fixtures/imports. None of them was exported by
 * a person from their own collection; the README beside them says how they
 * were made.
 */
describe('import API', () => {
  let t: TestApp;
  let cards: SampleCard[];
  let printing: ReturnType<typeof printingFinder>;
  let serial = 0;

  const account = async () => {
    const user = await t.createUser(`importer${++serial}`);
    return { api: new Api(user.client), id: user.id };
  };
  const oracleId = (name: string) => cards.find((card) => card.name === name)?.oracle_id ?? '';
  const byLine = (rows: ImportRow[]) => new Map(rows.map((row) => [row.line, row]));

  /** Lots whose quantity is not the sum of their ledger: there must never be one. */
  const unbalancedLots = async (userId: string) => {
    const result = await t.db.withActor({ userId }, (scope) =>
      sql<{ n: string }>`
        SELECT count(*) AS n FROM inventory_lot l
         WHERE l.quantity <> (SELECT coalesce(sum(g.delta), 0)
                                FROM inventory_ledger g WHERE g.lot_id = l.id)`.execute(scope.trx),
    );
    return Number(result.rows[0]?.n);
  };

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
      ['GET', '/imports'],
      ['POST', '/imports'],
      ['POST', '/imports/00000000-0000-4000-8000-000000000000/commit'],
    ] as const) {
      expect((await anonymous.request(method, path, {})).statusCode, `${method} ${path}`).toBe(401);
    }
  });

  // -------------------------------------------------------------------------
  // The preview: every line classified
  // -------------------------------------------------------------------------
  describe('a preview', () => {
    // Line 1 is the headings. One Force of Will is already owned where the
    // import is going, so line 2 is a merge.
    const FILE = [
      'Name,Set code,Collector number,Foil,Quantity,Condition,Language',
      'Force of Will,ALL,28,normal,2,light_played,en',
      'Force of Will,EMA,49,normal,1,near_mint,en',
      'Force of Will,2XM,51,foil,1,near_mint,en',
      'Force of Negation,,,normal,2,near_mint,en',
      'Stony Silence,MM3,25,normal,2,near_mint,en',
      '"Oko, Thief of Crowns",XYZ,12,normal,1,near_mint,en',
      'Force of Wil,EMA,49,normal,1,near_mint,en',
      'Null Rod,WTH,154,foil,1,heavily_played,en',
      'Force of Will,EMA,49,normal,2,near_mint,en',
      "Urza's Saga,MH2,,normal,1,near_mint,en",
      'Null Rod,WTH,154,normal,x,near_mint,en',
    ].join('\n');

    let api: Api;
    let userId: string;
    let unsorted: string;
    let preview: Import;
    let rows: Map<number, ImportRow>;

    beforeAll(async () => {
      ({ api, id: userId } = await account());
      unsorted = (await api.addLocation('Unsorted')).id;
      await api.add({
        printingId: printing('Force of Will', 'all', '28'),
        finish: 'nonfoil',
        condition: 'LP',
        locationId: unsorted,
      });
      preview = await api.preview({
        text: FILE,
        filename: 'sample-manabox-export.csv',
        locationId: unsorted,
      });
      rows = byLine(await api.rows(preview.id));
    });

    it('tells the format, and counts every line in exactly one class', () => {
      expect(preview).toMatchObject({
        number: null,
        status: 'preview',
        format: 'manabox',
        filename: 'sample-manabox-export.csv',
        mode: 'add',
        location: { id: unsorted, name: 'Unsorted' },
        duplicateOf: null,
        summary: {
          lines: 11,
          new: 3,
          merge: 1,
          unchanged: 0,
          combined: 1,
          needsPrinting: 3,
          problem: 3,
          cardsAdded: 8,
          cardsRemoved: 0,
          delta: 8,
          lotsChanged: 4,
          collectionBefore: 1,
          collectionAfter: 9,
        },
      });
      const {
        lines,
        new: fresh,
        merge,
        unchanged,
        combined,
        needsPrinting,
        problem,
      } = preview.summary;
      expect(fresh + merge + unchanged + combined + needsPrinting + problem).toBe(lines);
    });

    it('classifies every line as new, merge, needs a printing or problem', () => {
      expect([...rows.values()].map((row) => [row.line, row.status])).toEqual([
        [2, 'merge'],
        [3, 'new'],
        [4, 'new'],
        [5, 'needs_printing'],
        [6, 'new'],
        [7, 'needs_printing'],
        [8, 'problem'],
        [9, 'problem'],
        [10, 'new'],
        [11, 'needs_printing'],
        [12, 'problem'],
      ]);
    });

    it('says what a merge would do to what is already owned', () => {
      expect(rows.get(2)).toMatchObject({
        card: { name: 'Force of Will' },
        printing: { set: { code: 'all' }, collectorNumber: '28' },
        finish: 'nonfoil',
        condition: 'LP',
        language: 'en',
        quantity: 2,
        owned: 1,
        effectiveQuantity: 2,
        delta: 2,
        issue: null,
      });
      expect(rows.get(2)?.lotId).not.toBeNull();
    });

    it('keeps each printing of one card apart', () => {
      expect(
        [2, 3, 4].map((line) => [
          rows.get(line)?.printing?.set.code,
          rows.get(line)?.finish,
          rows.get(line)?.card?.name,
        ]),
      ).toEqual([
        ['all', 'nonfoil', 'Force of Will'],
        ['ema', 'nonfoil', 'Force of Will'],
        ['2xm', 'foil', 'Force of Will'],
      ]);
    });

    it('counts a repeated line on the line it repeats', () => {
      expect(rows.get(3)).toMatchObject({ status: 'new', effectiveQuantity: 3, delta: 3 });
      expect(rows.get(10)).toMatchObject({
        status: 'new',
        combinedInto: 3,
        effectiveQuantity: null,
        delta: 0,
      });
    });

    it('never guesses a printing: it says why one has to be chosen', () => {
      expect(rows.get(5)).toMatchObject({
        issue: 'no_printing_given',
        message: 'The file does not say which printing',
        card: { name: 'Force of Negation' },
        printing: null,
        delta: 0,
      });
      expect(rows.get(7)).toMatchObject({
        issue: 'not_in_set',
        message: 'No Oko, Thief of Crowns in set “XYZ”',
      });
      expect(rows.get(11)).toMatchObject({
        issue: 'set_has_several',
        message: 'MH2 has more than one Urza’s Saga'.replace('’', "'"),
      });
    });

    it('reports problems in words, with a fix on offer where there is one', () => {
      expect(rows.get(8)).toMatchObject({
        issue: 'unknown_card',
        message: 'No card named “Force of Wil”',
        suggestion: { kind: 'card', name: 'Force of Will', oracleId: oracleId('Force of Will') },
        card: null,
      });
      expect(rows.get(9)).toMatchObject({
        issue: 'finish_unavailable',
        message: 'WTH #154 was not printed in foil',
        suggestion: { kind: 'finish', finish: 'nonfoil' },
        card: { name: 'Null Rod' },
      });
      expect(rows.get(12)).toMatchObject({
        issue: 'bad_quantity',
        message: 'Quantity “x” is not a whole number of 1 or more',
        suggestion: null,
      });
    });

    it('shows each line as the file had it', () => {
      expect(rows.get(7)).toMatchObject({
        text: '"Oko, Thief of Crowns",XYZ,12,normal,1,near_mint,en',
        file: { name: 'Oko, Thief of Crowns', set: 'XYZ', collectorNumber: '12', quantity: '1' },
      });
    });

    it('changes nothing in the collection', async () => {
      expect((await api.collection()).collection.cards).toBe(1);
      expect(await api.call('GET', '/imports')).toEqual({ imports: [] });
      const withPreviews = await api.call<{ imports: Import[] }>('GET', '/imports?previews=true');
      expect(withPreviews.imports.map((entry) => entry.id)).toEqual([preview.id]);
    });

    it('lists lines by what they need, a page at a time', async () => {
      expect((await api.rows(preview.id, 'ready')).map((row) => row.line)).toEqual([2, 3, 4, 6]);
      expect((await api.rows(preview.id, 'attention')).map((row) => row.line)).toEqual([
        5, 7, 8, 9, 11, 12,
      ]);
      expect((await api.rows(preview.id, 'combined')).map((row) => row.line)).toEqual([10]);
      const page = await api.call<{ rows: ImportRow[]; hasMore: boolean }>(
        'GET',
        `/imports/${preview.id}/rows?limit=4&offset=4`,
      );
      expect(page.rows.map((row) => row.line)).toEqual([6, 7, 8, 9]);
      expect(page.hasMore).toBe(true);
    });

    it('offers the printings a line may be given', async () => {
      const { printings } = await api.call<{
        printings: { printingId: string; name: string; set: { code: string } }[];
      }>('GET', `/imports/${preview.id}/rows/5/printings`);
      expect(new Set(printings.map((p) => p.name))).toEqual(new Set(['Force of Negation']));
      expect(printings.map((p) => p.printingId)).toContain(
        printing('Force of Negation', 'mh1', '52'),
      );
      // A line that names no card the catalog knows has nothing to offer.
      expect(await api.call('GET', `/imports/${preview.id}/rows/8/printings`)).toEqual({
        printings: [],
      });
      await api.fails('GET', `/imports/${preview.id}/rows/99/printings`, undefined, 404);
    });

    it('takes a chosen printing, and works the whole import out again', async () => {
      const chosen = printing('Force of Negation', 'mh1', '52');
      const fixed = await api.fix(preview.id, 5, { printingId: chosen });
      expect(fixed.row).toMatchObject({
        status: 'new',
        issue: null,
        printing: { printingId: chosen },
        finish: 'nonfoil',
        quantity: 2,
        delta: 2,
        fix: { printingId: chosen },
      });
      expect(fixed.import.summary).toMatchObject({
        new: 4,
        needsPrinting: 2,
        delta: 10,
        collectionAfter: 11,
      });
    });

    it('refuses a printing of some other card', async () => {
      const error = await api.fails(
        'PATCH',
        `/imports/${preview.id}/rows/7`,
        { printingId: printing('Null Rod', 'wth', '154') },
        400,
      );
      expect(error.message).toMatch(/not a printing of the card on this line/);
      await api.fails('PATCH', `/imports/${preview.id}/rows/99`, { finish: 'foil' }, 404);
      await api.fails('PATCH', `/imports/${preview.id}/rows/7`, { finish: 'glossy' }, 400);
    });

    it('takes a suggested card, and then reads the rest of the line for that card', async () => {
      const fixed = await api.fix(preview.id, 8, { oracleId: oracleId('Force of Will') });
      // "Force of Wil, EMA 49" is now the same cards as lines 3 and 10.
      expect(fixed.row).toMatchObject({
        status: 'new',
        card: { name: 'Force of Will' },
        printing: { set: { code: 'ema' }, collectorNumber: '49' },
        combinedInto: 3,
        issue: null,
        suggestion: null,
      });
      expect(byLine(await api.rows(preview.id)).get(3)).toMatchObject({
        effectiveQuantity: 4,
        delta: 4,
      });
      expect(fixed.import.summary).toMatchObject({ problem: 2, combined: 2, delta: 11 });
    });

    it('takes a suggested finish', async () => {
      const fixed = await api.fix(preview.id, 9, { finish: 'nonfoil' });
      expect(fixed.row).toMatchObject({
        status: 'new',
        finish: 'nonfoil',
        condition: 'HP',
        delta: 1,
      });
      expect(fixed.import.summary).toMatchObject({ new: 5, problem: 1, delta: 12 });
      // Lines that were fixed stay in the list of lines to look at.
      expect((await api.rows(preview.id, 'attention')).map((row) => row.line)).toEqual([
        5, 7, 8, 9, 11, 12,
      ]);
    });

    it('takes a fix back', async () => {
      const undone = await api.fix(preview.id, 9, { finish: null });
      expect(undone.row).toMatchObject({ status: 'problem', issue: 'finish_unavailable', fix: {} });
      expect(undone.import.summary).toMatchObject({ new: 4, problem: 2, delta: 11 });
      await api.fix(preview.id, 9, { finish: 'nonfoil' });
    });

    it('works out again what “set quantities to match the file” would do', async () => {
      const set = (
        await api.call<{ import: Import }>('PATCH', `/imports/${preview.id}`, { mode: 'set' })
      ).import;
      expect(set.mode).toBe('set');
      // One LP Alliances copy is owned; the file says two. Set adds one, not two.
      expect(byLine(await api.rows(preview.id)).get(2)).toMatchObject({
        status: 'merge',
        owned: 1,
        delta: 1,
      });
      expect(set.summary.delta).toBe(11);
      await api.call('PATCH', `/imports/${preview.id}`, { mode: 'add' });
    });

    it('works out again what importing somewhere else would do', async () => {
      const elsewhere = (
        await api.call<{ import: Import }>('PATCH', `/imports/${preview.id}`, { locationId: null })
      ).import;
      expect(elsewhere.location).toBeNull();
      // Nothing is owned there, so the merge becomes a new lot.
      expect(byLine(await api.rows(preview.id)).get(2)).toMatchObject({ status: 'new', owned: 0 });
      expect(elsewhere.summary).toMatchObject({ new: 6, merge: 0 });
      await api.fails(
        'PATCH',
        `/imports/${preview.id}`,
        { locationId: '00000000-0000-4000-8000-000000000000' },
        404,
      );
      const back = (
        await api.call<{ import: Import }>('PATCH', `/imports/${preview.id}`, {
          locationId: unsorted,
        })
      ).import;
      expect(back.summary).toMatchObject({ new: 5, merge: 1, delta: 12, collectionAfter: 13 });
    });

    it('commits exactly what was previewed, and skips the lines still needing attention', async () => {
      const before = await api.import(preview.id);
      const committed = await api.commit(preview.id);
      expect(committed).toMatchObject({
        number: 1,
        status: 'committed',
        summary: { ...before.summary, skipped: 3, printings: 6 },
      });

      const collection = await api.collection();
      expect(collection.collection.cards).toBe(before.summary.collectionAfter);
      expect(collection.collection.cards).toBe(1 + before.summary.delta);
      const force = collection.cards.find((card) => card.name === 'Force of Will');
      expect(
        force?.lots.map((lot) => [lot.printing.set.code, lot.finish, lot.condition, lot.quantity]),
      ).toEqual([
        ['all', 'nonfoil', 'LP', 3],
        ['ema', 'nonfoil', 'NM', 4],
        ['2xm', 'foil', 'NM', 1],
      ]);
      expect(force?.lots.every((lot) => lot.location?.name === 'Unsorted')).toBe(true);
      expect(force?.lots[0]?.lastImport).toEqual({ id: preview.id, number: 1 });
      expect(await unbalancedLots(userId)).toBe(0);
    });

    it('reports the lines it skipped, as they were in the file', async () => {
      const skipped = (await api.rows(preview.id, 'attention')).filter(
        (row) => row.status === 'needs_printing' || row.status === 'problem',
      );
      expect(skipped.map((row) => [row.line, row.message, row.text])).toEqual([
        [
          7,
          'No Oko, Thief of Crowns in set “XYZ”',
          '"Oko, Thief of Crowns",XYZ,12,normal,1,near_mint,en',
        ],
        [11, "MH2 has more than one Urza's Saga", "Urza's Saga,MH2,,normal,1,near_mint,en"],
        [
          12,
          'Quantity “x” is not a whole number of 1 or more',
          'Null Rod,WTH,154,normal,x,near_mint,en',
        ],
      ]);
    });

    it('records on each line the lot its cards went into', async () => {
      const after = byLine(await api.rows(preview.id));
      const lot = await api.lot(after.get(3)?.lotId ?? '');
      expect(lot).toMatchObject({ quantity: 4, printing: { set: { code: 'ema' } } });
      // The lines combined into line 3 went to the same lot.
      expect(after.get(10)?.lotId).toBe(lot.id);
      expect(after.get(8)?.lotId).toBe(lot.id);
      expect(after.get(7)?.lotId).toBeNull();
    });

    it('shows the cards an import added, and how many of a lot were its', async () => {
      const imported = await api.collection(`import=${preview.id}`);
      expect(imported.matched).toMatchObject({ copies: 12, lots: 6 });
      const all = imported.cards
        .find((card) => card.name === 'Force of Will')
        ?.lots.find((lot) => lot.printing.set.code === 'all');
      // Three are in the lot; the import added two of them.
      expect(all).toMatchObject({ quantity: 3, importedQuantity: 2 });
      expect(imported.cards.find((card) => card.name === 'Force of Will')).toMatchObject({
        quantity: 7,
        ownedTotal: 8,
      });
      await api.fails(
        'GET',
        '/collection?import=00000000-0000-4000-8000-000000000000',
        undefined,
        404,
      );
    });

    it('is a record once committed: it cannot be committed twice, changed or discarded', async () => {
      const cards = (await api.collection()).collection.cards;
      const again = await api.fails('POST', `/imports/${preview.id}/commit`, {}, 409);
      expect(again.message).toMatch(/already been committed/);
      await api.fails('PATCH', `/imports/${preview.id}`, { mode: 'set' }, 409);
      await api.fails('PATCH', `/imports/${preview.id}/rows/7`, { finish: 'foil' }, 409);
      await api.fails('DELETE', `/imports/${preview.id}`, undefined, 409);
      expect((await api.collection()).collection.cards).toBe(cards);
      expect((await api.call<{ imports: Import[] }>('GET', '/imports')).imports).toMatchObject([
        { id: preview.id, number: 1, status: 'committed' },
      ]);
    });
  });

  // -------------------------------------------------------------------------
  // The milestone: a ManaBox export previews, reconciles, commits, undoes and
  // re-imports without duplicates
  // -------------------------------------------------------------------------
  describe('a ManaBox collection export', () => {
    let api: Api;
    let userId: string;
    let file: string;
    let first: Import;

    beforeAll(async () => {
      ({ api, id: userId } = await account());
      file = await importFixture('manabox-collection.csv');
    });

    it('previews: every card by its Scryfall id, the same card in five printings', async () => {
      first = await api.preview({ text: file, filename: 'ManaBox_Collection.csv' });
      expect(first).toMatchObject({
        format: 'manabox',
        summary: {
          lines: 40,
          new: 36,
          merge: 0,
          combined: 1,
          needsPrinting: 0,
          problem: 3,
          delta: 65,
          lotsChanged: 36,
          collectionBefore: 0,
          collectionAfter: 65,
        },
      });
      const rows = await api.rows(first.id);
      const force = rows.filter((row) => row.card?.name === 'Force of Will');
      expect(
        force.map((row) => [
          row.line,
          row.printing?.set.code,
          row.finish,
          row.condition,
          row.language,
        ]),
      ).toEqual([
        [2, 'all', 'nonfoil', 'NM', 'en'],
        [3, 'ema', 'nonfoil', 'MP', 'en'],
        [4, '2xm', 'foil', 'NM', 'en'],
        [5, 'dmr', 'nonfoil', 'LP', 'en'],
        [6, 'soa', 'nonfoil', 'NM', 'ja'],
        [22, 'all', 'nonfoil', 'NM', 'en'],
      ]);
      // The copy in the trade binder is the same card as line 2 in another
      // binder: a lot of its own, not more of line 2's.
      expect(force.at(-1)).toMatchObject({ status: 'new', combinedInto: null, delta: 1 });
      expect(force[0]).toMatchObject({ effectiveQuantity: 2, delta: 2 });
    });

    it('reads names with commas, accents and two faces', async () => {
      const names = new Set((await api.rows(first.id)).map((row) => row.card?.name));
      for (const name of [
        'Oko, Thief of Crowns',
        'Lim-Dûl’s Vault'.replace('’', "'"),
        'Dandân',
        'Delver of Secrets // Insectile Aberration',
        'Fire // Ice',
        'Marit Lage',
      ]) {
        expect(names, name).toContain(name);
      }
    });

    it('reports the three lines it cannot import, and why', async () => {
      const attention = await api.rows(first.id, 'attention');
      expect(attention.map((row) => [row.line, row.file.name, row.issue])).toEqual([
        [39, 'Null Rod', 'finish_unavailable'],
        [40, 'Black Lotus', 'proxy'],
        [41, 'Brainstorm', 'unknown_card'],
      ]);
      expect(attention[0]?.suggestion).toEqual({ kind: 'finish', finish: 'nonfoil' });
    });

    it('reconciles: a fixed line joins the import', async () => {
      const fixed = await api.fix(first.id, 39, { finish: 'nonfoil' });
      expect(fixed.row).toMatchObject({ status: 'new', condition: 'NM', delta: 1 });
      expect(fixed.import.summary).toMatchObject({ new: 37, problem: 2, delta: 66 });
    });

    it('commits: the collection grows by exactly the previewed amount', async () => {
      const committed = await api.commit(first.id);
      expect(committed).toMatchObject({
        number: 1,
        status: 'committed',
        summary: { delta: 66, collectionAfter: 66, skipped: 2, printings: 35 },
      });
      const collection = await api.collection('limit=200');
      expect(collection.collection).toMatchObject({ cards: 66, distinctCards: 23, printings: 35 });
      expect(collection.cards.find((card) => card.name === 'Force of Will')?.lots).toHaveLength(6);
      expect(await unbalancedLots(userId)).toBe(0);
    });

    it('re-imports without duplicates: set to match the file, nothing changes', async () => {
      const again = await api.preview({ text: file, mode: 'set' });
      expect(again.duplicateOf).toMatchObject({ id: first.id, number: 1 });
      expect(again.summary).toMatchObject({
        new: 0,
        merge: 0,
        unchanged: 36,
        combined: 1,
        problem: 3,
        delta: 0,
        lotsChanged: 0,
        collectionBefore: 66,
        collectionAfter: 66,
      });
      const error = await api.fails('POST', `/imports/${again.id}/commit`, {}, 409);
      expect(error.code).toBe('nothing_to_import');
      expect((await api.collection()).collection.cards).toBe(66);
      await api.call('DELETE', `/imports/${again.id}`, undefined, 204);
    });

    it('re-imports without duplicates: adding it again is refused until confirmed', async () => {
      // Line endings changed on the way: still the same file.
      const again = await api.preview({ text: file.replace(/\n/g, '\r\n') });
      expect(again.duplicateOf).toMatchObject({ id: first.id, number: 1 });
      expect(again.summary).toMatchObject({ new: 0, merge: 36, delta: 65 });

      const error = await api.fails('POST', `/imports/${again.id}/commit`, {}, 409);
      expect(error).toMatchObject({
        code: 'duplicate_import',
        details: { import: { id: first.id, number: 1 } },
      });
      expect(error.message).toMatch(/already imported as import #1/);
      expect((await api.collection()).collection.cards).toBe(66);
      expect((await api.import(again.id)).status).toBe('preview');
      await api.call('DELETE', `/imports/${again.id}`, undefined, 204);
    });

    it('undoes: the collection returns to what it was', async () => {
      const undone = await api.undo(first.id);
      expect(undone).toMatchObject({ number: 1, status: 'undone' });
      const collection = await api.collection();
      expect(collection.collection).toEqual({
        cards: 0,
        distinctCards: 0,
        printings: 0,
        value: '0.00',
      });
      expect(collection.cards).toEqual([]);
      expect(await unbalancedLots(userId)).toBe(0);
      // Its cards are no longer anywhere to be shown.
      expect((await api.collection(`import=${first.id}`)).matched.copies).toBe(0);
      const error = await api.fails('POST', `/imports/${first.id}/undo`, undefined, 409);
      expect(error.message).toMatch(/already been undone/);
    });

    it('re-imports after an undo as if for the first time', async () => {
      const again = await api.preview({ text: file });
      // The undone import is not a duplicate: its cards are gone.
      expect(again.duplicateOf).toBeNull();
      expect(again.summary).toMatchObject({ new: 36, merge: 0, delta: 65, collectionAfter: 65 });
      const committed = await api.commit(again.id);
      expect(committed.number).toBe(2);
      expect((await api.collection()).collection.cards).toBe(65);
      expect(
        (await api.call<{ imports: Import[] }>('GET', '/imports')).imports.map((entry) => [
          entry.number,
          entry.status,
        ]),
      ).toEqual([
        [2, 'committed'],
        [1, 'undone'],
      ]);
      expect(await unbalancedLots(userId)).toBe(0);
    });
  });

  // -------------------------------------------------------------------------
  // The other two formats
  // -------------------------------------------------------------------------
  describe('a Moxfield collection export', () => {
    it('previews with Moxfield’s own words for condition, language and finish', async () => {
      const { api } = await account();
      const preview = await api.preview({
        text: await importFixture('moxfield-collection.csv'),
      });
      expect(preview).toMatchObject({
        format: 'moxfield',
        summary: { lines: 15, new: 12, combined: 1, needsPrinting: 0, problem: 2, delta: 27 },
      });
      const rows = byLine(await api.rows(preview.id));
      expect(rows.get(3)).toMatchObject({
        printing: { set: { code: 'ema' } },
        finish: 'foil',
        condition: 'LP',
        language: 'en',
      });
      expect(rows.get(4)).toMatchObject({ printing: { set: { code: 'soa' } }, language: 'ja' });
      expect(rows.get(6)).toMatchObject({ finish: 'etched' });
      expect(rows.get(7)).toMatchObject({ condition: 'MP' });
      expect(rows.get(10)).toMatchObject({ condition: 'HP' });
      expect(rows.get(11)).toMatchObject({ condition: 'DMG', language: 'it' });
      expect(rows.get(12)).toMatchObject({ finish: 'foil', language: 'de' });
      expect(rows.get(14)).toMatchObject({ combinedInto: 2 });
      expect(rows.get(15)).toMatchObject({ status: 'problem', issue: 'proxy' });
      expect(rows.get(16)).toMatchObject({
        status: 'problem',
        issue: 'finish_unavailable',
        message: 'ISD #36 was not printed in etched',
      });

      const committed = await api.commit(preview.id);
      expect(committed.summary).toMatchObject({ skipped: 2, printings: 12 });
      expect((await api.collection()).collection.cards).toBe(27);
    });
  });

  describe('a plain card list', () => {
    it('previews, with the lines that name no printing held for a choice', async () => {
      const { api } = await account();
      const preview = await api.preview({ text: await importFixture('card-list.txt') });
      expect(preview).toMatchObject({
        format: 'text',
        summary: { lines: 14, new: 11, needsPrinting: 1, problem: 2, delta: 25 },
      });
      const rows = byLine(await api.rows(preview.id));
      expect(rows.get(3)).toMatchObject({ finish: 'foil', printing: { set: { code: 'ema' } } });
      expect(rows.get(4)).toMatchObject({ card: { name: 'Fire // Ice' }, finish: 'etched' });
      expect(rows.get(5)?.card?.name).toBe('Delver of Secrets // Insectile Aberration');
      // Null Rod was printed once on paper: no printing needs choosing.
      expect(rows.get(6)).toMatchObject({ status: 'new', printing: { set: { code: 'wth' } } });
      expect(rows.get(7)).toMatchObject({ printing: { set: { code: 'mm3' } }, quantity: 2 });
      // The Japanese alternate-art printing: foil, and Japanese unless told otherwise.
      expect(rows.get(9)).toMatchObject({
        printing: { collectorNumber: '97★' },
        finish: 'foil',
        language: 'ja',
      });
      expect(rows.get(10)).toMatchObject({ status: 'needs_printing', issue: 'no_printing_given' });
      // A set with one printing of the card needs no collector number.
      expect(rows.get(14)).toMatchObject({ status: 'new', printing: { collectorNumber: '107' } });
      expect(rows.get(15)).toMatchObject({
        issue: 'unknown_card',
        suggestion: { kind: 'card', name: 'Force of Will' },
      });
      expect(rows.get(16)).toMatchObject({
        issue: 'unreadable',
        message: 'Could not read this line',
        text: 'Black Lotus',
      });
      // The heading and the blank line are not lines of cards.
      expect(rows.has(11)).toBe(false);
      expect(rows.has(12)).toBe(false);

      await api.fix(preview.id, 10, { printingId: printing('Force of Negation', 'mh1', '52') });
      const fixed = await api.fix(preview.id, 15, { oracleId: oracleId('Force of Will') });
      expect(fixed.import.summary).toMatchObject({
        new: 13,
        needsPrinting: 0,
        problem: 1,
        delta: 30,
      });
      await api.commit(preview.id);
      expect((await api.collection()).collection).toMatchObject({ cards: 30, printings: 13 });
    });

    it('finds a two-faced card by its front face alone', async () => {
      const { api } = await account();
      const preview = await api.preview({
        text: '2 Delver of Secrets (ISD) 51\n1 Valki, God of Lies (KHM) 114',
        format: 'text',
      });
      const rows = await api.rows(preview.id);
      expect(rows.map((row) => [row.status, row.card?.name])).toEqual([
        ['new', 'Delver of Secrets // Insectile Aberration'],
        ['new', 'Valki, God of Lies // Tibalt, Cosmic Impostor'],
      ]);
    });
  });

  // -------------------------------------------------------------------------
  // Idempotency and concurrency
  // -------------------------------------------------------------------------
  describe('importing the same file again', () => {
    const FILE = '4 Force of Will (ALL) 28\n2 Null Rod (WTH) 154\n1 Oko, Thief of Crowns (ELD) 197';

    it('doubles the cards in add mode only when the caller confirms it', async () => {
      const { api, id } = await account();
      await api.commit((await api.preview({ text: FILE })).id);
      const again = await api.preview({ text: FILE });
      expect(again.summary).toMatchObject({ merge: 3, delta: 7 });
      await api.fails('POST', `/imports/${again.id}/commit`, { confirmDuplicate: false }, 409);
      const committed = await api.commit(again.id, { confirmDuplicate: true });
      expect(committed.number).toBe(2);
      expect((await api.collection()).collection.cards).toBe(14);
      expect(await unbalancedLots(id)).toBe(0);
    });

    it('changes nothing in set mode, however many times', async () => {
      const { api } = await account();
      await api.commit((await api.preview({ text: FILE, mode: 'set' })).id);
      for (let round = 0; round < 3; round += 1) {
        const again = await api.preview({ text: FILE, mode: 'set' });
        expect(again.summary).toMatchObject({ unchanged: 3, delta: 0, lotsChanged: 0 });
        expect((await api.fails('POST', `/imports/${again.id}/commit`, {}, 409)).code).toBe(
          'nothing_to_import',
        );
      }
      expect((await api.collection()).collection.cards).toBe(7);
    });

    it('in set mode brings the collection back to the file, adding and removing', async () => {
      const { api, id } = await account();
      await api.commit((await api.preview({ text: FILE })).id);
      const rod = (await api.collection('q=null%20rod')).cards[0]?.lots[0];
      const force = (await api.collection('q=force')).cards[0]?.lots[0];
      await api.patchLot(rod?.id ?? '', { quantity: 5 });
      await api.patchLot(force?.id ?? '', { quantity: 1 });

      const again = await api.preview({ text: FILE, mode: 'set' });
      expect(again.summary).toMatchObject({
        merge: 2,
        unchanged: 1,
        cardsAdded: 3,
        cardsRemoved: 3,
        delta: 0,
        lotsChanged: 2,
      });
      const set = await api.commit(again.id);
      expect((await api.lot(rod?.id ?? '')).quantity).toBe(2);
      expect((await api.lot(force?.id ?? '')).quantity).toBe(4);
      // "The import that added cards to this lot": the second added to one
      // lot and only took from the other.
      expect((await api.lot(force?.id ?? '')).lastImport?.number).toBe(2);
      expect((await api.lot(rod?.id ?? '')).lastImport?.number).toBe(1);
      expect(await unbalancedLots(id)).toBe(0);

      // And undoing that puts the hand-made quantities back.
      await api.undo(set.id);
      expect((await api.lot(rod?.id ?? '')).quantity).toBe(5);
      expect((await api.lot(force?.id ?? '')).quantity).toBe(1);
      expect(await unbalancedLots(id)).toBe(0);
    });

    it('recognises the file whatever its line endings or its name', async () => {
      const { api } = await account();
      const first = await api.commit((await api.preview({ text: FILE, filename: 'a.txt' })).id);
      const crlf = await api.preview({
        text: `\uFEFF${FILE.replace(/\n/g, '\r\n')}\r\n`,
        filename: 'b.txt',
      });
      expect(crlf.duplicateOf?.id).toBe(first.id);
      const other = await api.preview({ text: `${FILE}\n1 Séance (DKA) 20` });
      expect(other.duplicateOf).toBeNull();
    });
  });

  describe('a collection that changes between preview and commit', () => {
    it('is not imported into blind: the preview is refreshed and handed back', async () => {
      const { api } = await account();
      const preview = await api.preview({ text: '2 Null Rod (WTH) 154', mode: 'set' });
      expect(preview.summary).toMatchObject({ new: 1, delta: 2, collectionBefore: 0 });

      // Meanwhile, three of the same card are added by hand.
      await api.add({
        printingId: printing('Null Rod', 'wth', '154'),
        finish: 'nonfoil',
        quantity: 3,
      });

      const error = await api.fails('POST', `/imports/${preview.id}/commit`, {}, 409);
      expect(error.code).toBe('preview_changed');
      const refreshed = (error.details as { import: Import }).import;
      expect(refreshed.summary).toMatchObject({
        new: 0,
        merge: 1,
        cardsRemoved: 1,
        delta: -1,
        collectionBefore: 3,
        collectionAfter: 2,
      });
      // Nothing was imported, and the stored preview now says what would happen.
      expect((await api.collection()).collection.cards).toBe(3);
      expect((await api.import(preview.id)).summary).toEqual(refreshed.summary);

      // Committing what is now shown works.
      await api.commit(preview.id);
      expect((await api.collection()).collection.cards).toBe(2);
    });

    it('is noticed when the place the cards were going is removed', async () => {
      const { api } = await account();
      const binder = await api.addLocation('Binder A');
      const preview = await api.preview({ text: '2 Null Rod (WTH) 154', locationId: binder.id });
      await api.call('DELETE', `/locations/${binder.id}`, undefined, 204);

      const error = await api.fails('POST', `/imports/${preview.id}/commit`, {}, 409);
      expect(error.code).toBe('preview_changed');
      expect((error.details as { import: Import }).import.location).toBeNull();
      expect((await api.collection()).collection.cards).toBe(0);

      // Looked at again, and committed as it now stands: nowhere in particular.
      await api.commit(preview.id);
      expect((await api.collection()).cards[0]?.lots[0]).toMatchObject({
        quantity: 2,
        location: null,
      });
    });

    it('is noticed when the lines would do something else, though the totals are the same', async () => {
      const { api } = await account();
      const rod = await api.add({
        printingId: printing('Null Rod', 'wth', '154'),
        finish: 'nonfoil',
        quantity: 2,
      });
      const seance = await api.add({
        printingId: printing('Séance', 'dka', '20'),
        finish: 'nonfoil',
        quantity: 4,
      });
      // Set to three each: one more Null Rod, one fewer Séance.
      const preview = await api.preview({
        text: '3 Null Rod (WTH) 154\n3 Séance (DKA) 20',
        mode: 'set',
      });
      expect(preview.summary).toMatchObject({
        cardsAdded: 1,
        cardsRemoved: 1,
        collectionBefore: 6,
      });
      // The two swap quantities: every total the preview shows stays as it was.
      await api.patchLot(rod.id, { quantity: 4 });
      await api.patchLot(seance.id, { quantity: 2 });

      const error = await api.fails('POST', `/imports/${preview.id}/commit`, {}, 409);
      expect(error.code).toBe('preview_changed');
      expect((error.details as { import: Import }).import.summary).toMatchObject({
        cardsAdded: 1,
        cardsRemoved: 1,
        collectionBefore: 6,
      });
      expect((await api.lot(rod.id)).quantity).toBe(4);
    });

    it('commits with no request body at all', async () => {
      const { api } = await account();
      const preview = await api.preview({ text: '1 Null Rod (WTH) 154' });
      const response = await api.client.request('POST', `/imports/${preview.id}/commit`);
      expect(response.statusCode, response.body).toBe(200);
      expect((await api.collection()).collection.cards).toBe(1);
    });

    it('commits once when asked twice at the same moment', async () => {
      const { api, id } = await account();
      const preview = await api.preview({ text: '4 Force of Will (ALL) 28' });
      const [a, b] = await Promise.all([
        api.client.request('POST', `/imports/${preview.id}/commit`, {}),
        api.client.request('POST', `/imports/${preview.id}/commit`, {}),
      ]);
      expect([a.statusCode, b.statusCode].sort()).toEqual([200, 409]);
      expect((await api.collection()).collection.cards).toBe(4);
      expect(await unbalancedLots(id)).toBe(0);
    });
  });

  // -------------------------------------------------------------------------
  // Undo
  // -------------------------------------------------------------------------
  describe('undo', () => {
    it('takes back only what the import added, leaving what was there', async () => {
      const { api, id } = await account();
      const rod = await api.add({
        printingId: printing('Null Rod', 'wth', '154'),
        finish: 'nonfoil',
        quantity: 2,
      });
      const committed = await api.commit(
        (await api.preview({ text: '3 Null Rod (WTH) 154\n1 Séance (DKA) 20' })).id,
      );
      expect((await api.lot(rod.id)).quantity).toBe(5);

      await api.undo(committed.id);
      expect((await api.lot(rod.id)).quantity).toBe(2);
      expect((await api.collection()).collection.cards).toBe(2);
      expect((await api.ledger(rod.id)).map((entry) => [entry.reason, entry.delta])).toEqual([
        ['import_undo', -3],
        ['import', 3],
        ['add', 2],
      ]);
      expect((await api.ledger(rod.id))[0]?.import).toEqual({ id: committed.id, number: 1 });
      expect(await unbalancedLots(id)).toBe(0);
    });

    it('is refused, with nothing changed, when cards it added have since gone', async () => {
      const { api } = await account();
      const committed = await api.commit(
        (await api.preview({ text: '3 Null Rod (WTH) 154\n2 Séance (DKA) 20' })).id,
      );
      const rod = (await api.collection('q=null%20rod')).cards[0]?.lots[0];
      await api.patchLot(rod?.id ?? '', { quantity: 1 });

      const error = await api.fails('POST', `/imports/${committed.id}/undo`, undefined, 409);
      expect(error).toMatchObject({
        code: 'import_changed_since',
        details: { lots: [{ name: 'Null Rod', set: 'wth', imported: 3, remaining: 1 }] },
      });
      expect((await api.collection()).collection.cards).toBe(3);
      expect((await api.import(committed.id)).status).toBe('committed');

      // Put back, it can be undone.
      await api.patchLot(rod?.id ?? '', { quantity: 3 });
      await api.undo(committed.id);
      expect((await api.collection()).collection.cards).toBe(0);
    });

    it('is refused when a card it added has since been individually identified', async () => {
      const { api } = await account();
      const committed = await api.commit((await api.preview({ text: '1 Null Rod (WTH) 154' })).id);
      const rod = (await api.collection()).cards[0]?.lots[0];
      await api.call('POST', `/collection/lots/${rod?.id}/copies`, { label: 'Signed' }, 201);
      const error = await api.fails('POST', `/imports/${committed.id}/undo`, undefined, 409);
      expect(error.code).toBe('import_changed_since');
      expect((await api.lot(rod?.id ?? '')).quantity).toBe(1);
    });

    it('is refused when cards it took away have since been added again elsewhere', async () => {
      const { api } = await account();
      const rod = { printingId: printing('Null Rod', 'wth', '154'), finish: 'nonfoil' };
      const old = await api.add({ ...rod, quantity: 5 });
      // Set to two: the import takes three away.
      const set = await api.commit(
        (await api.preview({ text: '2 Null Rod (WTH) 154', mode: 'set' })).id,
      );
      // The lot is then emptied, and the same cards start a new lot.
      await api.patchLot(old.id, { quantity: 0 });
      const fresh = await api.add({ ...rod, quantity: 1 });
      expect(fresh.id).not.toBe(old.id);

      // Undoing would refill the old lot beside the new one.
      const error = await api.fails('POST', `/imports/${set.id}/undo`, undefined, 409);
      expect(error.code).toBe('import_changed_since');
      expect((await api.lot(old.id)).quantity).toBe(0);
      expect((await api.lot(fresh.id)).quantity).toBe(1);
      expect((await api.import(set.id)).status).toBe('committed');
    });

    it('takes the cards back from wherever their lot has been moved to', async () => {
      const { api } = await account();
      const shelf = await api.addLocation('Shelf');
      const committed = await api.commit((await api.preview({ text: '3 Null Rod (WTH) 154' })).id);
      const lot = (await api.collection()).cards[0]?.lots[0];
      await api.patchLot(lot?.id ?? '', { locationId: shelf.id, condition: 'LP' });
      await api.undo(committed.id);
      expect(await api.lot(lot?.id ?? '')).toMatchObject({
        quantity: 0,
        location: { name: 'Shelf' },
      });
      expect((await api.collection()).collection.cards).toBe(0);
    });

    it('is only for imports that were committed', async () => {
      const { api } = await account();
      const preview = await api.preview({ text: '1 Null Rod (WTH) 154' });
      const error = await api.fails('POST', `/imports/${preview.id}/undo`, undefined, 409);
      expect(error.message).toMatch(/has not been committed/);
      await api.fails('POST', '/imports/00000000-0000-4000-8000-000000000000/undo', undefined, 404);
    });

    it('can take back an older import while a later one stays', async () => {
      const { api, id } = await account();
      const first = await api.commit((await api.preview({ text: '2 Null Rod (WTH) 154' })).id);
      const second = await api.commit(
        (await api.preview({ text: '1 Null Rod (WTH) 154\n1 Séance (DKA) 20' })).id,
      );
      await api.undo(first.id);
      const collection = await api.collection();
      expect(collection.collection.cards).toBe(2);
      expect(collection.cards.map((card) => [card.name, card.quantity])).toEqual([
        ['Null Rod', 1],
        ['Séance', 1],
      ]);
      expect((await api.import(second.id)).status).toBe('committed');
      expect(await unbalancedLots(id)).toBe(0);
    });
  });

  // -------------------------------------------------------------------------
  // Identified copies
  // -------------------------------------------------------------------------
  describe('setting quantities below identified copies', () => {
    it('is a problem on the line, not a failed import', async () => {
      const { api } = await account();
      const rod = await api.add({
        printingId: printing('Null Rod', 'wth', '154'),
        finish: 'nonfoil',
        quantity: 3,
      });
      await api.call('POST', `/collection/lots/${rod.id}/copies`, { label: 'Signed' }, 201);
      await api.call('POST', `/collection/lots/${rod.id}/copies`, { label: 'Altered' }, 201);

      const preview = await api.preview({
        text: '1 Null Rod (WTH) 154\n2 Séance (DKA) 20',
        mode: 'set',
      });
      const rows = byLine(await api.rows(preview.id));
      expect(rows.get(1)).toMatchObject({
        status: 'problem',
        issue: 'identified_copies',
        owned: 3,
        delta: 0,
      });
      expect(rows.get(1)?.message).toMatch(/2 of these are individually identified copies/);
      expect(preview.summary).toMatchObject({ problem: 1, new: 1, delta: 2 });

      await api.commit(preview.id);
      expect((await api.lot(rod.id)).quantity).toBe(3);
      expect((await api.collection()).collection.cards).toBe(5);
    });
  });

  describe('a lot that would be past the most a lot holds', () => {
    it('is a problem on the line, by one line or by lines that add up', async () => {
      const { api } = await account();
      const rod = await api.add({
        printingId: printing('Null Rod', 'wth', '154'),
        finish: 'nonfoil',
        quantity: 100_000,
      });
      const preview = await api.preview({
        text: [
          '1 Null Rod (WTH) 154',
          '60000 Séance (DKA) 20',
          '60000 Séance (DKA) 20',
          '100000 Oko, Thief of Crowns (ELD) 197',
        ].join('\n'),
      });
      const rows = byLine(await api.rows(preview.id));
      expect([1, 2, 3, 4].map((line) => [rows.get(line)?.status, rows.get(line)?.issue])).toEqual([
        ['problem', 'lot_full'],
        ['problem', 'lot_full'],
        ['problem', 'lot_full'],
        ['new', null],
      ]);
      expect(rows.get(1)?.message).toBe('A lot holds at most 100000 cards; this would make 100001');
      await api.commit(preview.id);
      expect((await api.lot(rod.id)).quantity).toBe(100_000);
      expect((await api.collection()).collection.cards).toBe(200_000);
    });

    it('does not fail the preview of a file whose quantities add up past any number', async () => {
      const { api } = await account();
      const preview = await api.preview({
        text: Array.from({ length: 3000 }, () => '100000 Null Rod (WTH) 154').join('\n'),
      });
      expect(preview.summary).toMatchObject({ lines: 3000, problem: 3000, delta: 0 });
    });
  });

  describe('a file with a quote that is never closed', () => {
    it('has that line reported and every other line classified', async () => {
      const { api } = await account();
      const preview = await api.preview({
        text: [
          'Name,Set code,Collector number,Foil,Quantity,Condition,Language',
          'Null Rod,WTH,154,normal,3,near_mint,en',
          '"Oko, Thief of Crowns,ELD,197,normal,2,near_mint,en',
          'Force of Will,ALL,28,normal,1,near_mint,en',
          'Séance,DKA,20,normal,2,near_mint,en',
        ].join('\n'),
      });
      expect(preview.summary).toMatchObject({ lines: 4, new: 3, problem: 1, delta: 6 });
      const rows = byLine(await api.rows(preview.id));
      expect(rows.get(3)).toMatchObject({
        status: 'problem',
        issue: 'unreadable',
        text: '"Oko, Thief of Crowns,ELD,197,normal,2,near_mint,en',
      });
      expect(rows.get(5)).toMatchObject({ status: 'new', card: { name: 'Séance' }, quantity: 2 });
    });
  });

  describe('a card list written to be slow to read', () => {
    it('is previewed as promptly as any other', async () => {
      const { api } = await account();
      const started = Date.now();
      const preview = await api.preview({
        text: `2 Null Rod (WTH) 154\n1 a${'  #'.repeat(60)}x#\n1 a${' '.repeat(200_000)}b`,
        format: 'text',
      });
      expect(Date.now() - started).toBeLessThan(5000);
      expect(preview.summary).toMatchObject({ lines: 3, new: 1, problem: 2 });
    });
  });

  // -------------------------------------------------------------------------
  // A file the size of a real collection
  // -------------------------------------------------------------------------
  describe('a large export', () => {
    it('of more than 200 lines previews, commits, undoes and re-imports', async () => {
      const { api, id } = await account();
      // Every paper printing in the sample, in every finish it exists in,
      // written as ManaBox writes it. Force of Will alone is 16 printings.
      const header =
        'Name,Set code,Set name,Collector number,Foil,Rarity,Quantity,ManaBox ID,Scryfall ID,Purchase price,Misprint,Altered,Condition,Language,Purchase price currency';
      const lines: string[] = [];
      let expected = 0;
      for (const card of cards as (SampleCard & { digital: boolean; finishes: string[] })[]) {
        if (card.digital) continue;
        for (const finish of card.finishes) {
          const quantity = (lines.length % 4) + 1;
          expected += quantity;
          lines.push(
            [
              `"${card.name}"`,
              card.set.toUpperCase(),
              '"-"',
              card.collector_number,
              finish === 'nonfoil' ? 'normal' : finish,
              'rare',
              quantity,
              lines.length + 1,
              card.id,
              '1.0',
              'false',
              'false',
              'near_mint',
              card.lang,
              'USD',
            ].join(','),
          );
        }
      }
      expect(lines.length).toBeGreaterThan(200);
      const text = [header, ...lines].join('\n');

      const preview = await api.preview({ text, filename: 'everything.csv' });
      expect(preview.summary).toMatchObject({
        lines: lines.length,
        new: lines.length,
        merge: 0,
        combined: 0,
        needsPrinting: 0,
        problem: 0,
        delta: expected,
        lotsChanged: lines.length,
      });
      expect(await api.rows(preview.id)).toHaveLength(lines.length);

      const committed = await api.commit(preview.id);
      const collection = await api.collection();
      expect(collection.collection.cards).toBe(expected);
      expect(collection.collection.printings).toBe(lines.length);
      expect(committed.summary.skipped).toBe(0);
      const force = (await api.collection('q=force%20of%20will')).cards[0];
      expect(new Set(force?.lots.map((lot) => lot.printing.printingId)).size).toBe(16);
      expect(await unbalancedLots(id)).toBe(0);

      // Again, set to match: nothing to do.
      const again = await api.preview({ text, mode: 'set' });
      expect(again.summary).toMatchObject({ unchanged: lines.length, delta: 0, lotsChanged: 0 });
      await api.call('DELETE', `/imports/${again.id}`, undefined, 204);

      await api.undo(committed.id);
      expect((await api.collection()).collection.cards).toBe(0);
      expect(await unbalancedLots(id)).toBe(0);
    });
  });

  // -------------------------------------------------------------------------
  // Files that cannot be read, and previews that are thrown away
  // -------------------------------------------------------------------------
  describe('a file that cannot be read at all', () => {
    let api: Api;

    beforeAll(async () => {
      ({ api } = await account());
    });

    it('is refused with a reason a person can act on', async () => {
      expect(await api.fails('POST', '/imports', { text: '  \n ' }, 400)).toMatchObject({
        code: 'import_empty',
      });
      expect(await api.fails('POST', '/imports', { text: 'just some words' }, 400)).toMatchObject({
        code: 'import_no_cards',
      });
      const columns = await api.fails(
        'POST',
        '/imports',
        { text: 'Card,Qty,Printing\nBrainstorm,4,ICE' },
        400,
      );
      expect(columns).toMatchObject({
        code: 'import_unrecognised_columns',
        details: { headers: ['Card', 'Qty', 'Printing'] },
      });
      const wrong = await api.fails(
        'POST',
        '/imports',
        { text: '4 Force of Will (ALL) 28', format: 'moxfield' },
        400,
      );
      expect(wrong.code).toBe('import_unrecognised_columns');
    });

    it('is refused when the request itself is not valid', async () => {
      await api.fails('POST', '/imports', {}, 400);
      await api.fails('POST', '/imports', { text: '' }, 400);
      await api.fails('POST', '/imports', { text: '1 Null Rod', mode: 'replace' }, 400);
      await api.fails('POST', '/imports', { text: '1 Null Rod', format: 'archidekt' }, 400);
      await api.fails(
        'POST',
        '/imports',
        { text: '1 Null Rod', locationId: '00000000-0000-4000-8000-000000000000' },
        404,
      );
    });

    it('is refused when it is larger than an import may be', async () => {
      // More text than one import holds.
      const long = await api.client.request('POST', '/imports', {
        text: '1 Null Rod (WTH) 154\n'.repeat(420_000),
      });
      expect(long.statusCode).toBe(400);
      // More than the request that carries one may be.
      const huge = await api.client.request('POST', '/imports', {
        text: '1 Null Rod (WTH) 154\n'.repeat(620_000),
      });
      expect(huge.statusCode).toBe(413);
    });

    it('is accepted at the size one import may be, quotes and all', async () => {
      // A Moxfield export, every field quoted: as JSON it is a quarter larger
      // than the text, which the request limit has to leave room for.
      const header =
        '"Count","Tradelist Count","Name","Edition","Condition","Language","Foil","Tags","Last Modified","Collector Number","Alter","Proxy","Purchase Price"';
      const line =
        '"1","1","Null Rod","wth","Near Mint","English","","","2026-02-02 03:43:11.113000","154","False","False",""';
      const text = [header, ...Array.from({ length: 24_000 }, () => line)].join('\n');
      const preview = await api.preview({ text });
      expect(preview.summary).toMatchObject({ lines: 24_000, new: 1, combined: 23_999 });
      await api.call('DELETE', `/imports/${preview.id}`, undefined, 204);
    });

    it('leaves nothing behind', async () => {
      expect(await api.call('GET', '/imports?previews=true')).toEqual({ imports: [] });
    });

    it('does not make the ordinary request limit any larger', async () => {
      const response = await api.client.request('POST', '/locations', {
        name: 'x'.repeat(70_000),
      });
      expect(response.statusCode).toBe(413);
    });
  });

  // -------------------------------------------------------------------------
  // Where the file says the cards are
  // -------------------------------------------------------------------------
  describe('a file that names the location of its cards', () => {
    const HEADER =
      'Binder Name,Binder Type,Name,Set code,Collector number,Foil,Quantity,Condition,Language';
    const row = (binder: string, name: string, set: string, number: string, quantity = 1) =>
      `${binder},binder,${name},${set},${number},normal,${quantity},near_mint,en`;
    const csv = (...lines: string[]) => [HEADER, ...lines].join('\n');
    const inLocations = async (api: Api) =>
      Object.fromEntries(
        (await api.locations()).map((location) => [location.name, location.cards] as const),
      );

    it('puts each line in the location it names, making the ones that do not exist', async () => {
      const { api } = await account();
      const preview = await api.preview({
        text: csv(
          row('Legacy staples', 'Force of Will', 'ALL', '28', 2),
          row('Trade binder', 'Force of Will', 'EMA', '49'),
          row('Bulk box', 'Null Rod', 'WTH', '154', 3),
          ',,Stony Silence,MM3,25,normal,1,near_mint,en',
        ),
      });
      expect(preview.locations.toCreate).toEqual(['Legacy staples', 'Trade binder', 'Bulk box']);
      const rows = byLine(await api.rows(preview.id));
      expect(rows.get(2)?.destination).toEqual({
        id: null,
        name: 'Legacy staples',
        fromFile: true,
        willCreate: true,
      });
      // A line with no location follows the import's own choice: nowhere here.
      expect(rows.get(5)?.destination).toEqual({
        id: null,
        name: null,
        fromFile: false,
        willCreate: false,
      });
      expect(rows.get(2)?.file.location).toBe('Legacy staples');
      // Previewing makes nothing.
      expect(await api.locations()).toEqual([]);

      const committed = await api.commit(preview.id);
      expect(committed.locations.created.map((location) => location.name)).toEqual([
        'Legacy staples',
        'Trade binder',
        'Bulk box',
      ]);
      expect(await inLocations(api)).toEqual({
        'Legacy staples': 2,
        'Trade binder': 1,
        'Bulk box': 3,
      });
      const locations = await api.locations();
      expect(locations.every((location) => location.kind === 'binder')).toBe(true);
      const lots = (await api.collection('group=printing')).lots;
      expect(lots.find((lot) => lot.printing.name === 'Stony Silence')?.location).toBeNull();
      expect(lots.find((lot) => lot.printing.name === 'Null Rod')?.location?.name).toBe('Bulk box');
    });

    it('keeps two lines of the same card in different binders as separate lots', async () => {
      const { api, id } = await account();
      const preview = await api.preview({
        text: csv(
          row('Legacy staples', 'Force of Will', 'ALL', '28', 2),
          row('Trade binder', 'Force of Will', 'ALL', '28', 1),
          row('Legacy staples', 'Force of Will', 'ALL', '28', 1),
        ),
      });
      expect(preview.summary).toMatchObject({ new: 2, combined: 1, cardsAdded: 4, lotsChanged: 2 });
      const rows = byLine(await api.rows(preview.id));
      expect(rows.get(2)).toMatchObject({ effectiveQuantity: 3, combinedInto: null });
      expect(rows.get(3)).toMatchObject({ effectiveQuantity: 1, combinedInto: null });
      // The third line is the first one's, counted there: same card, same binder.
      expect(rows.get(4)).toMatchObject({ combinedInto: 2 });
      await api.commit(preview.id);
      const lots = (await api.collection('group=printing')).lots;
      expect(lots.map((lot) => [lot.location?.name, lot.quantity]).sort()).toEqual([
        ['Legacy staples', 3],
        ['Trade binder', 1],
      ]);
      expect(await unbalancedLots(id)).toBe(0);
    });

    it('reuses a location of that name, ignoring case and the spaces around it', async () => {
      const { api } = await account();
      const existing = await api.addLocation('Trade Binder');
      const preview = await api.preview({
        text: csv(
          row('  trade binder ', 'Null Rod', 'WTH', '154', 2),
          row('TRADE BINDER', 'Stony Silence', 'MM3', '25'),
          row('Other box', 'Force of Will', 'ALL', '28'),
        ),
      });
      expect(preview.locations.toCreate).toEqual(['Other box']);
      const rows = byLine(await api.rows(preview.id));
      expect(rows.get(2)?.destination).toEqual({
        id: existing.id,
        name: 'Trade Binder',
        fromFile: true,
        willCreate: false,
      });
      const committed = await api.commit(preview.id);
      expect(committed.locations.created.map((location) => location.name)).toEqual(['Other box']);
      const locations = await api.locations();
      expect(locations.map((location) => location.name).sort()).toEqual([
        'Other box',
        'Trade Binder',
      ]);
      expect(locations.find((location) => location.id === existing.id)?.cards).toBe(3);
    });

    it('makes one location of names that differ only in case', async () => {
      const { api } = await account();
      const preview = await api.preview({
        text: csv(
          row('Bulk box', 'Null Rod', 'WTH', '154'),
          row('bulk BOX', 'Stony Silence', 'MM3', '25'),
        ),
      });
      expect(preview.locations.toCreate).toEqual(['Bulk box']);
      await api.commit(preview.id);
      expect(await api.locations()).toHaveLength(1);
    });

    it('merges into what is already held in that location, and only there', async () => {
      const { api } = await account();
      const binder = await api.addLocation('Legacy staples');
      await api.add({
        printingId: printing('Force of Will', 'all', '28'),
        finish: 'nonfoil',
        condition: 'NM',
        locationId: binder.id,
        quantity: 4,
      });
      await api.add({
        printingId: printing('Force of Will', 'all', '28'),
        finish: 'nonfoil',
        condition: 'NM',
        quantity: 1,
      });
      const preview = await api.preview({
        text: csv(row('Legacy staples', 'Force of Will', 'ALL', '28', 2)),
      });
      const [only] = await api.rows(preview.id);
      expect(only).toMatchObject({ status: 'merge', owned: 4, delta: 2 });
      await api.commit(preview.id);
      expect((await inLocations(api))['Legacy staples']).toBe(6);
      expect((await api.collection()).collection.cards).toBe(7);
    });

    it('lets "put cards in" decide for lines the file leaves blank', async () => {
      const { api } = await account();
      const unsorted = await api.addLocation('Unsorted');
      const preview = await api.preview({
        text: csv(row('Bulk box', 'Null Rod', 'WTH', '154'), row('', 'Stony Silence', 'MM3', '25')),
        locationId: unsorted.id,
      });
      const rows = byLine(await api.rows(preview.id));
      expect(rows.get(3)?.destination).toEqual({
        id: unsorted.id,
        name: 'Unsorted',
        fromFile: false,
        willCreate: false,
      });
      await api.commit(preview.id);
      expect(await inLocations(api)).toEqual({ Unsorted: 1, 'Bulk box': 1 });
    });

    it('is recognised as a duplicate when the same file is previewed again', async () => {
      const { api } = await account();
      const text = csv(
        row('Legacy staples', 'Force of Will', 'ALL', '28', 2),
        row('Bulk box', 'Null Rod', 'WTH', '154'),
      );
      const first = await api.commit((await api.preview({ text })).id);
      const again = await api.preview({ text });
      expect(again.duplicateOf).toMatchObject({ id: first.id });
      // The locations exist now: nothing is left to create, and the cards are merged.
      expect(again.locations.toCreate).toEqual([]);
      expect(again.summary).toMatchObject({ new: 0, merge: 2 });
      const error = await api.fails('POST', `/imports/${again.id}/commit`, {}, 409);
      expect(error.code).toBe('duplicate_import');
    });

    it('sets quantities location by location, and a repeat of the file changes nothing', async () => {
      const { api } = await account();
      const text = csv(
        row('Legacy staples', 'Force of Will', 'ALL', '28', 2),
        row('Trade binder', 'Force of Will', 'ALL', '28', 1),
      );
      const first = await api.preview({ text, mode: 'set' });
      expect(first.locations.toCreate).toEqual(['Legacy staples', 'Trade binder']);
      expect(first.summary).toMatchObject({ new: 2, delta: 3 });
      await api.commit(first.id);

      const repeat = await api.preview({ text, mode: 'set' });
      expect(repeat.summary).toMatchObject({ unchanged: 2, delta: 0, lotsChanged: 0 });
      expect(repeat.locations.toCreate).toEqual([]);
      const nothing = await api.fails('POST', `/imports/${repeat.id}/commit`, {}, 409);
      expect(nothing.code).toBe('nothing_to_import');

      // A changed file sets each binder to what the file now says of it.
      const changed = await api.preview({
        text: csv(
          row('Legacy staples', 'Force of Will', 'ALL', '28', 1),
          row('Trade binder', 'Force of Will', 'ALL', '28', 4),
        ),
        mode: 'set',
      });
      expect(changed.summary).toMatchObject({ merge: 2, cardsAdded: 3, cardsRemoved: 1, delta: 2 });
      await api.commit(changed.id);
      expect(await inLocations(api)).toEqual({ 'Legacy staples': 1, 'Trade binder': 4 });
    });

    it('never makes or finds a location of another account', async () => {
      const mine = await account();
      const theirs = await account();
      const theirBinder = await theirs.api.addLocation('Legacy staples');
      await theirs.api.add({
        printingId: printing('Null Rod', 'wth', '154'),
        finish: 'nonfoil',
        condition: 'NM',
        locationId: theirBinder.id,
        quantity: 2,
      });

      const preview = await mine.api.preview({
        text: csv(row('Legacy staples', 'Force of Will', 'ALL', '28')),
      });
      // The name exists for someone else, so for this account it is to be made.
      expect(preview.locations.toCreate).toEqual(['Legacy staples']);
      const [line] = await mine.api.rows(preview.id);
      expect(line?.destination).toMatchObject({ id: null, willCreate: true });
      await mine.api.commit(preview.id);

      const myBinder = (await mine.api.locations()).find((l) => l.name === 'Legacy staples');
      expect(myBinder?.id).not.toBe(theirBinder.id);
      expect(myBinder?.cards).toBe(1);
      expect((await theirs.api.locations()).find((l) => l.id === theirBinder.id)?.cards).toBe(2);
      expect(await theirs.api.locations()).toHaveLength(1);
    });

    it('notices at commit that a location it meant to reuse was removed', async () => {
      const { api } = await account();
      const binder = await api.addLocation('Legacy staples');
      const preview = await api.preview({
        text: csv(row('Legacy staples', 'Force of Will', 'ALL', '28')),
      });
      expect(preview.locations.toCreate).toEqual([]);
      await api.call('DELETE', `/locations/${binder.id}`, undefined, 204);
      const error = await api.fails('POST', `/imports/${preview.id}/commit`, {}, 409);
      expect(error.code).toBe('preview_changed');
      expect((await api.collection()).collection.cards).toBe(0);
      const refreshed = await api.import(preview.id);
      expect(refreshed.locations.toCreate).toEqual(['Legacy staples']);
      await api.commit(refreshed.id);
      expect(await inLocations(api)).toEqual({ 'Legacy staples': 1 });
    });

    it('on undo leaves the locations it made in place, empty', async () => {
      const { api, id } = await account();
      const keep = await api.addLocation('Kept');
      const committed = await api.commit(
        (
          await api.preview({
            text: csv(
              row('Legacy staples', 'Force of Will', 'ALL', '28'),
              row('Bulk box', 'Null Rod', 'WTH', '154', 2),
              row('Kept', 'Stony Silence', 'MM3', '25'),
            ),
          })
        ).id,
      );
      expect(committed.locations.created.map((l) => l.name)).toEqual([
        'Legacy staples',
        'Bulk box',
      ]);
      const undone = await api.undo(committed.id);
      expect(undone.locations.created.map((l) => l.name)).toEqual(['Legacy staples', 'Bulk box']);
      expect(await inLocations(api)).toEqual({ Kept: 0, 'Legacy staples': 0, 'Bulk box': 0 });
      expect(await api.locations()).toContainEqual(expect.objectContaining({ id: keep.id }));
      expect((await api.collection()).collection.cards).toBe(0);
      expect(await unbalancedLots(id)).toBe(0);
    });

    it('makes a binder of a ManaBox binder, and any other or unstated type a location of another kind', async () => {
      const { api } = await account();
      const typed = (binder: string, type: string, name: string, set: string, number: string) =>
        `${binder},${type},${name},${set},${number},normal,1,near_mint,en`;
      const committed = await api.commit(
        (
          await api.preview({
            text: csv(
              typed('Trade binder', 'binder', 'Force of Will', 'ALL', '28'),
              typed('Commander', 'deck', 'Null Rod', 'WTH', '154'),
              typed('Wishlist', 'list', 'Stony Silence', 'MM3', '25'),
              typed('Unsaid', '', 'Force of Negation', 'MH1', '52'),
            ),
          })
        ).id,
      );
      expect(committed.locations.created.map((l) => l.name)).toEqual([
        'Trade binder',
        'Commander',
        'Wishlist',
        'Unsaid',
      ]);
      const kinds = Object.fromEntries(
        (await api.locations()).map((location) => [location.name, location.kind] as const),
      );
      expect(kinds).toEqual({
        'Trade binder': 'binder',
        Commander: 'other',
        Wishlist: 'other',
        Unsaid: 'other',
      });
    });

    it('treats a Moxfield export and a card list as having no locations', async () => {
      const { api } = await account();
      const moxfield = await api.preview({ text: await importFixture('moxfield-collection.csv') });
      expect(moxfield.locations.toCreate).toEqual([]);
      const list = await api.preview({ text: '2 Null Rod (WTH) 154' });
      expect(list.locations.toCreate).toEqual([]);
      expect((await api.rows(list.id))[0]?.destination).toMatchObject({
        name: null,
        fromFile: false,
      });
    });

    it('makes no location for a line that is skipped', async () => {
      const { api } = await account();
      const preview = await api.preview({
        text: csv(
          row('Ghost binder', 'Brainstorm', 'MMQ', '61'),
          row('Real binder', 'Null Rod', 'WTH', '154'),
        ),
      });
      expect(preview.locations.toCreate).toEqual(['Real binder']);
      const rows = byLine(await api.rows(preview.id));
      expect(rows.get(2)?.destination).toBeNull();
      await api.commit(preview.id);
      expect((await api.locations()).map((l) => l.name)).toEqual(['Real binder']);
    });
  });

  describe('a preview that is not wanted', () => {
    it('is discarded, lines and all', async () => {
      const { api } = await account();
      const preview = await api.preview({ text: '1 Null Rod (WTH) 154' });
      await api.call('DELETE', `/imports/${preview.id}`, undefined, 204);
      await api.fails('GET', `/imports/${preview.id}`, undefined, 404);
      await api.fails('GET', `/imports/${preview.id}/rows`, undefined, 404);
      await api.fails('POST', `/imports/${preview.id}/commit`, {}, 404);
      await api.fails('DELETE', `/imports/${preview.id}`, undefined, 404);
    });

    it('is cleared away after a week, when the account next previews a file', async () => {
      const { api, id } = await account();
      const stale = await api.preview({ text: '1 Null Rod (WTH) 154' });
      const recent = await api.preview({ text: '2 Null Rod (WTH) 154' });
      const kept = await api.commit((await api.preview({ text: '3 Null Rod (WTH) 154' })).id);
      await t.db.withActor({ userId: id }, (scope) =>
        sql`UPDATE import_batch SET created_at = now() - interval '8 days'
             WHERE id IN (${stale.id}, ${kept.id})`.execute(scope.trx),
      );

      await api.preview({ text: '4 Null Rod (WTH) 154' });
      await api.fails('GET', `/imports/${stale.id}`, undefined, 404);
      expect((await api.import(recent.id)).status).toBe('preview');
      // A committed import is never cleared away, however old.
      expect((await api.import(kept.id)).status).toBe('committed');
    });
  });
});
