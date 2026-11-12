import { randomBytes } from 'node:crypto';
import { sql } from 'kysely';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { Actor, ActorScope } from '../src/db/runtime.js';
import { takeDueRevisions } from '../src/decks/auto-revisions.js';
import {
  addDeckCard,
  createDeck,
  deckUsage,
  deleteDeck,
  discardDeckChanges,
  exportDeckText,
  getDeck,
  importDeckText,
  listDecks,
  removeDeckCard,
  replaceDeckList,
  searchDeckCards,
  setDeckCard,
  undeleteDeck,
  updateDeck,
} from '../src/decks/decks.js';
import {
  compareVersions,
  getRevision,
  getRevisionAsOf,
  listRevisions,
  renameRevision,
  restoreRevision,
  saveRevision,
} from '../src/decks/revisions.js';
import { EMPTY_LIST_HASH } from '../src/decks/store.js';
import { listAuditEvents, recordAudit } from '../src/identity/audit.js';
import {
  createSession,
  deleteOtherSessions,
  deleteSession,
  resolveSession,
} from '../src/identity/sessions.js';
import { readSettings, writeSetting } from '../src/identity/settings.js';
import {
  createUser,
  getOwnPasswordHash,
  getUser,
  listUsers,
  setPassword,
  updateUserStanding,
} from '../src/identity/users.js';
import { queryCollection } from '../src/inventory/collection.js';
import {
  createCopy,
  deleteCopy,
  getCopy,
  listCopies,
  updateCopy,
} from '../src/inventory/copies.js';
import {
  commitImport,
  discardImport,
  fixImportRow,
  getImport,
  listImportRows,
  listImports,
  previewImport,
  rowCandidateCards,
  undoImport,
  updateImport,
} from '../src/inventory/imports.js';
import {
  createLocation,
  deleteLocation,
  listLocations,
  updateLocation,
} from '../src/inventory/locations.js';
import { addCards, changeLot, getLot, listLedger, setLotQuantity } from '../src/inventory/lots.js';
import { startTestApp, type TestApp } from './support/app.js';
import { loadSample, sampleCards } from './support/catalog.js';
import { cardFinder } from './support/decks.js';
import { printingFinder } from './support/inventory.js';
import {
  asForeignInstallation,
  checkTableProtection,
  probeOwnerIsolation,
} from './support/rls-harness.js';

/**
 * Ownership is enforced in the database and in the data-access layer, not by
 * the routes. These tests never go through HTTP: they call the repository
 * functions, and raw SQL as the application role, as two different accounts.
 */
describe('ownership enforcement', () => {
  let t: TestApp;
  let admin: Actor;
  let alice: Actor;
  let bob: Actor;
  let nullRod: string;
  let forceOfWill: string;
  // The same two cards, as cards and not as printings.
  let nullRodCard: string;
  let forceOfWillCard: string;

  const newSession = (scope: ActorScope) =>
    createSession(scope, { tokenHash: randomBytes(32), lifetimeHours: 1 });

  // Session ids the database shows this actor. No application filter: only
  // row-level security decides.
  const visibleSessionIds = async (actor: Actor) =>
    (
      await t.db.withActor(actor, (scope) =>
        sql<{ id: string }>`SELECT id FROM session`.execute(scope.trx),
      )
    ).rows.map((row) => row.id);

  beforeAll(async () => {
    t = await startTestApp();
    await loadSample(t.database);
    const printing = printingFinder(await sampleCards());
    nullRod = printing('Null Rod', 'wth', '154');
    forceOfWill = printing('Force of Will', 'all', '28');
    const card = cardFinder(await sampleCards());
    nullRodCard = card('Null Rod');
    forceOfWillCard = card('Force of Will');
    const adminRow = await t.database.asOwner((client) =>
      client.query<{ id: string }>("SELECT id FROM app_user WHERE role = 'admin'"),
    );
    admin = { userId: adminRow.rows[0]?.id ?? '' };
    alice = { userId: (await t.createUser('alice')).id };
    bob = { userId: (await t.createUser('bob')).id };
  });

  afterAll(async () => {
    await t.close();
  });

  describe('the application role', () => {
    it('is what every runtime connection runs as', async () => {
      expect(await t.db.currentRole()).toBe('arcana_app');
      const inScope = await t.db.withActor(alice, (scope) =>
        sql<{ role: string }>`SELECT current_user AS role`.execute(scope.trx),
      );
      expect(inScope.rows[0]?.role).toBe('arcana_app');
    });

    it('cannot change the schema or bypass row-level security', async () => {
      await expect(
        t.db.withActor(alice, (s) =>
          sql`ALTER TABLE session DISABLE ROW LEVEL SECURITY`.execute(s.trx),
        ),
      ).rejects.toThrow(/must be owner/);
      await expect(
        t.db.withActor(alice, (s) => sql`DROP POLICY owner_isolation ON session`.execute(s.trx)),
      ).rejects.toThrow(/must be owner/);
      await expect(
        t.db.withActor(alice, (s) => sql`CREATE TABLE loot (id int)`.execute(s.trx)),
      ).rejects.toThrow(/permission denied/);
      await expect(
        t.db.withActor(alice, (s) => sql`TRUNCATE session`.execute(s.trx)),
      ).rejects.toThrow(/permission denied/);
    });

    it('cannot write migration bookkeeping', async () => {
      await expect(
        t.db.withActor(alice, (s) => sql`DELETE FROM schema_migration`.execute(s.trx)),
      ).rejects.toThrow(/permission denied/);
    });
  });

  describe('every table', () => {
    it('is classified and protected the way its class requires', async () => {
      await t.database.asOwner(checkTableProtection);
    });
  });

  describe('owner-scoped tables', () => {
    it('session: two accounts cannot read or write each other’s rows', async () => {
      await t.database.asOwner((owner) =>
        probeOwnerIsolation({
          db: t.db,
          owner,
          table: 'session',
          alice,
          bob,
          seed: async (scope) => (await newSession(scope)).id,
          insertFor: (scope, ownerId) =>
            sql`INSERT INTO session (owner_id, token_hash, expires_at)
                VALUES (${ownerId}, ${randomBytes(32)}, now() + interval '1 hour')`.execute(
              scope.trx,
            ),
        }),
      );
    });

    it('the actor does not outlive its transaction', async () => {
      await t.db.withActor(alice, newSession);
      // Many more queries than the pool has connections, so every connection
      // that just served Alice is reused without an actor.
      const counts = await Promise.all(
        Array.from({ length: 30 }, () =>
          sql<{ n: string }>`SELECT count(*) AS n FROM session`.execute(t.db.global),
        ),
      );
      expect(counts.map((c) => Number(c.rows[0]?.n))).toEqual(Array<number>(30).fill(0));
    });

    it('an actor id that is not a uuid is an error, not a wildcard', async () => {
      await expect(
        t.db.withActor({ userId: "' OR true --" }, (s) =>
          sql`SELECT count(*) FROM session`.execute(s.trx),
        ),
      ).rejects.toThrow(/invalid input syntax for type uuid/);
    });
  });

  describe('inventory tables', () => {
    // A lot for the scope's actor, with the ledger row its quantity needs.
    // Each caller names a condition of its own so the lots do not collide.
    const seedLot = async (scope: ActorScope, condition: string, quantity: number) => {
      const lot = await sql<{ id: string }>`
        INSERT INTO inventory_lot (owner_id, printing_id, finish, condition, language, quantity)
        VALUES (${scope.actor.userId}, ${nullRod}, 'nonfoil', ${condition}, 'en', ${quantity})
        RETURNING id`.execute(scope.trx);
      const id = lot.rows[0]?.id ?? '';
      if (quantity === 0) return { id, ledgerId: '' };
      const ledger = await sql<{ id: string }>`
        INSERT INTO inventory_ledger (owner_id, lot_id, delta, reason)
        VALUES (${scope.actor.userId}, ${id}, ${quantity}, 'add')
        RETURNING id`.execute(scope.trx);
      return { id, ledgerId: ledger.rows[0]?.id ?? '' };
    };
    const seedBatch = async (scope: ActorScope) =>
      (
        await sql<{ id: string }>`
          INSERT INTO import_batch (owner_id, source_format, file_sha256, mode)
          VALUES (${scope.actor.userId}, 'text', ${'a'.repeat(64)}, 'add')
          RETURNING id`.execute(scope.trx)
      ).rows[0]?.id ?? '';
    const probe = (
      table: string,
      seed: (scope: ActorScope) => Promise<string>,
      insertFor: (scope: ActorScope, ownerId: string) => Promise<unknown>,
      deletable = true,
    ) =>
      t.database.asOwner((owner) =>
        probeOwnerIsolation({ db: t.db, owner, table, alice, bob, seed, insertFor, deletable }),
      );

    it('location: two accounts cannot read or write each other’s rows', async () => {
      await probe(
        'location',
        async (scope) =>
          (
            await sql<{ id: string }>`
              INSERT INTO location (owner_id, name) VALUES (${scope.actor.userId}, 'Probe')
              RETURNING id`.execute(scope.trx)
          ).rows[0]?.id ?? '',
        (scope, ownerId) =>
          sql`INSERT INTO location (owner_id, name) VALUES (${ownerId}, 'Forged')`.execute(
            scope.trx,
          ),
      );
    });

    it('inventory_lot: two accounts cannot read or write each other’s rows', async () => {
      await probe(
        'inventory_lot',
        async (scope) => (await seedLot(scope, 'HP', 0)).id,
        (scope, ownerId) =>
          sql`INSERT INTO inventory_lot
                (owner_id, printing_id, finish, condition, language, quantity)
              VALUES (${ownerId}, ${nullRod}, 'nonfoil', 'DMG', 'en', 0)`.execute(scope.trx),
        false,
      );
    });

    it('inventory_ledger: two accounts cannot read or write each other’s rows', async () => {
      await probe(
        'inventory_ledger',
        async (scope) => (await seedLot(scope, 'MP', 1)).ledgerId,
        (scope, ownerId) =>
          sql`INSERT INTO inventory_ledger (owner_id, lot_id, delta, reason)
              SELECT ${ownerId}, l.id, 1, 'add' FROM inventory_lot l LIMIT 1`.execute(scope.trx),
        false,
      );
    });

    it('physical_copy: two accounts cannot read or write each other’s rows', async () => {
      await probe(
        'physical_copy',
        async (scope) => {
          const lot = await seedLot(scope, 'LP', 1);
          const copy = await sql<{ id: string }>`
            INSERT INTO physical_copy (owner_id, lot_id, label)
            VALUES (${scope.actor.userId}, ${lot.id}, 'Probe')
            RETURNING id`.execute(scope.trx);
          return copy.rows[0]?.id ?? '';
        },
        (scope, ownerId) =>
          sql`INSERT INTO physical_copy (owner_id, lot_id, label)
              SELECT ${ownerId}, l.id, 'Forged' FROM inventory_lot l LIMIT 1`.execute(scope.trx),
      );
    });

    it('import_batch: two accounts cannot read or write each other’s rows', async () => {
      await probe('import_batch', seedBatch, (scope, ownerId) =>
        sql`INSERT INTO import_batch (owner_id, source_format, file_sha256, mode)
            VALUES (${ownerId}, 'text', ${'b'.repeat(64)}, 'add')`.execute(scope.trx),
      );
    });

    it('import_row: two accounts cannot read or write each other’s rows', async () => {
      await probe(
        'import_row',
        async (scope) => {
          const batch = await seedBatch(scope);
          const row = await sql<{ id: string }>`
            INSERT INTO import_row (owner_id, batch_id, line_no, raw, status)
            VALUES (${scope.actor.userId}, ${batch}, 1, '{}', 'problem')
            RETURNING id`.execute(scope.trx);
          return row.rows[0]?.id ?? '';
        },
        (scope, ownerId) =>
          sql`INSERT INTO import_row (owner_id, batch_id, line_no, raw, status)
              SELECT ${ownerId}, b.id, 99, '{}', 'problem' FROM import_batch b LIMIT 1`.execute(
            scope.trx,
          ),
      );
    });

    it('cannot be counted or summed across accounts, by anyone', async () => {
      for (const actor of [bob, admin]) {
        const seen = await t.db.withActor(actor, (scope) =>
          sql<{ lots: string; cards: string | null; owners: string }>`
            SELECT count(*) AS lots, sum(quantity) AS cards, count(DISTINCT owner_id) AS owners
              FROM inventory_lot WHERE owner_id <> ${actor.userId}`.execute(scope.trx),
        );
        expect(seen.rows[0]).toEqual({ lots: '0', cards: null, owners: '0' });
      }
    });
  });

  describe('inventory repository', () => {
    // Everything Alice owns that has an id.
    let location: string;
    let lot: string;
    let copy: string;
    let preview: string;
    let committed: string;
    const notFound = /not found/;
    const asBob = <T>(fn: (scope: ActorScope) => Promise<T>) => t.db.withActor(bob, fn);

    beforeAll(async () => {
      await t.db.withActor(alice, async (scope) => {
        location = (
          await createLocation(scope, { name: 'Alice’s binder', kind: 'binder', parentId: null })
        ).id;
        lot = (
          await addCards(
            scope,
            {
              printingId: forceOfWill,
              finish: 'nonfoil',
              condition: 'NM',
              language: 'en',
              locationId: location,
            },
            3,
          )
        ).lot.id;
        copy = (await createCopy(scope, lot, { label: 'Signed', note: null })).id;
      });
      const text = { format: 'auto', filename: null, mode: 'add', locationId: null } as const;
      committed = (
        await t.db.withActor(alice, (scope) =>
          previewImport(scope, { ...text, text: '2 Force of Negation (MH1) 52' }),
        )
      ).id;
      await t.db.withActor(alice, (scope) =>
        commitImport(scope, committed, { confirmDuplicate: false }),
      );
      preview = (
        await t.db.withActor(alice, (scope) =>
          previewImport(scope, { ...text, text: '1 Force of Negation\n1 Null Rod (WTH) 154' }),
        )
      ).id;
    });

    it('shows each actor only its own collection, locations and imports', async () => {
      const query = { group: 'card', sort: 'name', dir: 'asc', limit: 50, offset: 0 } as const;
      const alices = await t.db.withActor(alice, (scope) => queryCollection(scope, query));
      expect(alices.cards.map((card) => card.name)).toContain('Force of Will');
      for (const actor of [bob, admin]) {
        const seen = await t.db.withActor(actor, (scope) => queryCollection(scope, query));
        const names = seen.cards.map((card) => card.name);
        expect(names).not.toContain('Force of Will');
        expect(names).not.toContain('Force of Negation');
        const locations = await t.db.withActor(actor, listLocations);
        expect(locations.map((entry) => entry.id)).not.toContain(location);
        const imports = await t.db.withActor(actor, (scope) =>
          listImports(scope, { previews: true, limit: 200 }),
        );
        expect(imports.map((entry) => entry.id)).not.toContain(preview);
        expect(imports.map((entry) => entry.id)).not.toContain(committed);
      }
    });

    it('will not read another account’s lot, ledger, copies or import', async () => {
      expect(await asBob((s) => getLot(s, lot))).toBeUndefined();
      expect(await asBob((s) => listLedger(s, lot, 100))).toBeUndefined();
      expect(await asBob((s) => listCopies(s, lot))).toBeUndefined();
      expect(await asBob((s) => getCopy(s, copy))).toBeUndefined();
      expect(await asBob((s) => getImport(s, preview))).toBeUndefined();
      expect(
        await asBob((s) => listImportRows(s, preview, { show: 'all', limit: 50, offset: 0 })),
      ).toBeUndefined();
      expect(await asBob((s) => rowCandidateCards(s, preview, 1))).toBeUndefined();
      await expect(
        asBob((s) =>
          queryCollection(s, {
            importId: committed,
            group: 'card',
            sort: 'name',
            dir: 'asc',
            limit: 50,
            offset: 0,
          }),
        ),
      ).rejects.toThrow(notFound);
    });

    it('will not change another account’s lot, copy or location', async () => {
      await expect(asBob((s) => setLotQuantity(s, lot, 0))).rejects.toThrow(notFound);
      await expect(asBob((s) => changeLot(s, lot, { condition: 'DMG' }))).rejects.toThrow(notFound);
      await expect(asBob((s) => createCopy(s, lot, { label: 'x', note: null }))).rejects.toThrow(
        notFound,
      );
      await expect(asBob((s) => updateCopy(s, copy, { label: 'Stolen' }))).rejects.toThrow(
        notFound,
      );
      expect(await asBob((s) => deleteCopy(s, copy))).toBe(false);
      await expect(asBob((s) => updateLocation(s, location, { name: 'Mine' }))).rejects.toThrow(
        notFound,
      );
      await expect(asBob((s) => deleteLocation(s, location, null))).rejects.toThrow(notFound);

      const after = await t.db.withActor(alice, (s) => getLot(s, lot));
      expect(after).toMatchObject({
        quantity: 3,
        copies: 1,
        condition: 'NM',
        location: { name: 'Alice’s binder' },
      });
      expect((await t.db.withActor(alice, (s) => getCopy(s, copy)))?.label).toBe('Signed');
    });

    it('will not put an account’s own things in another account’s location', async () => {
      const target = {
        printingId: nullRod,
        finish: 'nonfoil',
        condition: 'NM',
        language: 'en',
        locationId: location,
      } as const;
      await expect(asBob((s) => addCards(s, target, 1))).rejects.toThrow(notFound);
      await expect(
        asBob((s) => createLocation(s, { name: 'Inside', kind: 'other', parentId: location })),
      ).rejects.toThrow(notFound);
      const text = { format: 'auto', filename: null, mode: 'add' } as const;
      await expect(
        asBob((s) => previewImport(s, { ...text, text: '1 Null Rod', locationId: location })),
      ).rejects.toThrow(notFound);
      const own = await asBob((s) =>
        previewImport(s, { ...text, text: '1 Null Rod', locationId: null }),
      );
      await expect(asBob((s) => updateImport(s, own.id, { locationId: location }))).rejects.toThrow(
        notFound,
      );
      const locations = await t.db.withActor(alice, listLocations);
      expect(locations.find((entry) => entry.id === location)).toMatchObject({ lots: 1, cards: 3 });
    });

    it('will not fix, commit, undo or discard another account’s import', async () => {
      await expect(asBob((s) => fixImportRow(s, preview, 2, { finish: 'foil' }))).rejects.toThrow(
        notFound,
      );
      await expect(asBob((s) => updateImport(s, preview, { mode: 'set' }))).rejects.toThrow(
        notFound,
      );
      await expect(
        asBob((s) => commitImport(s, preview, { confirmDuplicate: true })),
      ).rejects.toThrow(notFound);
      await expect(asBob((s) => undoImport(s, committed))).rejects.toThrow(notFound);
      await expect(asBob((s) => discardImport(s, preview))).rejects.toThrow(notFound);

      expect(await t.db.withActor(alice, (s) => getImport(s, preview))).toMatchObject({
        status: 'preview',
        mode: 'add',
      });
      expect((await t.db.withActor(alice, (s) => getImport(s, committed)))?.status).toBe(
        'committed',
      );
    });
  });

  describe('deck tables', () => {
    const seedDeck = async (scope: ActorScope) =>
      (
        await sql<{ id: string }>`
          INSERT INTO deck (owner_id, name, format) VALUES (${scope.actor.userId}, 'Probe', 'legacy')
          RETURNING id`.execute(scope.trx)
      ).rows[0]?.id ?? '';
    // A revision of an empty list, which is what the hash of nothing describes.
    const seedRevision = async (scope: ActorScope) => {
      const deck = await seedDeck(scope);
      const revision = await sql<{ id: string }>`
        INSERT INTO deck_revision
          (owner_id, deck_id, number, kind, content_hash, main_count, side_count)
        VALUES (${scope.actor.userId}, ${deck}, 1, 'saved', ${EMPTY_LIST_HASH}, 0, 0)
        RETURNING id`.execute(scope.trx);
      return revision.rows[0]?.id ?? '';
    };
    const probe = (
      table: string,
      seed: (scope: ActorScope) => Promise<string>,
      insertFor: (scope: ActorScope, ownerId: string) => Promise<unknown>,
      deletable = true,
    ) =>
      t.database.asOwner((owner) =>
        probeOwnerIsolation({ db: t.db, owner, table, alice, bob, seed, insertFor, deletable }),
      );

    it('deck: two accounts cannot read or write each other’s rows', async () => {
      await probe(
        'deck',
        seedDeck,
        (scope, ownerId) =>
          sql`INSERT INTO deck (owner_id, name, format)
              VALUES (${ownerId}, 'Forged', 'legacy')`.execute(scope.trx),
        false,
      );
    });

    it('deck_entry: two accounts cannot read or write each other’s rows', async () => {
      await probe(
        'deck_entry',
        async (scope) => {
          const deck = await seedDeck(scope);
          const entry = await sql<{ id: string }>`
            INSERT INTO deck_entry (owner_id, deck_id, zone, oracle_id, quantity)
            VALUES (${scope.actor.userId}, ${deck}, 'main', ${nullRodCard}, 2)
            RETURNING id`.execute(scope.trx);
          return entry.rows[0]?.id ?? '';
        },
        (scope, ownerId) =>
          sql`INSERT INTO deck_entry (owner_id, deck_id, zone, oracle_id, quantity)
              SELECT ${ownerId}, d.id, 'side', ${forceOfWillCard}, 1 FROM deck d LIMIT 1`.execute(
            scope.trx,
          ),
      );
    });

    it('deck_revision: two accounts cannot read or write each other’s rows', async () => {
      await probe(
        'deck_revision',
        seedRevision,
        (scope, ownerId) =>
          sql`INSERT INTO deck_revision
                (owner_id, deck_id, number, kind, content_hash, main_count, side_count)
              SELECT ${ownerId}, d.id, 99, 'saved', ${EMPTY_LIST_HASH}, 0, 0
                FROM deck d LIMIT 1`.execute(scope.trx),
        false,
      );
    });

    it('deck_revision_entry: two accounts cannot read or write each other’s rows', async () => {
      await probe(
        'deck_revision_entry',
        async (scope) => {
          const deck = await createDeck(scope, { name: 'Probe', format: 'legacy' });
          await addDeckCard(scope, deck.id, { oracleId: nullRodCard, zone: 'main', quantity: 2 });
          const { revision } = await saveRevision(scope, deck.id, {});
          const entry = await sql<{ id: string }>`
            SELECT id FROM deck_revision_entry WHERE revision_id = ${revision.id}`.execute(
            scope.trx,
          );
          return entry.rows[0]?.id ?? '';
        },
        (scope, ownerId) =>
          sql`INSERT INTO deck_revision_entry (owner_id, revision_id, zone, oracle_id, quantity)
              SELECT ${ownerId}, r.id, 'side', ${forceOfWillCard}, 1
                FROM deck_revision r LIMIT 1`.execute(scope.trx),
        false,
      );
    });

    it('cannot be counted or summed across accounts, by anyone', async () => {
      for (const actor of [bob, admin]) {
        const seen = await t.db.withActor(actor, (scope) =>
          sql<{ decks: string; cards: string | null; revisions: string; rows: string }>`
            SELECT (SELECT count(*) FROM deck WHERE owner_id <> ${actor.userId}) AS decks,
                   (SELECT sum(quantity) FROM deck_entry WHERE owner_id <> ${actor.userId}) AS cards,
                   (SELECT count(*) FROM deck_revision
                     WHERE owner_id <> ${actor.userId}) AS revisions,
                   (SELECT count(*) FROM deck_revision_entry
                     WHERE owner_id <> ${actor.userId}) AS rows`.execute(scope.trx),
        );
        expect(seen.rows[0]).toEqual({ decks: '0', cards: null, revisions: '0', rows: '0' });
      }
    });
  });

  describe('deck repository', () => {
    // Alice's deck: two revisions, and a change that is in neither.
    let deck: string;
    // A deck of Bob's own, to try to reach Alice's through.
    let his: string;
    const notFound = /Deck not found/;
    const asBob = <T>(fn: (scope: ActorScope) => Promise<T>) => t.db.withActor(bob, fn);
    const asAlice = <T>(fn: (scope: ActorScope) => Promise<T>) => t.db.withActor(alice, fn);
    /** Something to try as another account. What it would return does not matter. */
    type Attempt = (scope: ActorScope) => Promise<unknown>;

    /** Everything about Alice's deck, to compare before and after. */
    const everythingOfHers = () =>
      asAlice(async (scope) => ({
        deck: await getDeck(scope, deck),
        history: await listRevisions(scope, deck, { limit: 50, offset: 0 }),
        first: await getRevision(scope, deck, 1),
        second: await getRevision(scope, deck, 2),
      }));

    beforeAll(async () => {
      deck = await asAlice(async (scope) => {
        const created = await createDeck(scope, { name: 'Alice’s Legacy deck', format: 'legacy' });
        await importDeckText(scope, created.id, {
          text: '4 Force of Will (ALL) 28\n\n2 Null Rod',
          mode: 'add',
        });
        await saveRevision(scope, created.id, { name: 'First' });
        await setDeckCard(scope, created.id, forceOfWillCard, { main: 3 });
        await saveRevision(scope, created.id, {});
        await setDeckCard(scope, created.id, nullRodCard, { side: 4 });
        return created.id;
      });
      his = await asBob(async (scope) => {
        const created = await createDeck(scope, { name: 'Bob’s deck', format: 'legacy' });
        await addDeckCard(scope, created.id, {
          oracleId: forceOfWillCard,
          zone: 'main',
          quantity: 4,
        });
        return created.id;
      });
    });

    it('shows each actor only its own decks', async () => {
      expect((await asAlice(listDecks)).map((entry) => entry.id)).toContain(deck);
      for (const actor of [bob, admin]) {
        const seen = await t.db.withActor(actor, listDecks);
        expect(seen.map((entry) => entry.id)).not.toContain(deck);
        expect(seen.map((entry) => entry.name)).not.toContain('Alice’s Legacy deck');
        const usage = await t.db.withActor(actor, (scope) =>
          deckUsage(scope, [forceOfWillCard, nullRodCard]),
        );
        expect(usage.flatMap((entry) => entry.decks.map((used) => used.id))).not.toContain(deck);
      }
    });

    it('will not read another account’s deck, list, revisions or comparisons', async () => {
      const reads: Attempt[] = [
        (s: ActorScope) => getDeck(s, deck),
        (s: ActorScope) => exportDeckText(s, deck, undefined),
        (s: ActorScope) => exportDeckText(s, deck, 1),
        (s: ActorScope) => searchDeckCards(s, deck, { q: 'force', limit: 8 }),
        (s: ActorScope) => listRevisions(s, deck, { limit: 50, offset: 0 }),
        (s: ActorScope) => getRevision(s, deck, 1),
        (s: ActorScope) => getRevisionAsOf(s, deck, new Date()),
        (s: ActorScope) => compareVersions(s, deck, 1, 2),
        (s: ActorScope) => compareVersions(s, deck, 1, 'current'),
      ];
      for (const read of reads) {
        await expect(asBob(read)).rejects.toThrow(notFound);
        await expect(t.db.withActor(admin, read)).rejects.toThrow(notFound);
      }
    });

    it('will not change another account’s deck, list or revisions', async () => {
      const before = await everythingOfHers();
      const changes: Attempt[] = [
        (s: ActorScope) => updateDeck(s, deck, { name: 'Taken' }),
        (s: ActorScope) => deleteDeck(s, deck),
        (s: ActorScope) => undeleteDeck(s, deck),
        (s: ActorScope) =>
          addDeckCard(s, deck, { oracleId: nullRodCard, zone: 'main', quantity: 1 }),
        (s: ActorScope) => setDeckCard(s, deck, forceOfWillCard, { main: 0 }),
        (s: ActorScope) => removeDeckCard(s, deck, forceOfWillCard),
        (s: ActorScope) => replaceDeckList(s, deck, { cards: [], saveUnsaved: true }),
        (s: ActorScope) => discardDeckChanges(s, deck),
        (s: ActorScope) => importDeckText(s, deck, { text: '4 Null Rod', mode: 'replace' }),
        (s: ActorScope) => saveRevision(s, deck, { name: 'Forged' }),
        (s: ActorScope) => renameRevision(s, deck, 1, { name: 'Renamed' }),
        (s: ActorScope) => restoreRevision(s, deck, 1),
      ];
      for (const change of changes) {
        await expect(asBob(change)).rejects.toThrow(notFound);
        await expect(t.db.withActor(admin, change)).rejects.toThrow(notFound);
      }
      expect(await everythingOfHers()).toEqual(before);
    });

    it('takes automatic revisions for the actor’s own decks and nobody else’s', async () => {
      const before = await everythingOfHers();
      expect(before.deck.dirty).toBe(true);
      // Alice's deck and Bob's are both long overdue. Bob's turn.
      for (const [actor, id] of [
        [alice, deck],
        [bob, his],
      ] as const) {
        await t.db.withActor(actor, (scope) =>
          sql`UPDATE deck SET list_changed_at = now() - interval '2 hours'
               WHERE id = ${id}`.execute(scope.trx),
        );
      }
      // Bob has this deck and the ones the table probes above left him; only this one has cards.
      expect(await asBob((scope) => takeDueRevisions(scope, 30))).toBe(1);
      expect((await asBob((scope) => getDeck(scope, his))).head).toMatchObject({
        number: 1,
        kind: 'auto',
      });
      const after = await everythingOfHers();
      expect(after.history.revisions).toEqual(before.history.revisions);
      expect(after.deck).toMatchObject({ dirty: true, revisionCount: 2 });
    });

    it('counts only the actor’s own cards as owned', async () => {
      await asAlice((scope) =>
        addCards(
          scope,
          {
            printingId: forceOfWill,
            finish: 'nonfoil',
            condition: 'NM',
            language: 'en',
            locationId: null,
          },
          2,
        ),
      );
      const hers = await asAlice((scope) => getDeck(scope, deck));
      expect(
        hers.main.find((entry) => entry.name === 'Force of Will')?.owned,
      ).toBeGreaterThanOrEqual(2);
      const bobs = await asBob((scope) => getDeck(scope, his));
      expect(bobs.main.find((entry) => entry.name === 'Force of Will')).toMatchObject({
        owned: 0,
        missing: 4,
        ownedLots: [],
      });
      const search = await asBob((scope) =>
        searchDeckCards(scope, his, { q: 'force of will', limit: 8 }),
      );
      expect(search.cards[0]).toMatchObject({ name: 'Force of Will', owned: 0, main: 4 });
    });
  });

  describe('session repository', () => {
    it('shows each actor only their own sessions', async () => {
      const aliceSession = await t.db.withActor(alice, newSession);
      const bobSession = await t.db.withActor(bob, newSession);
      const aliceList = await visibleSessionIds(alice);
      const bobList = await visibleSessionIds(bob);
      expect(aliceList).toContain(aliceSession.id);
      expect(aliceList).not.toContain(bobSession.id);
      expect(bobList).toContain(bobSession.id);
      expect(bobList).not.toContain(aliceSession.id);
    });

    it('will not delete another account’s session', async () => {
      const aliceSession = await t.db.withActor(alice, newSession);
      expect(await t.db.withActor(bob, (s) => deleteSession(s, aliceSession.id))).toBe(false);
      await t.db.withActor(bob, (s) => deleteOtherSessions(s, aliceSession.id));
      expect(await visibleSessionIds(alice)).toContain(aliceSession.id);
    });

    it('will not resolve a token under another account’s identity', async () => {
      const tokenHash = randomBytes(32);
      await t.db.withActor(alice, (scope) => createSession(scope, { tokenHash, lifetimeHours: 1 }));
      expect(await t.db.withActor(alice, (s) => resolveSession(s, tokenHash))).toBeDefined();
      expect(await t.db.withActor(bob, (s) => resolveSession(s, tokenHash))).toBeUndefined();
      expect(await t.db.withActor(admin, (s) => resolveSession(s, tokenHash))).toBeUndefined();
    });

    it('gives an administrator no view of other accounts’ sessions', async () => {
      await t.db.withActor(alice, newSession);
      const seen = await t.db.withActor(admin, (s) =>
        sql<{ owner_id: string }>`SELECT owner_id FROM session`.execute(s.trx),
      );
      expect(seen.rows.every((row) => row.owner_id === admin.userId)).toBe(true);
    });
  });

  describe('account directory', () => {
    it('shows an ordinary account only itself', async () => {
      const visible = await t.db.withActor(alice, listUsers);
      expect(visible.map((u) => u.username)).toEqual(['alice']);
      expect(await t.db.withActor(alice, (s) => getUser(s, bob.userId))).toBeUndefined();
    });

    it('shows an administrator every account', async () => {
      const visible = await t.db.withActor(admin, listUsers);
      expect(visible.map((u) => u.username)).toEqual(['admin', 'alice', 'bob']);
    });

    it('lets only an administrator create accounts', async () => {
      await expect(
        t.db.withActor(alice, (s) =>
          createUser(s, { username: 'mallory', role: 'admin', passwordHash: 'x' }),
        ),
      ).rejects.toThrow(/row-level security/);
    });

    it('does not let an account make itself an administrator, rename itself, or re-enable itself', async () => {
      for (const statement of [
        sql`UPDATE app_user SET role = 'admin' WHERE id = ${alice.userId}`,
        sql`UPDATE app_user SET username = 'root' WHERE id = ${alice.userId}`,
        sql`UPDATE app_user SET disabled_at = now() WHERE id = ${alice.userId}`,
      ]) {
        await expect(t.db.withActor(alice, (s) => statement.execute(s.trx))).rejects.toThrow(
          /only an administrator/,
        );
      }
      await expect(
        t.db.withActor(alice, (s) => updateUserStanding(s, alice.userId, { role: 'admin' })),
      ).rejects.toThrow(/only an administrator/);
    });

    it('does not let an account change another account’s password', async () => {
      const before = await t.database.asOwner((client) =>
        client.query<{ password_hash: string }>(
          'SELECT password_hash FROM app_user WHERE id = $1',
          [bob.userId],
        ),
      );
      await expect(
        t.db.withActor(alice, (s) => setPassword(s, bob.userId, 'stolen', { endSessions: true })),
      ).rejects.toThrow(/not found/);
      const after = await t.database.asOwner((client) =>
        client.query<{ password_hash: string }>(
          'SELECT password_hash FROM app_user WHERE id = $1',
          [bob.userId],
        ),
      );
      expect(after.rows).toEqual(before.rows);
    });

    it('returns a password hash only for the actor’s own account', async () => {
      expect(await t.db.withActor(alice, getOwnPasswordHash)).toMatch(/^\$argon2id\$/);
      const others = await t.db.withActor(alice, (s) =>
        sql<{ id: string }>`SELECT id FROM app_user WHERE id <> ${alice.userId}`.execute(s.trx),
      );
      expect(others.rows).toEqual([]);
    });

    it('has no way to delete an account', async () => {
      await expect(
        t.db.withActor(admin, (s) =>
          sql`DELETE FROM app_user WHERE id = ${bob.userId}`.execute(s.trx),
        ),
      ).rejects.toThrow(/permission denied/);
    });

    it('never changes an account’s id or creation time, even for an administrator', async () => {
      await expect(
        t.db.withActor(admin, (s) =>
          sql`UPDATE app_user SET created_at = now() WHERE id = ${bob.userId}`.execute(s.trx),
        ),
      ).rejects.toThrow(/cannot change/);
    });
  });

  describe('settings', () => {
    it('are readable by anyone and writable only by an administrator', async () => {
      await t.db.withActor(admin, (s) => writeSetting(s, 'session.lifetime_hours', 24));
      expect(
        (await t.db.withActor(alice, (s) => readSettings(s.trx)))['session.lifetime_hours'],
      ).toBe(24);
      expect((await readSettings(t.db.global))['session.lifetime_hours']).toBe(24);

      await expect(
        t.db.withActor(alice, (s) => writeSetting(s, 'session.lifetime_hours', 1)),
      ).rejects.toThrow(/row-level security/);
      expect((await readSettings(t.db.global))['session.lifetime_hours']).toBe(24);
    });

    it('record who changed them and cannot be attributed to someone else', async () => {
      await expect(
        t.db.withActor(admin, (s) =>
          sql`INSERT INTO app_setting (key, value, updated_by)
              VALUES ('forged', '1', ${alice.userId})`.execute(s.trx),
        ),
      ).rejects.toThrow(/row-level security/);
    });
  });

  describe('audit trail', () => {
    it('accepts an event from any actor about itself', async () => {
      await t.db.withActor(alice, (s) => recordAudit(s, { action: 'test.alice' }));
      const events = await t.db.withActor(admin, (s) => listAuditEvents(s, { limit: 200 }));
      const event = events.find((e) => e.action === 'test.alice');
      expect(event?.actorId).toBe(alice.userId);
    });

    it('is readable only by an administrator', async () => {
      expect(await t.db.withActor(alice, (s) => listAuditEvents(s, { limit: 200 }))).toEqual([]);
    });

    it('cannot be written in another account’s name', async () => {
      await expect(
        t.db.withActor(alice, (s) =>
          sql`INSERT INTO audit_event (actor_id, action) VALUES (${bob.userId}, 'forged')`.execute(
            s.trx,
          ),
        ),
      ).rejects.toThrow(/row-level security/);
    });

    it('cannot be edited or erased, even by an administrator', async () => {
      await expect(
        t.db.withActor(admin, (s) => sql`UPDATE audit_event SET action = 'x'`.execute(s.trx)),
      ).rejects.toThrow(/permission denied/);
      await expect(
        t.db.withActor(admin, (s) => sql`DELETE FROM audit_event`.execute(s.trx)),
      ).rejects.toThrow(/permission denied/);
    });
  });

  describe('another Arcana installation on the same database server', () => {
    // Its login role may become arcana_app too, because the role name is
    // shared across the server, and it can connect to this database.
    it('gets nothing: no accounts, no sessions, no settings, no sign-in lookup', async () => {
      await t.db.withActor(alice, newSession);
      await t.db.withActor(admin, (s) => writeSetting(s, 'session.lifetime_hours', 48));

      await t.database.asOwner((owner) =>
        asForeignInstallation(owner, t.database.url, async (foreign) => {
          const role = await foreign.query<{ current_user: string; session_user: string }>(
            'SELECT current_user, session_user',
          );
          expect(role.rows[0]?.current_user).toBe('arcana_app');
          expect(role.rows[0]?.session_user).toMatch(/^arcana_t_foreign_/);

          const lookup = await foreign.query("SELECT * FROM auth_login_lookup('alice')");
          expect(lookup.rows).toEqual([]);

          // Claiming to be Alice, or the administrator, changes nothing.
          for (const claimed of [alice.userId, admin.userId]) {
            await foreign.query('BEGIN');
            await foreign.query("SELECT set_config('app.user_id', $1, true)", [claimed]);
            for (const table of [
              'app_user',
              'session',
              'app_setting',
              'audit_event',
              'location',
              'inventory_lot',
              'physical_copy',
              'inventory_ledger',
              'import_batch',
              'import_row',
            ]) {
              const seen = await foreign.query<{ n: string }>(`SELECT count(*) AS n FROM ${table}`);
              expect(Number(seen.rows[0]?.n), `rows visible in ${table}`).toBe(0);
            }
            await expect(
              foreign.query("INSERT INTO audit_event (actor_id, action) VALUES ($1, 'forged')", [
                claimed,
              ]),
            ).rejects.toThrow(/row-level security/);
            await foreign.query('ROLLBACK');
          }
        }),
      );

      // The same statements as this installation's own login role do see rows.
      expect((await t.db.loginLookup('alice'))?.id).toBe(alice.userId);
      expect((await visibleSessionIds(alice)).length).toBeGreaterThan(0);
    });
  });

  describe('settings with a startup value', () => {
    it('uses the startup value until an administrator saves one, then the saved value', async () => {
      // Its own installation: the saved setting stays in the database.
      const own = await startTestApp();
      try {
        const key = 'network.trusted_proxy_hops';
        const row = await own.database.asOwner((client) =>
          client.query<{ id: string }>("SELECT id FROM app_user WHERE role = 'admin'"),
        );
        const owner: Actor = { userId: row.rows[0]?.id ?? '' };
        expect((await readSettings(own.db.global))[key]).toBe(0);
        expect((await readSettings(own.db.global, { [key]: 1 }))[key]).toBe(1);

        await own.db.withActor(owner, (s) => writeSetting(s, key, 0));
        expect((await readSettings(own.db.global, { [key]: 1 }))[key]).toBe(0);
        await own.db.withActor(owner, (s) => writeSetting(s, key, 2));
        expect((await readSettings(own.db.global, { [key]: 1 }))[key]).toBe(2);
      } finally {
        await own.close();
      }
    });
  });

  describe('sign-in lookup', () => {
    it('is the only thing the application role can do without an actor', async () => {
      expect(await t.db.loginLookup('alice')).toMatchObject({ id: alice.userId });
      expect(await t.db.loginLookup('nobody')).toBeUndefined();
      const direct = await sql<{ n: string }>`SELECT count(*) AS n FROM app_user`.execute(
        t.db.global,
      );
      expect(Number(direct.rows[0]?.n)).toBe(0);
    });
  });
});
