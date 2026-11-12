import {
  FINISHES,
  isLanguageCode,
  MAX_LOT_QUANTITY,
  type Condition,
  type Finish,
  type LedgerReason,
} from '@arcana/domain';
import { sql, type RawBuilder } from 'kysely';
import type { ActorScope } from '../db/runtime.js';
import { conflict, invalid, notFound } from '../platform/errors.js';

/**
 * Lots and their ledger.
 *
 * A lot is a quantity of identical cards in one place. Every change to a
 * quantity goes through `changeQuantity`, which writes the ledger row in the
 * same statement sequence, in the caller's transaction; the database refuses
 * to commit a lot whose quantity and ledger disagree.
 *
 * Every query filters by the actor as well as relying on row-level security.
 */

/** What a lot is made of: the card, and where it is kept. */
export interface LotTarget {
  readonly printingId: string;
  readonly finish: Finish;
  readonly condition: Condition;
  readonly language: string;
  readonly locationId: string | null;
}

export interface LotView {
  id: string;
  printing: {
    printingId: string;
    oracleId: string;
    name: string;
    set: { code: string; name: string };
    collectorNumber: string;
    lang: string;
    /** YYYY-MM-DD. */
    releasedAt: string;
    rarity: string;
    finishes: string[];
    /** True when Scryfall no longer lists this printing. */
    withdrawn: boolean;
  };
  finish: Finish;
  condition: Condition;
  language: string;
  location: { id: string; name: string } | null;
  quantity: number;
  /** How many of the cards are individually identified copies. */
  copies: number;
  /** Scryfall's daily estimate for one card in this finish, as a decimal string. */
  unitPrice: string | null;
  /** quantity × unitPrice. Null when there is no price. */
  value: string | null;
  /** The latest import, not undone, that added cards to this lot. */
  lastImport: { id: string; number: number } | null;
  /**
   * Only when the list is filtered to one import: how many of the cards that
   * import added, where they joined cards already there.
   */
  importedQuantity: number | null;
  createdAt: Date;
  updatedAt: Date;
}

export interface LotRow {
  id: string;
  printing_id: string;
  finish: Finish;
  condition: Condition;
  language: string;
  location_id: string | null;
  quantity: number;
  created_at: Date;
  updated_at: Date;
  oracle_id: string;
  name: string;
  set_code: string;
  set_name: string;
  collector_number: string;
  lang: string;
  released_at: string;
  rarity: string;
  finishes: string[];
  withdrawn: boolean;
  location_name: string | null;
  unit_price: string | null;
  value: string | null;
  copies: string;
  last_import_number: number | null;
  imported_quantity: number | null;
}

/** The price of one card of a lot: Scryfall's estimate for the lot's finish. */
export const UNIT_PRICE = sql`
  CASE l.finish WHEN 'foil' THEN p.price_usd_foil
                WHEN 'etched' THEN p.price_usd_etched
                ELSE p.price_usd END`;

/** The tables a lot is read from. `l` is the lot, `p` its printing, `o` the card, `loc` its location. */
export const LOT_FROM = sql`
  inventory_lot l
  JOIN printing p ON p.printing_id = l.printing_id
  JOIN oracle_card o ON o.oracle_id = p.oracle_id
  JOIN card_set s ON s.set_code = p.set_code
  LEFT JOIN location loc ON loc.id = l.location_id`;

/**
 * Selects lots as `LotRow`. `imported` is the SQL for how many of a lot's
 * cards one import added, or NULL when the list is not about one import.
 *
 * The number of copies and the last import are subqueries in the select list
 * and not joins, on purpose: PostgreSQL then works them out only for the rows
 * that survive a LIMIT, and not for every lot in the collection.
 */
export function lotSelect(imported: RawBuilder<unknown> = sql`NULL::integer`): RawBuilder<unknown> {
  return sql`
    SELECT l.id, l.printing_id, l.finish, l.condition, l.language, l.location_id, l.quantity,
           l.created_at, l.updated_at,
           p.oracle_id, o.name, p.set_code, s.name AS set_name, p.collector_number, p.lang,
           p.released_at::text AS released_at, p.rarity, p.finishes,
           p.withdrawn_at IS NOT NULL AS withdrawn,
           loc.name AS location_name,
           (${UNIT_PRICE})::text AS unit_price,
           (l.quantity * ${UNIT_PRICE})::numeric(14,2)::text AS value,
           (SELECT count(*) FROM physical_copy c WHERE c.lot_id = l.id) AS copies,
           (SELECT max(b.number)
              FROM inventory_ledger g
              JOIN import_batch b ON b.id = g.import_batch_id
             WHERE g.lot_id = l.id AND g.reason = 'import' AND g.delta > 0
               AND b.status = 'committed'
           ) AS last_import_number,
           ${imported} AS imported_quantity
      FROM ${LOT_FROM}`;
}

function toLot(row: LotRow, importIds: ReadonlyMap<number, string>): LotView {
  const lastImport =
    row.last_import_number === null ? undefined : importIds.get(row.last_import_number);
  return {
    id: row.id,
    printing: {
      printingId: row.printing_id,
      oracleId: row.oracle_id,
      name: row.name,
      set: { code: row.set_code, name: row.set_name },
      collectorNumber: row.collector_number,
      lang: row.lang,
      releasedAt: row.released_at,
      rarity: row.rarity,
      finishes: row.finishes,
      withdrawn: row.withdrawn,
    },
    finish: row.finish,
    condition: row.condition,
    language: row.language,
    location:
      row.location_id === null ? null : { id: row.location_id, name: row.location_name ?? '' },
    quantity: row.quantity,
    copies: Number(row.copies),
    unitPrice: row.unit_price,
    value: row.value,
    lastImport:
      lastImport === undefined || row.last_import_number === null
        ? null
        : { id: lastImport, number: row.last_import_number },
    importedQuantity: row.imported_quantity,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  };
}

/** Rows from `lotSelect` as lots. Looks up, once for all of them, the imports they name by number. */
export async function toLots(scope: ActorScope, rows: readonly LotRow[]): Promise<LotView[]> {
  const numbers = [
    ...new Set(
      rows.flatMap((row) => (row.last_import_number === null ? [] : [row.last_import_number])),
    ),
  ];
  const imports =
    numbers.length === 0
      ? []
      : await scope.trx
          .selectFrom('import_batch')
          .select(['id', 'number'])
          .where('owner_id', '=', scope.actor.userId)
          .where('number', 'in', numbers)
          .execute();
  const importIds = new Map(
    imports.flatMap((batch) => (batch.number === null ? [] : [[batch.number, batch.id] as const])),
  );
  return rows.map((row) => toLot(row, importIds));
}

/**
 * Makes the actor's inventory changes take turns. Held until the transaction
 * ends. Everything that changes a quantity, moves cards or commits an import
 * takes it first, so each sees the collection as the one before left it.
 */
export async function lockInventory(scope: ActorScope): Promise<void> {
  await sql`
    SELECT pg_advisory_xact_lock(hashtextextended(${`arcana.inventory:${scope.actor.userId}`}, 0))
  `.execute(scope.trx);
}

export async function getLot(scope: ActorScope, id: string): Promise<LotView | undefined> {
  const result = await sql<LotRow>`
    ${lotSelect()}
     WHERE l.owner_id = ${scope.actor.userId} AND l.id = ${id}`.execute(scope.trx);
  return (await toLots(scope, result.rows))[0];
}

async function requireLot(scope: ActorScope, id: string): Promise<LotView> {
  const lot = await getLot(scope, id);
  if (!lot) throw notFound('Lot');
  return lot;
}

/** The lot that holds these cards in this place now, if one does. */
async function findActiveLot(
  scope: ActorScope,
  target: LotTarget,
): Promise<{ id: string; quantity: number } | undefined> {
  const { locationId } = target;
  return scope.trx
    .selectFrom('inventory_lot')
    .select(['id', 'quantity'])
    .where('owner_id', '=', scope.actor.userId)
    .where('printing_id', '=', target.printingId)
    .where('finish', '=', target.finish)
    .where('condition', '=', target.condition)
    .where('language', '=', target.language)
    .where((eb) =>
      locationId === null ? eb('location_id', 'is', null) : eb('location_id', '=', locationId),
    )
    .where('quantity', '>', 0)
    .executeTakeFirst();
}

/**
 * Changes a lot's quantity by `delta` and records why. The one place a
 * quantity is written outside the set-based import statements.
 */
async function changeQuantity(
  scope: ActorScope,
  lotId: string,
  delta: number,
  reason: LedgerReason,
): Promise<void> {
  if (delta === 0) return;
  await scope.trx
    .updateTable('inventory_lot')
    .set((eb) => ({ quantity: eb('quantity', '+', delta), updated_at: sql<Date>`now()` }))
    .where('owner_id', '=', scope.actor.userId)
    .where('id', '=', lotId)
    .execute();
  await scope.trx
    .insertInto('inventory_ledger')
    .values({ owner_id: scope.actor.userId, lot_id: lotId, delta, reason })
    .execute();
}

/** Adds cards to the lot that holds their kind in their place, making the lot if there is none. */
async function creditLot(
  scope: ActorScope,
  target: LotTarget,
  quantity: number,
  reason: LedgerReason,
): Promise<string> {
  const existing = await findActiveLot(scope, target);
  if (existing) {
    if (existing.quantity + quantity > MAX_LOT_QUANTITY) {
      throw invalid(`A lot holds at most ${MAX_LOT_QUANTITY} cards.`);
    }
    await changeQuantity(scope, existing.id, quantity, reason);
    return existing.id;
  }
  const created = await scope.trx
    .insertInto('inventory_lot')
    .values({
      owner_id: scope.actor.userId,
      printing_id: target.printingId,
      finish: target.finish,
      condition: target.condition,
      language: target.language,
      location_id: target.locationId,
      quantity: 0,
    })
    .returning('id')
    .executeTakeFirstOrThrow();
  await changeQuantity(scope, created.id, quantity, reason);
  return created.id;
}

/** Checks that a lot of these cards can exist: a real printing, in a finish it was printed in. */
async function checkTarget(scope: ActorScope, target: LotTarget): Promise<void> {
  const printing = await scope.trx
    .selectFrom('printing')
    .select(['finishes'])
    .where('printing_id', '=', target.printingId)
    .executeTakeFirst();
  if (!printing) throw notFound('Printing');
  if (!printing.finishes.includes(target.finish)) {
    const available = printing.finishes.filter((finish) =>
      (FINISHES as readonly string[]).includes(finish),
    );
    throw invalid(
      `That printing does not exist in ${target.finish}. It was printed in: ${available.join(', ')}.`,
    );
  }
  if (!isLanguageCode(target.language)) throw invalid('That is not a language known here.');
  if (target.locationId !== null) {
    const location = await scope.trx
      .selectFrom('location')
      .select('id')
      .where('owner_id', '=', scope.actor.userId)
      .where('id', '=', target.locationId)
      .executeTakeFirst();
    if (!location) throw notFound('Location');
  }
}

/** Adds cards to the collection by hand. */
export async function addCards(
  scope: ActorScope,
  target: LotTarget,
  quantity: number,
): Promise<{ lot: LotView; created: boolean }> {
  await lockInventory(scope);
  await checkTarget(scope, target);
  const before = await findActiveLot(scope, target);
  const id = await creditLot(scope, target, quantity, 'add');
  return { lot: await requireLot(scope, id), created: before === undefined };
}

/**
 * Sets how many cards a lot holds. Zero empties it; the lot stays, as the
 * record of what was there, and setting a quantity again brings it back.
 */
export async function setLotQuantity(
  scope: ActorScope,
  id: string,
  quantity: number,
): Promise<LotView> {
  await lockInventory(scope);
  const lot = await requireLot(scope, id);
  if (quantity === lot.quantity) return lot;
  if (quantity < lot.copies) {
    throw conflict(
      `${lot.copies} of these are individually identified copies. Remove or move a copy before taking the quantity below ${lot.copies}.`,
    );
  }
  if (lot.quantity === 0) {
    // An emptied lot being refilled. If the same cards have since been added
    // to this place again, they are in another lot, and that is the one to add to.
    const twin = await findActiveLot(scope, {
      printingId: lot.printing.printingId,
      finish: lot.finish,
      condition: lot.condition,
      language: lot.language,
      locationId: lot.location?.id ?? null,
    });
    if (twin) {
      if (twin.quantity + quantity > MAX_LOT_QUANTITY) {
        throw invalid(`A lot holds at most ${MAX_LOT_QUANTITY} cards.`);
      }
      await changeQuantity(scope, twin.id, quantity, 'adjust');
      return requireLot(scope, twin.id);
    }
  }
  await changeQuantity(scope, id, quantity - lot.quantity, 'adjust');
  return requireLot(scope, id);
}

export interface LotChange {
  finish?: Finish | undefined;
  condition?: Condition | undefined;
  language?: string | undefined;
  /** Null moves the cards to nowhere in particular. */
  locationId?: string | null | undefined;
}

/**
 * Changes what a whole lot is, or where it is kept. When the account already
 * holds the same cards there, the two lots become one: the cards, and any
 * individually identified copies among them, move into the lot that was
 * there, and the lot returned is that one.
 */
export async function changeLot(
  scope: ActorScope,
  id: string,
  change: LotChange,
): Promise<LotView> {
  await lockInventory(scope);
  const lot = await requireLot(scope, id);
  const { target, moves } = targetOf(lot, change);
  if (!moves) return lot;
  if (lot.quantity === 0) throw conflict('That lot is empty: there are no cards to move.');
  await checkTarget(scope, target);

  const twin = await findActiveLot(scope, target);
  if (!twin) {
    await scope.trx
      .updateTable('inventory_lot')
      .set({
        finish: target.finish,
        condition: target.condition,
        language: target.language,
        location_id: target.locationId,
        updated_at: sql<Date>`now()`,
      })
      .where('owner_id', '=', scope.actor.userId)
      .where('id', '=', id)
      .execute();
    return requireLot(scope, id);
  }

  if (twin.quantity + lot.quantity > MAX_LOT_QUANTITY) {
    throw invalid(`A lot holds at most ${MAX_LOT_QUANTITY} cards.`);
  }
  await scope.trx
    .updateTable('physical_copy')
    .set({ lot_id: twin.id, updated_at: sql<Date>`now()` })
    .where('owner_id', '=', scope.actor.userId)
    .where('lot_id', '=', id)
    .execute();
  await changeQuantity(scope, id, -lot.quantity, 'move');
  await changeQuantity(scope, twin.id, lot.quantity, 'move');
  return requireLot(scope, twin.id);
}

/** What a change would make of a lot, and whether that differs from what it is. */
function targetOf(lot: LotView, change: LotChange): { target: LotTarget; moves: boolean } {
  const target: LotTarget = {
    printingId: lot.printing.printingId,
    finish: change.finish ?? lot.finish,
    condition: change.condition ?? lot.condition,
    language: change.language ?? lot.language,
    locationId: change.locationId === undefined ? (lot.location?.id ?? null) : change.locationId,
  };
  const moves =
    target.finish !== lot.finish ||
    target.condition !== lot.condition ||
    target.language !== lot.language ||
    target.locationId !== (lot.location?.id ?? null);
  return { target, moves };
}

/**
 * Applies a request that may carry a new quantity, a change of what the lot
 * is or where it is kept, or both. With both, the quantity is that of the lot
 * the request names, and those cards are the ones that move.
 *
 * An emptied lot has no cards of its own to move, so refilling it with a move
 * puts the restored cards straight where the request says. It must not go by
 * way of the lot that has since taken the emptied lot's old place: those are
 * other cards, and they, and any identified copies among them, stay as and
 * where they are.
 */
export async function updateLot(
  scope: ActorScope,
  id: string,
  quantity: number | undefined,
  change: LotChange,
): Promise<LotView> {
  await lockInventory(scope);
  const lot = await requireLot(scope, id);
  const { target, moves } = targetOf(lot, change);
  if (quantity === undefined) return changeLot(scope, id, change);
  // Nothing moves, or nothing is left to move.
  if (!moves || quantity === 0) return setLotQuantity(scope, id, quantity);
  if (lot.quantity > 0) {
    await setLotQuantity(scope, id, quantity);
    return changeLot(scope, id, change);
  }

  // Refilling an emptied lot somewhere else, or as something else.
  await checkTarget(scope, target);
  const there = await findActiveLot(scope, target);
  if (there) {
    if (there.quantity + quantity > MAX_LOT_QUANTITY) {
      throw invalid(`A lot holds at most ${MAX_LOT_QUANTITY} cards.`);
    }
    await changeQuantity(scope, there.id, quantity, 'adjust');
    return requireLot(scope, there.id);
  }
  // Nothing of the kind is there: the emptied lot itself becomes it.
  await scope.trx
    .updateTable('inventory_lot')
    .set({
      finish: target.finish,
      condition: target.condition,
      language: target.language,
      location_id: target.locationId,
      updated_at: sql<Date>`now()`,
    })
    .where('owner_id', '=', scope.actor.userId)
    .where('id', '=', id)
    .execute();
  await changeQuantity(scope, id, quantity, 'adjust');
  return requireLot(scope, id);
}

/**
 * Moves one card out of a lot into the lot for `target`, making that lot if
 * needed, and returns the lot it went to. For an individually identified copy
 * that is given its own condition or place.
 */
export async function moveOneCard(
  scope: ActorScope,
  fromLotId: string,
  target: LotTarget,
): Promise<string> {
  await checkTarget(scope, target);
  await changeQuantity(scope, fromLotId, -1, 'move');
  return creditLot(scope, target, 1, 'move');
}

export interface LedgerEntry {
  id: string;
  delta: number;
  reason: LedgerReason;
  import: { id: string; number: number | null } | null;
  createdAt: Date;
}

/** A lot's history, newest first. Undefined when the actor has no such lot. */
export async function listLedger(
  scope: ActorScope,
  lotId: string,
  limit: number,
): Promise<LedgerEntry[] | undefined> {
  const lot = await scope.trx
    .selectFrom('inventory_lot')
    .select('id')
    .where('owner_id', '=', scope.actor.userId)
    .where('id', '=', lotId)
    .executeTakeFirst();
  if (!lot) return undefined;
  const rows = await scope.trx
    .selectFrom('inventory_ledger as g')
    .leftJoin('import_batch as b', 'b.id', 'g.import_batch_id')
    .select(['g.id', 'g.delta', 'g.reason', 'g.import_batch_id', 'b.number', 'g.created_at'])
    .where('g.owner_id', '=', scope.actor.userId)
    .where('g.lot_id', '=', lotId)
    .orderBy('g.id', 'desc')
    .limit(limit)
    .execute();
  return rows.map((row) => ({
    id: row.id,
    delta: row.delta,
    reason: row.reason,
    import: row.import_batch_id === null ? null : { id: row.import_batch_id, number: row.number },
    createdAt: row.created_at,
  }));
}
