import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import pg from 'pg';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import {
  asBulkFile,
  loadSample,
  runSync,
  sampleCards,
  SAMPLE_FILE,
  type SampleCard,
} from './support/catalog.js';
import { createTestDatabase, type TestDatabase } from './support/database.js';

/**
 * Loading real Scryfall card data into the catalog: what is stored, that a
 * repeat load changes nothing, and what happens when Scryfall takes a
 * printing away. Runs the same code path as `arcana catalog load --file`.
 */
describe('catalog load', () => {
  let database: TestDatabase;
  let cards: SampleCard[];
  let dir: string;

  const query = <Row extends pg.QueryResultRow>(text: string, values: unknown[] = []) =>
    database.asOwner(async (client) => (await client.query<Row>(text, values)).rows);

  /** Writes card objects as a bulk file on disk and returns its path. */
  const bulkFile = async (name: string, contents: readonly object[]) => {
    const path = join(dir, name);
    await writeFile(path, asBulkFile(contents));
    return path;
  };

  beforeAll(async () => {
    database = await createTestDatabase();
    cards = await sampleCards();
    dir = await mkdtemp(join(tmpdir(), 'arcana-bulk-'));
  });

  afterAll(async () => {
    await database.drop();
    await rm(dir, { recursive: true, force: true });
  });

  it('loads every card in a real bulk file', async () => {
    const outcome = await loadSample(database);
    expect(outcome).toMatchObject({
      outcome: 'succeeded',
      counts: {
        read: 188,
        skipped: 0,
        printingsAdded: 188,
        printingsChanged: 0,
        printingsWithdrawn: 0,
        printings: 188,
        cardsWithdrawn: 0,
      },
    });
    const [totals] = await query<{ printings: string; cards: string; sets: string }>(`
      SELECT (SELECT count(*) FROM printing) AS printings,
             (SELECT count(*) FROM oracle_card) AS cards,
             (SELECT count(*) FROM card_set) AS sets`);
    expect(Number(totals?.printings)).toBe(188);
    // 28 names in the sample; the reversible Jinnie Fay is the same card as the ordinary one.
    expect(Number(totals?.cards)).toBe(new Set(cards.map((c) => c.oracle_id ?? 'face')).size - 1);
    expect(Number(totals?.sets)).toBe(new Set(cards.map((card) => card.set)).size);
  });

  it('stores one Oracle card with every one of its printings', async () => {
    const rows = await query<{ name: string; printings: string; sets: string; langs: string[] }>(`
      SELECT o.name, count(*) AS printings, count(DISTINCT p.set_code) AS sets,
             array_agg(DISTINCT p.lang ORDER BY p.lang) AS langs
        FROM oracle_card o JOIN printing p USING (oracle_id)
       WHERE o.name = 'Force of Will'
       GROUP BY o.oracle_id`);
    expect(rows).toHaveLength(1);
    expect(Number(rows[0]?.printings)).toBe(20);
    expect(Number(rows[0]?.sets)).toBeGreaterThan(10);
    expect(rows[0]?.langs).toEqual(['en', 'ja']);
  });

  it('stores finishes, collector numbers and prices as Scryfall gives them', async () => {
    const etched = await query<{ finishes: string[] }>(
      "SELECT finishes FROM printing WHERE 'etched' = ANY(finishes) LIMIT 1",
    );
    expect(etched[0]?.finishes).toContain('etched');

    const numbers = await query<{ collector_number: string }>(
      "SELECT collector_number FROM printing WHERE collector_number !~ '^[0-9]+$'",
    );
    expect(numbers.map((row) => row.collector_number)).toEqual(
      expect.arrayContaining(['97★', '12a', 'B5']),
    );

    const source = cards.find((card) => card.name === 'Force of Will' && card.set === 'all');
    const [stored] = await query<{ price_usd: string }>(
      'SELECT price_usd FROM printing WHERE printing_id = $1',
      [source?.id],
    );
    expect(stored?.price_usd).toBe((source?.prices as { usd: string }).usd);
  });

  it('attaches a reversible card to the Oracle card its faces name, without overwriting it', async () => {
    const rows = await query<{ name: string; layout: string; printings: string }>(`
      SELECT o.name, o.layout, count(*) AS printings
        FROM oracle_card o JOIN printing p USING (oracle_id)
       WHERE o.name_search = 'jinnie fay jetmirs second'
       GROUP BY o.oracle_id`);
    expect(rows).toEqual([
      { name: "Jinnie Fay, Jetmir's Second", layout: 'normal', printings: '7' },
    ]);
  });

  it('keeps one legality per card, the strictest any printing reports', async () => {
    const lotus = cards.filter((card) => card.name === 'Black Lotus');
    const oldSchool = new Set(
      lotus.map((card) => (card.legalities as Record<string, string>).oldschool),
    );
    // The sample really does disagree with itself, which is the point.
    expect([...oldSchool].sort()).toEqual(['not_legal', 'restricted']);

    const [stored] = await query<{ legalities: Record<string, string> }>(
      "SELECT legalities FROM oracle_card WHERE name = 'Black Lotus'",
    );
    expect(stored?.legalities).toMatchObject({
      oldschool: 'restricted',
      vintage: 'restricted',
      legacy: 'banned',
      commander: 'banned',
      standard: 'not_legal',
    });
    const [oko] = await query<{ legalities: Record<string, string> }>(
      "SELECT legalities FROM oracle_card WHERE name = 'Oko, Thief of Crowns'",
    );
    expect(oko?.legalities).toMatchObject({ legacy: 'banned', vintage: 'legal' });
  });

  it('marks tokens, emblems and art cards as extras', async () => {
    const rows = await query<{ layout: string }>(
      'SELECT DISTINCT layout FROM oracle_card WHERE extra ORDER BY 1',
    );
    expect(rows.map((row) => row.layout)).toEqual(['art_series', 'emblem', 'token']);
  });

  it('dates each set by its earliest printing', async () => {
    const [alliances] = await query<{ name: string; released_at: string }>(
      "SELECT name, released_at::text FROM card_set WHERE set_code = 'all'",
    );
    expect(alliances).toEqual({ name: 'Alliances', released_at: '1996-06-10' });
  });

  it('records the run', async () => {
    const [run] = await query<{
      trigger: string;
      status: string;
      source: string;
      bulk_updated_at: Date | null;
      finished: boolean;
      counts: Record<string, number>;
    }>(`SELECT trigger, status, source, bulk_updated_at, finished_at IS NOT NULL AS finished, counts
          FROM catalog_sync ORDER BY id DESC LIMIT 1`);
    expect(run).toMatchObject({
      trigger: 'cli',
      status: 'succeeded',
      source: 'default-cards-sample.jsonl.gz',
      finished: true,
    });
    expect(run?.bulk_updated_at).toBeInstanceOf(Date);
    expect(run?.counts).toMatchObject({ read: 188, printings: 188 });
  });

  it('writes nothing when the same file is loaded again', async () => {
    const before = await query<{ printing_id: string; updated_at: Date }>(
      'SELECT printing_id, updated_at FROM printing ORDER BY printing_id',
    );
    const outcome = await loadSample(database);
    expect(outcome).toMatchObject({
      counts: {
        read: 188,
        setsAdded: 0,
        cardsAdded: 0,
        cardsChanged: 0,
        printingsAdded: 0,
        printingsChanged: 0,
        printingsWithdrawn: 0,
        cardsWithdrawn: 0,
      },
    });
    const after = await query<{ printing_id: string; updated_at: Date }>(
      'SELECT printing_id, updated_at FROM printing ORDER BY printing_id',
    );
    expect(after).toEqual(before);
  });

  it('gives the same result whatever order the printings come in', async () => {
    const snapshot = () =>
      query(
        `SELECT oracle_id, name, layout, legalities, faces FROM oracle_card ORDER BY oracle_id`,
      );
    const before = await snapshot();
    const outcome = await runSync(database, {
      kind: 'cli',
      file: await bulkFile('reversed.jsonl.gz', [...cards].reverse()),
    });
    expect(outcome).toMatchObject({ outcome: 'succeeded', counts: { cardsChanged: 0 } });
    expect(await snapshot()).toEqual(before);
  });

  it('picks up a change to a card, and to a price', async () => {
    const target = cards.find((card) => card.name === 'Null Rod');
    const changed = cards.map((card) =>
      card.name === 'Null Rod'
        ? {
            ...card,
            oracle_text: 'Changed for the test.',
            prices: { ...(card.prices as object), usd: card.id === target?.id ? '1234.56' : null },
          }
        : card,
    );
    const outcome = await runSync(database, {
      kind: 'cli',
      file: await bulkFile('changed.jsonl.gz', changed),
    });
    expect(outcome).toMatchObject({
      outcome: 'succeeded',
      counts: { cardsChanged: 1, cardsAdded: 0, printingsChanged: 2, printingsAdded: 0 },
    });
    const [card] = await query<{ oracle_text: string }>(
      "SELECT oracle_text FROM oracle_card WHERE name = 'Null Rod'",
    );
    expect(card?.oracle_text).toBe('Changed for the test.');
    const [printing] = await query<{ price_usd: string }>(
      'SELECT price_usd FROM printing WHERE printing_id = $1',
      [target?.id],
    );
    expect(printing?.price_usd).toBe('1234.56');
    await loadSample(database);
  });

  describe('when Scryfall withdraws a printing', () => {
    let gone: SampleCard;
    let onlyPrinting: SampleCard;

    beforeAll(() => {
      const force = cards.find((card) => card.name === 'Force of Will' && card.set === 'all');
      const flip = cards.find((card) => card.layout === 'flip');
      if (!force || !flip) throw new Error('sample is missing a card this test needs');
      gone = force;
      onlyPrinting = flip;
    });

    it('marks it withdrawn and keeps the row', async () => {
      const remaining = cards.filter((c) => c.id !== gone.id && c.id !== onlyPrinting.id);
      const outcome = await runSync(database, {
        kind: 'cli',
        file: await bulkFile('withdrawn.jsonl.gz', remaining),
      });
      expect(outcome).toMatchObject({
        outcome: 'succeeded',
        counts: { printingsWithdrawn: 2, cardsWithdrawn: 1, printings: 186 },
      });

      const printings = await query<{ printing_id: string; withdrawn: boolean }>(
        `SELECT printing_id, withdrawn_at IS NOT NULL AS withdrawn FROM printing
          WHERE printing_id = ANY($1::uuid[])`,
        [[gone.id, onlyPrinting.id]],
      );
      expect(printings).toHaveLength(2);
      expect(printings.every((row) => row.withdrawn)).toBe(true);

      // Force of Will has 19 printings left, so the card stays. The flip card
      // had one, so the card goes with it.
      const oracle = await query<{ name: string; withdrawn: boolean }>(
        `SELECT name, withdrawn_at IS NOT NULL AS withdrawn FROM oracle_card
          WHERE oracle_id = ANY($1::uuid[]) ORDER BY name`,
        [[gone.oracle_id, onlyPrinting.oracle_id]],
      );
      expect(oracle).toEqual([
        { name: 'Akki Lavarunner // Tok-Tok, Volcano Born', withdrawn: true },
        { name: 'Force of Will', withdrawn: false },
      ]);
    });

    it('brings it back when it reappears', async () => {
      const outcome = await loadSample(database);
      expect(outcome).toMatchObject({ counts: { printingsChanged: 2, cardsChanged: 1 } });
      const [left] = await query<{ n: string }>(
        `SELECT (SELECT count(*) FROM printing WHERE withdrawn_at IS NOT NULL)
              + (SELECT count(*) FROM oracle_card WHERE withdrawn_at IS NOT NULL) AS n`,
      );
      expect(Number(left?.n)).toBe(0);
    });
  });

  describe('a file that should not be trusted', () => {
    const liveAndWithdrawn = async () => {
      const [row] = await query<{ live: string; withdrawn: string }>(`
        SELECT count(*) FILTER (WHERE withdrawn_at IS NULL) AS live,
               count(*) FILTER (WHERE withdrawn_at IS NOT NULL) AS withdrawn FROM printing`);
      return { live: Number(row?.live), withdrawn: Number(row?.withdrawn) };
    };
    const lastRun = async () =>
      (
        await query<{ status: string; error: string | null }>(
          'SELECT status, error FROM catalog_sync ORDER BY id DESC LIMIT 1',
        )
      )[0];

    it('is refused when it holds fewer printings than the catalog, and withdraws nothing', async () => {
      // A plain file that stops at the end of a line reads without error, so
      // only its size gives it away. Four fifths of the catalog is not enough.
      const path = join(dir, 'partial.jsonl');
      await writeFile(
        path,
        cards
          .slice(0, 150)
          .map((card) => `${JSON.stringify(card)}\n`)
          .join(''),
      );
      const outcome = await runSync(database, { kind: 'cli', file: path });
      expect(outcome.outcome).toBe('failed');
      expect((await lastRun())?.error).toMatch(/has 150 printings and the catalog already has 188/);
      expect(await liveAndWithdrawn()).toEqual({ live: 188, withdrawn: 0 });
    });

    it('keeps, and does not withdraw, a printing whose object it can no longer read', async () => {
      const target = cards.find((card) => card.name === 'Stony Silence');
      const changed = cards.map((card) => {
        if (card.id !== target?.id) return card;
        // As if Scryfall changed a field this version does not understand.
        const { border_color: _removed, ...rest } = card;
        return { ...rest, name: 'Renamed' };
      });
      const outcome = await runSync(database, {
        kind: 'cli',
        file: await bulkFile('unreadable.jsonl.gz', changed),
      });
      expect(outcome).toMatchObject({
        outcome: 'succeeded',
        counts: { read: 188, skipped: 1, printingsWithdrawn: 0, printings: 188 },
      });
      const [kept] = await query<{ name: string; withdrawn: boolean }>(
        `SELECT o.name, p.withdrawn_at IS NOT NULL AS withdrawn
           FROM printing p JOIN oracle_card o USING (oracle_id) WHERE p.printing_id = $1`,
        [target?.id],
      );
      expect(kept).toEqual({ name: 'Stony Silence', withdrawn: false });
    });

    it('is refused when it is cut short', async () => {
      const whole = asBulkFile(cards);
      const path = join(dir, 'truncated.jsonl.gz');
      await writeFile(path, whole.subarray(0, Math.floor(whole.length * 0.9)));
      const outcome = await runSync(database, { kind: 'cli', file: path });
      expect(outcome.outcome).toBe('failed');
      expect((await lastRun())?.error).toMatch(/unexpected end of file/);
      expect(await liveAndWithdrawn()).toEqual({ live: 188, withdrawn: 0 });
    });

    it('is refused when it is not card data', async () => {
      const rulings = Array.from({ length: 50 }, (_, index) => ({
        object: 'ruling',
        oracle_id: '00000000-0000-4000-8000-000000000000',
        comment: `Ruling ${index}`,
      }));
      const outcome = await runSync(database, {
        kind: 'cli',
        file: await bulkFile('rulings.jsonl.gz', rulings),
      });
      expect(outcome.outcome).toBe('failed');
      expect((await lastRun())?.error).toMatch(/50 of 50 card objects could not be read/);
      expect(await liveAndWithdrawn()).toEqual({ live: 188, withdrawn: 0 });
    });

    it('is refused when it is empty, or missing', async () => {
      const empty = await runSync(database, {
        kind: 'cli',
        file: await bulkFile('empty.jsonl.gz', []),
      });
      expect(empty.outcome).toBe('failed');
      expect((await lastRun())?.error).toMatch(/no card objects/);

      const missing = await runSync(database, { kind: 'cli', file: join(dir, 'nope.jsonl.gz') });
      expect(missing.outcome).toBe('failed');
      expect((await lastRun())?.error).toMatch(/ENOENT/);
    });

    it('skips the odd unusable object in an otherwise good file', async () => {
      const outcome = await runSync(database, {
        kind: 'cli',
        file: await bulkFile('one-bad.jsonl.gz', [...cards, { object: 'card', name: 'No id' }]),
      });
      expect(outcome).toMatchObject({
        outcome: 'succeeded',
        counts: { read: 189, skipped: 1, printings: 188 },
      });
    });
  });

  describe('one sync at a time', () => {
    it('steps aside while another process holds the sync lock', async () => {
      const other = new pg.Client({ connectionString: database.url });
      await other.connect();
      try {
        await other.query('SELECT pg_advisory_lock(4117230002)');
        expect(await runSync(database, { kind: 'cli', file: SAMPLE_FILE })).toEqual({
          outcome: 'busy',
        });
      } finally {
        await other.end();
      }
    });

    it('closes a run that a stopped process left open, then carries on', async () => {
      const [stale] = await query<{ id: string }>(
        `INSERT INTO catalog_sync (trigger, status, started_at)
         VALUES ('schedule', 'running', now() - interval '3 hours') RETURNING id`,
      );
      const outcome = await loadSample(database);
      expect(outcome.outcome).toBe('succeeded');
      const [closed] = await query<{ status: string; error: string; finished: boolean }>(
        'SELECT status, error, finished_at IS NOT NULL AS finished FROM catalog_sync WHERE id = $1',
        [stale?.id],
      );
      expect(closed).toMatchObject({ status: 'failed', finished: true });
      expect(closed?.error).toMatch(/^Interrupted/);
    });
  });
});
