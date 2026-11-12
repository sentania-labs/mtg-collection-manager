import { sql } from 'kysely';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { Actor, ActorScope } from '../src/db/runtime.js';
import { createCopy } from '../src/inventory/copies.js';
import { addCards, changeLot, setLotQuantity } from '../src/inventory/lots.js';
import { startTestApp, type TestApp } from './support/app.js';
import { loadSample, sampleCards } from './support/catalog.js';
import { printingFinder } from './support/inventory.js';

/**
 * What the database itself guarantees about inventory, whatever the
 * application does. These tests never go through HTTP: they write raw SQL as
 * the application role, the way a mistake in application code would.
 */
describe('inventory invariants', () => {
  let t: TestApp;
  let alice: Actor;
  let bob: Actor;
  let nullRod: string;
  let forceOfWill: string;

  let places = 0;

  const asAlice = <T>(fn: (scope: ActorScope) => Promise<T>) => t.db.withActor(alice, fn);
  const newLocation = (name: string) =>
    asAlice(
      async (scope) =>
        (
          await sql<{ id: string }>`
            INSERT INTO location (owner_id, name) VALUES (${alice.userId}, ${name})
            RETURNING id`.execute(scope.trx)
        ).rows[0]?.id ?? '',
    );
  /** A lot of Alice's that no other test has touched: each is in a place of its own. */
  const newLot = async (quantity: number, printingId = nullRod) => {
    const locationId = await newLocation(`Place ${++places}`);
    return asAlice(
      async (scope) =>
        (
          await addCards(
            scope,
            { printingId, finish: 'nonfoil', condition: 'NM', language: 'en', locationId },
            quantity,
          )
        ).lot,
    );
  };
  const quantityOf = async (lotId: string) =>
    (
      await asAlice((scope) =>
        sql<{ quantity: number }>`SELECT quantity FROM inventory_lot WHERE id = ${lotId}`.execute(
          scope.trx,
        ),
      )
    ).rows[0]?.quantity;

  beforeAll(async () => {
    t = await startTestApp();
    await loadSample(t.database);
    const printing = printingFinder(await sampleCards());
    nullRod = printing('Null Rod', 'wth', '154');
    forceOfWill = printing('Force of Will', 'all', '28');
    alice = { userId: (await t.createUser('alice')).id };
    bob = { userId: (await t.createUser('bob')).id };
  });

  afterAll(async () => {
    await t.close();
  });

  describe('a lot’s quantity is the sum of its ledger', () => {
    it('refuses to commit a quantity changed without a ledger row', async () => {
      const lot = await newLot(2);
      await expect(
        asAlice((scope) =>
          sql`UPDATE inventory_lot SET quantity = 5 WHERE id = ${lot.id}`.execute(scope.trx),
        ),
      ).rejects.toThrow(/holds 5 but its ledger adds up to 2/);
      expect(await quantityOf(lot.id)).toBe(2);
    });

    it('refuses to commit a ledger row without the quantity to match', async () => {
      const lot = await newLot(2);
      await expect(
        asAlice((scope) =>
          sql`INSERT INTO inventory_ledger (owner_id, lot_id, delta, reason)
              VALUES (${alice.userId}, ${lot.id}, 3, 'adjust')`.execute(scope.trx),
        ),
      ).rejects.toThrow(/holds 2 but its ledger adds up to 5/);
    });

    it('refuses to commit a new lot that arrives with cards and no ledger', async () => {
      await expect(
        asAlice((scope) =>
          sql`INSERT INTO inventory_lot
                (owner_id, printing_id, finish, condition, language, quantity)
              VALUES (${alice.userId}, ${forceOfWill}, 'nonfoil', 'HP', 'en', 4)`.execute(
            scope.trx,
          ),
        ),
      ).rejects.toThrow(/its ledger adds up to 0/);
    });

    it('accepts the two written together, in either order', async () => {
      const lot = await newLot(2);
      await asAlice(async (scope) => {
        await sql`INSERT INTO inventory_ledger (owner_id, lot_id, delta, reason)
                  VALUES (${alice.userId}, ${lot.id}, 3, 'adjust')`.execute(scope.trx);
        await sql`UPDATE inventory_lot SET quantity = 5 WHERE id = ${lot.id}`.execute(scope.trx);
      });
      await asAlice(async (scope) => {
        await sql`UPDATE inventory_lot SET quantity = 1 WHERE id = ${lot.id}`.execute(scope.trx);
        await sql`INSERT INTO inventory_ledger (owner_id, lot_id, delta, reason)
                  VALUES (${alice.userId}, ${lot.id}, -4, 'adjust')`.execute(scope.trx);
      });
      expect(await quantityOf(lot.id)).toBe(1);
    });

    it('holds for every lot after adding, adjusting, moving, emptying and refilling', async () => {
      const box = await newLocation('Box');
      const a = await newLot(3, forceOfWill);
      await asAlice((scope) => setLotQuantity(scope, a.id, 7));
      const moved = await asAlice((scope) => changeLot(scope, a.id, { locationId: box }));
      // Another lot of the same cards, then both moved to the same place: one lot.
      const b = await newLot(2, forceOfWill);
      const merged = await asAlice((scope) => changeLot(scope, b.id, { locationId: box }));
      expect(merged).toMatchObject({ id: moved.id, quantity: 9 });
      await asAlice((scope) => setLotQuantity(scope, merged.id, 0));
      await asAlice((scope) => setLotQuantity(scope, merged.id, 2));

      const unbalanced = await asAlice((scope) =>
        sql<{ n: string }>`
          SELECT count(*) AS n FROM inventory_lot l
           WHERE l.quantity <> (SELECT coalesce(sum(g.delta), 0)
                                  FROM inventory_ledger g WHERE g.lot_id = l.id)`.execute(
          scope.trx,
        ),
      );
      expect(Number(unbalanced.rows[0]?.n)).toBe(0);
    });
  });

  describe('the ledger', () => {
    it('cannot be edited or erased', async () => {
      await newLot(1);
      await expect(
        asAlice((scope) => sql`UPDATE inventory_ledger SET delta = 99`.execute(scope.trx)),
      ).rejects.toThrow(/permission denied/);
      await expect(
        asAlice((scope) => sql`DELETE FROM inventory_ledger`.execute(scope.trx)),
      ).rejects.toThrow(/permission denied/);
    });

    it('refuses a change of nothing, an unknown reason, and an import with no import', async () => {
      const lot = await newLot(1);
      const insert = (delta: number, reason: string) =>
        asAlice((scope) =>
          sql`INSERT INTO inventory_ledger (owner_id, lot_id, delta, reason)
              VALUES (${alice.userId}, ${lot.id}, ${delta}, ${reason})`.execute(scope.trx),
        );
      await expect(insert(0, 'adjust')).rejects.toThrow(/inventory_ledger_delta_check/);
      await expect(insert(1, 'because')).rejects.toThrow(/inventory_ledger_reason_check/);
      await expect(insert(1, 'import')).rejects.toThrow(/inventory_ledger_batch_check/);
    });
  });

  describe('a lot', () => {
    it('cannot be deleted, so its history cannot be orphaned', async () => {
      const lot = await newLot(1);
      await expect(
        asAlice((scope) => sql`DELETE FROM inventory_lot WHERE id = ${lot.id}`.execute(scope.trx)),
      ).rejects.toThrow(/permission denied/);
    });

    it('cannot hold fewer than no cards', async () => {
      const lot = await newLot(1);
      await expect(
        asAlice(async (scope) => {
          await sql`UPDATE inventory_lot SET quantity = -1 WHERE id = ${lot.id}`.execute(scope.trx);
        }),
      ).rejects.toThrow(/inventory_lot_quantity_check/);
    });

    it('is the only lot of its cards in its place, among lots that hold cards', async () => {
      const lot = await newLot(1);
      await expect(
        asAlice(async (scope) => {
          const twin = await sql<{ id: string }>`
            INSERT INTO inventory_lot
              (owner_id, printing_id, finish, condition, language, location_id, quantity)
            VALUES (${alice.userId}, ${nullRod}, 'nonfoil', 'NM', 'en', ${lot.location?.id}, 1)
            RETURNING id`.execute(scope.trx);
          await sql`INSERT INTO inventory_ledger (owner_id, lot_id, delta, reason)
                    VALUES (${alice.userId}, ${twin.rows[0]?.id}, 1, 'add')`.execute(scope.trx);
        }),
      ).rejects.toThrow(/inventory_lot_key/);
    });

    it('refuses a finish, condition or language that is not one', async () => {
      const insert = (finish: string, condition: string, language: string) =>
        asAlice((scope) =>
          sql`INSERT INTO inventory_lot (owner_id, printing_id, finish, condition, language, quantity)
              VALUES (${alice.userId}, ${forceOfWill}, ${finish}, ${condition}, ${language}, 0)`.execute(
            scope.trx,
          ),
        );
      await expect(insert('glossy', 'NM', 'en')).rejects.toThrow(/inventory_lot_finish_check/);
      await expect(insert('foil', 'PERFECT', 'en')).rejects.toThrow(
        /inventory_lot_condition_check/,
      );
      await expect(insert('foil', 'NM', 'English')).rejects.toThrow(/inventory_lot_language_check/);
    });

    it('cannot be put in another account’s location', async () => {
      const bobs = await t.db.withActor(
        bob,
        async (scope) =>
          (
            await sql<{ id: string }>`
              INSERT INTO location (owner_id, name) VALUES (${bob.userId}, 'Bob’s box')
              RETURNING id`.execute(scope.trx)
          ).rows[0]?.id ?? '',
      );
      const lot = await newLot(1, forceOfWill);
      // Alice names Bob's location. The composite foreign key looks for it
      // among Alice's locations and does not find it.
      await expect(
        asAlice((scope) =>
          sql`UPDATE inventory_lot SET location_id = ${bobs} WHERE id = ${lot.id}`.execute(
            scope.trx,
          ),
        ),
      ).rejects.toThrow(/inventory_lot_location_fkey/);
    });
  });

  describe('identified copies', () => {
    it('cannot outnumber the cards in their lot, whatever the application allows', async () => {
      const lot = await newLot(1, forceOfWill);
      await asAlice((scope) => createCopy(scope, lot.id, { label: 'One', note: null }));
      await expect(
        asAlice((scope) =>
          sql`INSERT INTO physical_copy (owner_id, lot_id, label)
              VALUES (${alice.userId}, ${lot.id}, 'Two')`.execute(scope.trx),
        ),
      ).rejects.toThrow(/holds 1 but has 2 individually identified copies/);
    });

    it('keep their lot from being emptied under them', async () => {
      const lot = await newLot(2, forceOfWill);
      await asAlice((scope) => createCopy(scope, lot.id, { label: 'Kept', note: null }));
      await asAlice((scope) => createCopy(scope, lot.id, { label: 'Kept too', note: null }));
      await expect(
        asAlice(async (scope) => {
          await sql`UPDATE inventory_lot SET quantity = quantity - 1 WHERE id = ${lot.id}`.execute(
            scope.trx,
          );
          await sql`INSERT INTO inventory_ledger (owner_id, lot_id, delta, reason)
                    VALUES (${alice.userId}, ${lot.id}, -1, 'adjust')`.execute(scope.trx);
        }),
      ).rejects.toThrow(/individually identified copies/);
    });

    it('cannot belong to another account’s lot', async () => {
      const lot = await newLot(1, forceOfWill);
      await expect(
        t.db.withActor(bob, (scope) =>
          sql`INSERT INTO physical_copy (owner_id, lot_id, label)
              VALUES (${bob.userId}, ${lot.id}, 'Mine now')`.execute(scope.trx),
        ),
      ).rejects.toThrow(/physical_copy_lot_fkey/);
    });
  });

  describe('locations', () => {
    it('cannot contain themselves, however the rows are written', async () => {
      const ids = await asAlice(async (scope) => {
        const insert = async (name: string, parent: string | null) =>
          (
            await sql<{ id: string }>`
              INSERT INTO location (owner_id, name, parent_id)
              VALUES (${alice.userId}, ${name}, ${parent}) RETURNING id`.execute(scope.trx)
          ).rows[0]?.id ?? '';
        const a = await insert('A', null);
        const b = await insert('B', a);
        const c = await insert('C', b);
        return { a, c };
      });
      await expect(
        asAlice((scope) =>
          sql`UPDATE location SET parent_id = ${ids.c} WHERE id = ${ids.a}`.execute(scope.trx),
        ),
      ).rejects.toThrow(/cannot be inside itself/);
    });
  });

  describe('imports', () => {
    it('keep a committed batch from being deleted while the ledger names it', async () => {
      const response = await (async () => {
        const user = await t.createUser('carol');
        const preview = await user.client.request('POST', '/imports', {
          text: '1 Null Rod (WTH) 154',
        });
        const id = preview.json<{ import: { id: string } }>().import.id;
        await user.client.request('POST', `/imports/${id}/commit`, {});
        return { actor: { userId: user.id }, id };
      })();
      await expect(
        t.db.withActor(response.actor, (scope) =>
          sql`DELETE FROM import_batch WHERE id = ${response.id}`.execute(scope.trx),
        ),
      ).rejects.toThrow(/inventory_ledger_batch_fkey/);
    });

    it('number committed batches and nothing else', async () => {
      await expect(
        asAlice((scope) =>
          sql`INSERT INTO import_batch (owner_id, source_format, file_sha256, mode, number)
              VALUES (${alice.userId}, 'text', ${'0'.repeat(64)}, 'add', 1)`.execute(scope.trx),
        ),
      ).rejects.toThrow(/import_batch_committed_check/);
    });
  });
});
