import { sql } from 'kysely';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { Actor, ActorScope } from '../src/db/runtime.js';
import {
  addDeckCard,
  createDeck,
  getDeck,
  importDeckText,
  setDeckCard,
} from '../src/decks/decks.js';
import { compareVersions, restoreRevision, saveRevision } from '../src/decks/revisions.js';
import { EMPTY_LIST_HASH } from '../src/decks/store.js';
import { startTestApp, type TestApp } from './support/app.js';
import { loadSample, sampleCards } from './support/catalog.js';
import { cardFinder } from './support/decks.js';
import { printingFinder } from './support/inventory.js';

/**
 * What the database itself guarantees about deck revisions, whatever the
 * application does. These tests never go through HTTP: they write raw SQL as
 * the application role, the way a mistake in application code would.
 *
 * The guarantee is that a revision, once made, holds the list it was made
 * with for good: no row of it changed, removed or added, and nothing about
 * the revision changed but its name and its note.
 */
describe('deck revision invariants', () => {
  let t: TestApp;
  let alice: Actor;
  let bob: Actor;
  let forceOfWill: string;
  let nullRod: string;
  let dandan: string;
  let alliances: string;
  let eternalMasters: string;

  const asAlice = <T>(fn: (scope: ActorScope) => Promise<T>) => t.db.withActor(alice, fn);
  const asBob = <T>(fn: (scope: ActorScope) => Promise<T>) => t.db.withActor(bob, fn);

  /** A deck of Alice's with one saved revision: 4 Force of Will (Alliances), 2 Null Rod in the sideboard. */
  const newDeck = (name: string, actor: Actor = alice) =>
    t.db.withActor(actor, async (scope) => {
      const deck = await createDeck(scope, { name, format: 'legacy' });
      await importDeckText(scope, deck.id, {
        text: '4 Force of Will (ALL) 28\n\n2 Null Rod',
        mode: 'add',
      });
      const { revision } = await saveRevision(scope, deck.id, {});
      return { deckId: deck.id, revisionId: revision.id };
    });

  interface Stored {
    revision: Record<string, unknown>[];
    entries: Record<string, unknown>[];
  }
  /** A revision exactly as the database holds it. */
  const stored = (revisionId: string, actor: Actor = alice): Promise<Stored> =>
    t.db.withActor(actor, async (scope) => ({
      revision: (
        await sql<Record<string, unknown>>`
          SELECT * FROM deck_revision WHERE id = ${revisionId}`.execute(scope.trx)
      ).rows,
      entries: (
        await sql<Record<string, unknown>>`
          SELECT * FROM deck_revision_entry WHERE revision_id = ${revisionId} ORDER BY id`.execute(
          scope.trx,
        )
      ).rows,
    }));

  beforeAll(async () => {
    t = await startTestApp();
    await loadSample(t.database);
    const sample = await sampleCards();
    const card = cardFinder(sample);
    const printing = printingFinder(sample);
    forceOfWill = card('Force of Will');
    nullRod = card('Null Rod');
    dandan = card('Dandân');
    alliances = printing('Force of Will', 'all', '28');
    eternalMasters = printing('Force of Will', 'ema', '49');
    alice = { userId: (await t.createUser('alice')).id };
    bob = { userId: (await t.createUser('bob')).id };
  });

  afterAll(async () => {
    await t.close();
  });

  describe('the application role', () => {
    it('cannot change or delete a row of a revision’s list', async () => {
      const { revisionId } = await newDeck('Rows');
      const before = await stored(revisionId);
      expect(before.entries).toHaveLength(2);
      for (const statement of [
        sql`UPDATE deck_revision_entry SET quantity = 1 WHERE revision_id = ${revisionId}`,
        sql`UPDATE deck_revision_entry SET printing_id = ${eternalMasters} WHERE revision_id = ${revisionId}`,
        sql`UPDATE deck_revision_entry SET zone = 'side' WHERE revision_id = ${revisionId}`,
        sql`DELETE FROM deck_revision_entry WHERE revision_id = ${revisionId}`,
        sql`TRUNCATE deck_revision_entry`,
      ]) {
        await expect(asAlice((scope) => statement.execute(scope.trx))).rejects.toThrow(
          /permission denied/,
        );
      }
      expect(await stored(revisionId)).toEqual(before);
    });

    it('cannot delete a revision, or change anything about one but its name and note', async () => {
      const { revisionId, deckId } = await newDeck('Columns');
      const other = await newDeck('Columns, another deck');
      const before = await stored(revisionId);
      for (const statement of [
        sql`DELETE FROM deck_revision WHERE id = ${revisionId}`,
        sql`UPDATE deck_revision SET content_hash = ${EMPTY_LIST_HASH} WHERE id = ${revisionId}`,
        sql`UPDATE deck_revision SET main_count = 0, side_count = 0 WHERE id = ${revisionId}`,
        sql`UPDATE deck_revision SET number = 9 WHERE id = ${revisionId}`,
        sql`UPDATE deck_revision SET kind = 'auto' WHERE id = ${revisionId}`,
        sql`UPDATE deck_revision SET created_at = now() - interval '1 year' WHERE id = ${revisionId}`,
        sql`UPDATE deck_revision SET deck_id = ${other.deckId} WHERE id = ${revisionId}`,
        sql`UPDATE deck_revision SET parent_id = ${other.revisionId} WHERE id = ${revisionId}`,
        sql`UPDATE deck_revision SET owner_id = ${bob.userId} WHERE id = ${revisionId}`,
        sql`TRUNCATE deck_revision CASCADE`,
      ]) {
        await expect(asAlice((scope) => statement.execute(scope.trx))).rejects.toThrow(
          /permission denied/,
        );
      }
      expect(await stored(revisionId)).toEqual(before);

      await asAlice((scope) =>
        sql`UPDATE deck_revision SET name = 'Named later', note = 'A note'
             WHERE id = ${revisionId}`.execute(scope.trx),
      );
      const after = await stored(revisionId);
      expect(after.revision[0]).toEqual({
        ...before.revision[0],
        name: 'Named later',
        note: 'A note',
      });
      expect(after.entries).toEqual(before.entries);
      expect(deckId).not.toBe(other.deckId);
    });
  });

  describe('a revision holds the list it was saved with', () => {
    it('refuses a row added to an old revision', async () => {
      const { revisionId } = await newDeck('Added later');
      const before = await stored(revisionId);
      await expect(
        asAlice((scope) =>
          sql`INSERT INTO deck_revision_entry (owner_id, revision_id, zone, oracle_id, quantity)
              VALUES (${alice.userId}, ${revisionId}, 'main', ${dandan}, 4)`.execute(scope.trx),
        ),
      ).rejects.toThrow(/does not hold the list it was saved with/);
      expect(await stored(revisionId)).toEqual(before);
    });

    it('refuses a row added in the same transaction as an innocent change', async () => {
      const { revisionId, deckId } = await newDeck('Added among other work');
      const before = await stored(revisionId);
      await expect(
        asAlice(async (scope) => {
          await addDeckCard(scope, deckId, { oracleId: dandan, zone: 'main', quantity: 1 });
          await sql`
            INSERT INTO deck_revision_entry (owner_id, revision_id, zone, oracle_id, quantity)
            VALUES (${alice.userId}, ${revisionId}, 'side', ${dandan}, 1)`.execute(scope.trx);
        }),
      ).rejects.toThrow(/does not hold the list it was saved with/);
      expect(await stored(revisionId)).toEqual(before);
    });

    /** Writes a revision by hand for a deck, with whatever hash and counts it is told. */
    const writeRevision = (
      deckId: string,
      values: { hash: string; main: number; side: number; rows: number },
    ) =>
      asAlice(async (scope) => {
        const inserted = await sql<{ id: string }>`
          INSERT INTO deck_revision
                 (owner_id, deck_id, number, parent_id, kind, content_hash, main_count, side_count)
          SELECT d.owner_id, d.id, d.revision_count + 1, d.head_revision_id, 'saved',
                 ${values.hash}, ${values.main}, ${values.side}
            FROM deck d WHERE d.id = ${deckId}
          RETURNING id`.execute(scope.trx);
        const id = inserted.rows[0]?.id ?? '';
        await sql`
          INSERT INTO deck_revision_entry (owner_id, revision_id, zone, oracle_id, printing_id, quantity)
          SELECT e.owner_id, ${id}::uuid, e.zone, e.oracle_id, e.printing_id, e.quantity
            FROM deck_entry e WHERE e.deck_id = ${deckId}
           ORDER BY e.id LIMIT ${values.rows}`.execute(scope.trx);
        return id;
      });
    const listHash = async (deckId: string) =>
      (
        await asAlice((scope) =>
          sql<{ hash: string }>`SELECT deck_list_hash(${deckId}) AS hash`.execute(scope.trx),
        )
      ).rows[0]?.hash ?? '';

    it('refuses a revision whose hash is not the hash of its list', async () => {
      const { deckId } = await newDeck('Wrong hash');
      await expect(
        writeRevision(deckId, { hash: 'f'.repeat(64), main: 4, side: 2, rows: 2 }),
      ).rejects.toThrow(/does not hold the list it was saved with/);
      await expect(
        writeRevision(deckId, { hash: EMPTY_LIST_HASH, main: 4, side: 2, rows: 2 }),
      ).rejects.toThrow(/does not hold the list it was saved with/);
    });

    it('refuses a revision whose counts are not those of its list', async () => {
      const { deckId } = await newDeck('Wrong counts');
      const hash = await listHash(deckId);
      await expect(writeRevision(deckId, { hash, main: 5, side: 2, rows: 2 })).rejects.toThrow(
        /does not hold the list it was saved with/,
      );
      await expect(writeRevision(deckId, { hash, main: 4, side: 0, rows: 2 })).rejects.toThrow(
        /does not hold the list it was saved with/,
      );
    });

    it('refuses a revision written without all of its list, or with none of it', async () => {
      const { deckId } = await newDeck('Missing rows');
      const hash = await listHash(deckId);
      await expect(writeRevision(deckId, { hash, main: 4, side: 2, rows: 1 })).rejects.toThrow(
        /does not hold the list it was saved with/,
      );
      await expect(writeRevision(deckId, { hash, main: 4, side: 2, rows: 0 })).rejects.toThrow(
        /does not hold the list it was saved with/,
      );
    });

    it('accepts a revision that is exactly its list', async () => {
      const { deckId } = await newDeck('Right');
      const id = await writeRevision(deckId, {
        hash: await listHash(deckId),
        main: 4,
        side: 2,
        rows: 2,
      });
      expect((await stored(id)).entries).toHaveLength(2);
    });
  });

  describe('the hash of a list', () => {
    const hashes = (deckId: string, revisionId: string) =>
      asAlice(async (scope) => {
        const row = await sql<{ list: string; revision: string; stored: string }>`
          SELECT deck_list_hash(${deckId}) AS list,
                 deck_revision_hash(${revisionId}) AS revision,
                 (SELECT content_hash FROM deck_revision WHERE id = ${revisionId}) AS stored`.execute(
          scope.trx,
        );
        const [first] = row.rows;
        if (!first) throw new Error('no hashes');
        return first;
      });

    it('is the same for the working list and the revision taken of it', async () => {
      const { deckId, revisionId } = await newDeck('Hashed');
      const { list, revision, stored: saved } = await hashes(deckId, revisionId);
      expect(list).toMatch(/^[0-9a-f]{64}$/);
      expect(revision).toBe(list);
      expect(saved).toBe(list);
    });

    it('changes with a quantity, with a zone and with nothing but a printing', async () => {
      const { deckId, revisionId } = await newDeck('Hash changes');
      const original = (await hashes(deckId, revisionId)).list;
      const after = async (change: (scope: ActorScope) => Promise<unknown>) => {
        await asAlice(change);
        return (await hashes(deckId, revisionId)).list;
      };
      const seen = new Set([original]);
      for (const change of [
        (scope: ActorScope) => setDeckCard(scope, deckId, forceOfWill, { main: 3 }),
        (scope: ActorScope) => setDeckCard(scope, deckId, forceOfWill, { main: 2, side: 1 }),
        (scope: ActorScope) =>
          setDeckCard(scope, deckId, forceOfWill, { printingId: eternalMasters }),
        (scope: ActorScope) => setDeckCard(scope, deckId, forceOfWill, { printingId: null }),
      ]) {
        const hash = await after(change);
        expect(seen.has(hash)).toBe(false);
        seen.add(hash);
      }
      // Put back as it was, it hashes as it did; the revision never moved.
      const back = await after((scope) =>
        setDeckCard(scope, deckId, forceOfWill, { main: 4, side: 0, printingId: alliances }),
      );
      expect(back).toBe(original);
      expect((await hashes(deckId, revisionId)).revision).toBe(original);
    });

    it('does not depend on the order the rows were written in', async () => {
      const one = await asAlice((scope) =>
        createDeck(scope, { name: 'One way', format: 'legacy' }),
      );
      const other = await asAlice((scope) =>
        createDeck(scope, { name: 'Other way', format: 'legacy' }),
      );
      await asAlice((scope) =>
        importDeckText(scope, one.id, {
          text: '4 Force of Will\n2 Null Rod\n1 Dandân',
          mode: 'add',
        }),
      );
      await asAlice((scope) =>
        importDeckText(scope, other.id, {
          text: '1 Dandân\n2 Null Rod\n4 Force of Will',
          mode: 'add',
        }),
      );
      const hash = async (deckId: string) =>
        (
          await asAlice((scope) =>
            sql<{ hash: string }>`SELECT deck_list_hash(${deckId}) AS hash`.execute(scope.trx),
          )
        ).rows[0]?.hash;
      expect(await hash(one.id)).toBe(await hash(other.id));
    });

    it('of an empty list is the hash of nothing, and so is a list the caller cannot see', async () => {
      const empty = await asAlice((scope) =>
        createDeck(scope, { name: 'Empty', format: 'legacy' }),
      );
      const { deckId, revisionId } = await newDeck('Seen only by its owner');
      const read = (actor: Actor, id: string) =>
        t.db.withActor(actor, async (scope) => {
          const row = await sql<{ list: string; revision: string }>`
            SELECT deck_list_hash(${id}) AS list, deck_revision_hash(${revisionId}) AS revision`.execute(
            scope.trx,
          );
          return row.rows[0];
        });
      expect((await read(alice, empty.id))?.list).toBe(EMPTY_LIST_HASH);
      expect((await read(alice, deckId))?.list).not.toBe(EMPTY_LIST_HASH);
      expect(await read(bob, deckId)).toEqual({ list: EMPTY_LIST_HASH, revision: EMPTY_LIST_HASH });
    });
  });

  describe('a deck’s revisions are its own', () => {
    it('numbers each revision of a deck once', async () => {
      const { deckId } = await newDeck('Numbered');
      await expect(
        asAlice((scope) =>
          sql`INSERT INTO deck_revision
                (owner_id, deck_id, number, kind, content_hash, main_count, side_count)
              VALUES (${alice.userId}, ${deckId}, 1, 'saved', ${EMPTY_LIST_HASH}, 0, 0)`.execute(
            scope.trx,
          ),
        ),
      ).rejects.toThrow(/deck_revision_deck_number_key/);
    });

    it('will not make another deck’s revision, or another account’s, a deck’s latest', async () => {
      const mine = await newDeck('Mine');
      const alsoMine = await newDeck('Also mine');
      const his = await newDeck('His', bob);
      for (const revisionId of [alsoMine.revisionId, his.revisionId]) {
        await expect(
          asAlice((scope) =>
            sql`UPDATE deck SET head_revision_id = ${revisionId} WHERE id = ${mine.deckId}`.execute(
              scope.trx,
            ),
          ),
        ).rejects.toThrow(/deck_head_revision_fkey/);
      }
    });

    it('will not build a revision on another deck’s, or restore another deck’s', async () => {
      const mine = await newDeck('Parent mine');
      const other = await newDeck('Parent other');
      await expect(
        asAlice((scope) =>
          sql`INSERT INTO deck_revision
                (owner_id, deck_id, number, parent_id, kind, content_hash, main_count, side_count)
              VALUES (${alice.userId}, ${mine.deckId}, 2, ${other.revisionId}, 'saved',
                      ${EMPTY_LIST_HASH}, 0, 0)`.execute(scope.trx),
        ),
      ).rejects.toThrow(/deck_revision_parent_fkey/);
      await expect(
        asAlice((scope) =>
          sql`INSERT INTO deck_revision
                (owner_id, deck_id, number, kind, restored_from_id, content_hash,
                 main_count, side_count)
              VALUES (${alice.userId}, ${mine.deckId}, 2, 'restore', ${other.revisionId},
                      ${EMPTY_LIST_HASH}, 0, 0)`.execute(scope.trx),
        ),
      ).rejects.toThrow(/deck_revision_restored_from_fkey/);
    });

    it('wants a restore to say what it restored, and nothing else to', async () => {
      const { deckId, revisionId } = await newDeck('Restore kind');
      const insert = (kind: string, restoredFrom: string | null) =>
        asAlice((scope) =>
          sql`INSERT INTO deck_revision
                (owner_id, deck_id, number, kind, restored_from_id, content_hash,
                 main_count, side_count)
              VALUES (${alice.userId}, ${deckId}, 2, ${kind}, ${restoredFrom}::uuid,
                      ${EMPTY_LIST_HASH}, 0, 0)`.execute(scope.trx),
        );
      await expect(insert('restore', null)).rejects.toThrow(/deck_revision_restore_check/);
      await expect(insert('saved', revisionId)).rejects.toThrow(/deck_revision_restore_check/);
      await expect(insert('edited', null)).rejects.toThrow(/deck_revision_kind_check/);
    });

    it('will not take a row from another account, for a revision or for a list', async () => {
      const mine = await newDeck('Target');
      // In Bob's name: the row would point at a revision that is not his.
      await expect(
        asBob((scope) =>
          sql`INSERT INTO deck_revision_entry (owner_id, revision_id, zone, oracle_id, quantity)
              VALUES (${bob.userId}, ${mine.revisionId}, 'main', ${dandan}, 1)`.execute(scope.trx),
        ),
      ).rejects.toThrow(/deck_revision_entry_revision_fkey/);
      // In Alice's name: row-level security.
      await expect(
        asBob((scope) =>
          sql`INSERT INTO deck_revision_entry (owner_id, revision_id, zone, oracle_id, quantity)
              VALUES (${alice.userId}, ${mine.revisionId}, 'main', ${dandan}, 1)`.execute(
            scope.trx,
          ),
        ),
      ).rejects.toThrow(/row-level security/);
      await expect(
        asBob((scope) =>
          sql`INSERT INTO deck_entry (owner_id, deck_id, zone, oracle_id, quantity)
              VALUES (${bob.userId}, ${mine.deckId}, 'main', ${dandan}, 1)`.execute(scope.trx),
        ),
      ).rejects.toThrow(/deck_entry_deck_fkey/);
    });

    it('keeps a list to the zones and quantities a deck has', async () => {
      const { deckId } = await newDeck('Checks');
      const insert = (zone: string, quantity: number) =>
        asAlice((scope) =>
          sql`INSERT INTO deck_entry (owner_id, deck_id, zone, oracle_id, quantity)
              VALUES (${alice.userId}, ${deckId}, ${zone}, ${dandan}, ${quantity})`.execute(
            scope.trx,
          ),
        );
      await expect(insert('maybe', 1)).rejects.toThrow(/deck_entry_zone_check/);
      await expect(insert('main', 0)).rejects.toThrow(/deck_entry_quantity_check/);
      await expect(insert('main', 1000)).rejects.toThrow(/deck_entry_quantity_check/);
      // One row per card, zone and printing choice.
      await expect(
        asAlice((scope) =>
          sql`INSERT INTO deck_entry (owner_id, deck_id, zone, oracle_id, quantity)
              VALUES (${alice.userId}, ${deckId}, 'side', ${nullRod}, 1)`.execute(scope.trx),
        ),
      ).rejects.toThrow(/deck_entry_key/);
    });

    it('has no way to delete a deck', async () => {
      const { deckId } = await newDeck('Kept');
      await expect(
        asAlice((scope) => sql`DELETE FROM deck WHERE id = ${deckId}`.execute(scope.trx)),
      ).rejects.toThrow(/permission denied/);
    });
  });

  describe('changes to one deck take turns', () => {
    it('makes one revision of one list, however many saves arrive at once', async () => {
      const { deckId } = await newDeck('Saved at once');
      await asAlice((scope) =>
        addDeckCard(scope, deckId, { oracleId: dandan, zone: 'main', quantity: 1 }),
      );
      const saves = await Promise.allSettled(
        Array.from({ length: 6 }, () => asAlice((scope) => saveRevision(scope, deckId, {}))),
      );
      expect(saves.filter((save) => save.status === 'fulfilled')).toHaveLength(1);
      for (const save of saves) {
        if (save.status === 'rejected') expect(save.reason).toMatchObject({ code: 'no_changes' });
      }
      const numbers = await asAlice((scope) =>
        sql<{ number: number }>`
          SELECT number FROM deck_revision WHERE deck_id = ${deckId} ORDER BY number`.execute(
          scope.trx,
        ),
      );
      expect(numbers.rows.map((row) => row.number)).toEqual([1, 2]);
    });

    it('loses no edit and reuses no number when edits, saves and restores arrive together', async () => {
      const { deckId } = await newDeck('Busy');
      const work: ((scope: ActorScope) => Promise<unknown>)[] = [
        ...Array.from(
          { length: 8 },
          () => (scope: ActorScope) =>
            addDeckCard(scope, deckId, { oracleId: dandan, zone: 'main', quantity: 1 }),
        ),
        ...Array.from({ length: 4 }, () => (scope: ActorScope) => saveRevision(scope, deckId, {})),
        ...Array.from(
          { length: 2 },
          () => (scope: ActorScope) => restoreRevision(scope, deckId, 1),
        ),
      ];
      await Promise.allSettled(work.map((step) => asAlice(step)));

      const revisions = await asAlice((scope) =>
        sql<{ number: number; parent: number | null; hash: string; now: string }>`
          SELECT r.number,
                 (SELECT p.number FROM deck_revision p WHERE p.id = r.parent_id) AS parent,
                 r.content_hash AS hash, deck_revision_hash(r.id) AS now
            FROM deck_revision r WHERE r.deck_id = ${deckId} ORDER BY r.number`.execute(scope.trx),
      );
      // Numbered 1, 2, 3 … with no gap and no repeat, each on top of the one before.
      expect(revisions.rows.map((row) => row.number)).toEqual(
        revisions.rows.map((_, index) => index + 1),
      );
      expect(revisions.rows.map((row) => row.parent)).toEqual(
        revisions.rows.map((_, index) => (index === 0 ? null : index)),
      );
      // Every one of them still holds the list it was saved with.
      for (const row of revisions.rows) expect(row.now).toBe(row.hash);
      const deck = await asAlice((scope) =>
        sql<{ revision_count: number; head: number | null }>`
          SELECT d.revision_count,
                 (SELECT h.number FROM deck_revision h WHERE h.id = d.head_revision_id) AS head
            FROM deck d WHERE d.id = ${deckId}`.execute(scope.trx),
      );
      expect(deck.rows[0]).toEqual({
        revision_count: revisions.rows.length,
        head: revisions.rows.length,
      });
    });

    it('holds a deck still while it is read, so a comparison is of one moment', async () => {
      const { deckId } = await newDeck('Read while edited');
      let edited = false;
      let edit: Promise<unknown> = Promise.resolve();
      const read = await asAlice(async (scope) => {
        const first = await compareVersions(scope, deckId, 'current', 'current');
        // An edit arrives while the reader is still reading.
        edit = asAlice((other) =>
          addDeckCard(other, deckId, { oracleId: dandan, zone: 'main', quantity: 1 }),
        ).then(() => {
          edited = true;
        });
        await new Promise((resolve) => setTimeout(resolve, 300));
        const waiting = !edited;
        // Everything the reader goes on to read is the deck it started with.
        const second = await compareVersions(scope, deckId, 1, 'current');
        const deck = await getDeck(scope, deckId);
        return { first, second, deck, waiting };
      });
      expect(read.waiting).toBe(true);
      expect(read.first).toMatchObject({ direction: 'same', identical: true });
      expect(read.second).toMatchObject({ direction: 'same', identical: true });
      expect(read.deck).toMatchObject({ mainCount: 4, sideCount: 2, dirty: false });
      // The edit was only waiting its turn.
      await edit;
      expect(edited).toBe(true);
      expect(await asAlice((scope) => getDeck(scope, deckId))).toMatchObject({
        mainCount: 5,
        dirty: true,
      });
    });

    it('lets readers of one deck read together', async () => {
      const { deckId } = await newDeck('Read together');
      const started = Date.now();
      await Promise.all(
        Array.from({ length: 8 }, () =>
          asAlice(async (scope) => {
            await getDeck(scope, deckId);
            await new Promise((resolve) => setTimeout(resolve, 200));
            await compareVersions(scope, deckId, 1, 'current');
          }),
        ),
      );
      // Eight readers that each hold the deck for a fifth of a second, one after
      // another, would take over a second and a half.
      expect(Date.now() - started).toBeLessThan(1200);
    });

    it('adds every copy when the same card is added many times at once', async () => {
      const deck = await asAlice((scope) =>
        createDeck(scope, { name: 'Added at once', format: 'legacy' }),
      );
      await Promise.all(
        Array.from({ length: 12 }, () =>
          asAlice((scope) =>
            addDeckCard(scope, deck.id, { oracleId: dandan, zone: 'main', quantity: 1 }),
          ),
        ),
      );
      const rows = await asAlice((scope) =>
        sql<{
          quantity: number;
        }>`SELECT quantity FROM deck_entry WHERE deck_id = ${deck.id}`.execute(scope.trx),
      );
      expect(rows.rows).toEqual([{ quantity: 12 }]);
    });
  });

  // Last: it changes what the application role is allowed to do in this
  // test's own database.
  describe('if a later migration granted too much', () => {
    it('still refuses every change to a revision, for any role', async () => {
      const { revisionId } = await newDeck('Guarded');
      const before = await stored(revisionId);
      await t.database.asOwner(async (owner) => {
        await owner.query(
          'GRANT UPDATE, DELETE ON deck_revision, deck_revision_entry TO arcana_app',
        );
      });

      for (const statement of [
        sql`UPDATE deck_revision_entry SET quantity = 1 WHERE revision_id = ${revisionId}`,
        sql`UPDATE deck_revision_entry SET printing_id = ${eternalMasters} WHERE revision_id = ${revisionId}`,
        sql`DELETE FROM deck_revision_entry WHERE revision_id = ${revisionId}`,
      ]) {
        await expect(asAlice((scope) => statement.execute(scope.trx))).rejects.toThrow(
          /the list of a deck revision never changes/,
        );
      }
      for (const statement of [
        sql`UPDATE deck_revision SET content_hash = ${EMPTY_LIST_HASH} WHERE id = ${revisionId}`,
        sql`UPDATE deck_revision SET main_count = 0 WHERE id = ${revisionId}`,
        sql`UPDATE deck_revision SET number = 9 WHERE id = ${revisionId}`,
        sql`UPDATE deck_revision SET kind = 'auto' WHERE id = ${revisionId}`,
        sql`UPDATE deck_revision SET created_at = now() - interval '1 year' WHERE id = ${revisionId}`,
        sql`UPDATE deck_revision SET parent_id = ${revisionId} WHERE id = ${revisionId}`,
      ]) {
        await expect(asAlice((scope) => statement.execute(scope.trx))).rejects.toThrow(
          /only the name and the note of a deck revision can change/,
        );
      }
      await expect(
        asAlice((scope) =>
          sql`DELETE FROM deck_revision WHERE id = ${revisionId}`.execute(scope.trx),
        ),
      ).rejects.toThrow(/a deck revision is never deleted/);
      expect(await stored(revisionId)).toEqual(before);

      // The name and the note can still change.
      await asAlice((scope) =>
        sql`UPDATE deck_revision SET name = 'Still nameable' WHERE id = ${revisionId}`.execute(
          scope.trx,
        ),
      );
      expect((await stored(revisionId)).revision[0]).toMatchObject({ name: 'Still nameable' });
    });
  });
});
