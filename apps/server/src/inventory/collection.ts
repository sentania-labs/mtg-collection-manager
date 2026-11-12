import { foldCardName, type Condition, type Finish } from '@arcana/domain';
import { sql, type RawBuilder } from 'kysely';
import type { ActorScope } from '../db/runtime.js';
import { notFound } from '../platform/errors.js';
import { LOT_FROM, lotSelect, toLots, UNIT_PRICE, type LotRow, type LotView } from './lots.js';

/**
 * Reading a collection: what an account owns, searched, filtered, sorted and
 * paged, either one row per card with its lots underneath or one row per lot.
 *
 * Every query filters by the actor as well as relying on row-level security.
 */

export const COLLECTION_COLORS = ['W', 'U', 'B', 'R', 'G', 'C'] as const;
export type CollectionColor = (typeof COLLECTION_COLORS)[number];

export const CARD_SORTS = ['name', 'quantity', 'type', 'value'] as const;
export const LOT_SORTS = ['name', 'quantity', 'set', 'location', 'value'] as const;
export const COLLECTION_SORTS = ['name', 'quantity', 'type', 'set', 'location', 'value'] as const;
export type CollectionSort = (typeof COLLECTION_SORTS)[number];

/**
 * The most lots listed under one card in a page of cards. A card held in more
 * (`lotCount` says how many) has the rest one request away: the same filters,
 * grouped by printing, narrowed to that card.
 */
export const MAX_LOTS_PER_CARD = 100;

export interface CollectionQuery {
  /**
   * Words to find in the card's name, its type, its set's name or its
   * location, or that are its set code or its finish. All must match.
   */
  q?: string | undefined;
  /** A set code. */
  set?: string | undefined;
  /** Cards of any of these colours; C is colourless. */
  colors?: readonly CollectionColor[] | undefined;
  finish?: Finish | undefined;
  condition?: Condition | undefined;
  language?: string | undefined;
  /** A location id, or 'none' for cards kept nowhere in particular. */
  location?: string | undefined;
  /** Only the cards one import added. */
  importId?: string | undefined;
  /** Only one card. */
  oracleId?: string | undefined;
  group: 'card' | 'printing';
  sort: CollectionSort;
  dir: 'asc' | 'desc';
  limit: number;
  offset: number;
}

export interface CollectionCard {
  oracleId: string;
  name: string;
  typeLine: string;
  manaCost: string | null;
  cmc: number;
  colors: string[];
  /** Cards of this name that match the filters. */
  quantity: number;
  /** Cards of this name in the whole collection, whatever the filters. */
  ownedTotal: number;
  /** The value of the cards that match, as a decimal string. */
  value: string;
  /** How many lots match. */
  lotCount: number;
  /** The lots that match, oldest printing first; at most MAX_LOTS_PER_CARD of them. */
  lots: LotView[];
}

export interface CollectionTotals {
  /** Every card, counting each copy. */
  cards: number;
  /** Different cards, whatever the printing. */
  distinctCards: number;
  /** Different printings, counting each finish of one as its own. */
  printings: number;
  /** Scryfall's estimate for all of it, as a decimal string. */
  value: string;
}

export interface CollectionPage {
  /** When Scryfall took the prices the values are made from. */
  pricesAsOf: Date | null;
  /** The whole collection, whatever the filters. */
  collection: CollectionTotals;
  /** What the filters match. */
  matched: {
    /** Rows across all pages: cards or lots, depending on the grouping. */
    rows: number;
    cards: number;
    lots: number;
    copies: number;
    value: string;
    /** Every copy of the matched cards in the whole collection, matching or not. */
    ownedInAll: number;
  };
  group: 'card' | 'printing';
  /** One row per card. Empty when grouped by printing. */
  cards: CollectionCard[];
  /** One row per lot. Empty when grouped by card. */
  lots: LotView[];
  hasMore: boolean;
}

interface Filtered {
  /** JOINs the filters need beyond LOT_FROM. */
  joins: RawBuilder<unknown>;
  where: RawBuilder<unknown>;
  /** How many of a lot's cards count. The lot's quantity, or what one import added of it. */
  quantity: RawBuilder<unknown>;
  /** For the lot rows: what one import added, or NULL. */
  imported: RawBuilder<unknown>;
}

async function buildFilter(scope: ActorScope, query: CollectionQuery): Promise<Filtered> {
  const owner = scope.actor.userId;
  const filters: RawBuilder<unknown>[] = [sql`l.owner_id = ${owner}`, sql`l.quantity > 0`];
  let joins = sql``;
  let quantity = sql`l.quantity`;
  let imported = sql`NULL::integer`;

  // Folded the way card names are stored, so each word is only a-z and 0-9
  // and is safe inside a LIKE pattern.
  const words = foldCardName(query.q ?? '')
    .split(' ')
    .filter((word) => word !== '');
  for (const word of words) {
    const pattern = `%${word}%`;
    filters.push(sql`(
      o.name_search LIKE ${pattern}
      OR lower(o.type_line) LIKE ${pattern}
      OR p.set_code = ${word}
      OR lower(s.name) LIKE ${pattern}
      OR lower(coalesce(loc.name, '')) LIKE ${pattern}
      OR l.finish = ${word})`);
  }
  if (query.set !== undefined) filters.push(sql`p.set_code = ${query.set.toLowerCase()}`);
  if (query.colors !== undefined && query.colors.length > 0) {
    const colored = query.colors.filter((color) => color !== 'C');
    const any: RawBuilder<unknown>[] = [];
    if (colored.length > 0) any.push(sql`o.colors && ${colored}::text[]`);
    if (query.colors.includes('C')) any.push(sql`o.colors = '{}'::text[]`);
    filters.push(sql`(${sql.join(any, sql` OR `)})`);
  }
  if (query.finish !== undefined) filters.push(sql`l.finish = ${query.finish}`);
  if (query.condition !== undefined) filters.push(sql`l.condition = ${query.condition}`);
  if (query.language !== undefined) filters.push(sql`l.language = ${query.language}`);
  if (query.location === 'none') filters.push(sql`l.location_id IS NULL`);
  else if (query.location !== undefined) filters.push(sql`l.location_id = ${query.location}`);
  if (query.oracleId !== undefined) filters.push(sql`p.oracle_id = ${query.oracleId}`);

  if (query.importId !== undefined) {
    const batch = await scope.trx
      .selectFrom('import_batch')
      .select(['id', 'status'])
      .where('owner_id', '=', owner)
      .where('id', '=', query.importId)
      .executeTakeFirst();
    if (!batch) throw notFound('Import');
    // What the import added to each lot. An import that was undone added
    // nothing that is still there; a lot it only took cards from is left out.
    joins = sql`
      JOIN LATERAL (
        SELECT coalesce(sum(g.delta), 0)::integer AS added
          FROM inventory_ledger g
         WHERE g.lot_id = l.id AND g.import_batch_id = ${query.importId}
      ) imp ON imp.added > 0`;
    quantity = sql`LEAST(l.quantity, imp.added)`;
    imported = sql`LEAST(l.quantity, imp.added)`;
  }

  return { joins, where: sql.join(filters, sql` AND `), quantity, imported };
}

const direction = (dir: 'asc' | 'desc') => (dir === 'desc' ? sql`DESC` : sql`ASC`);

function cardOrder(sort: CollectionSort, dir: 'asc' | 'desc'): RawBuilder<unknown> {
  const way = direction(dir);
  switch (sort) {
    case 'quantity':
      return sql`a.quantity ${way}, o.name, o.oracle_id`;
    case 'value':
      return sql`a.value ${way}, o.name, o.oracle_id`;
    case 'type':
      return sql`o.type_line ${way}, o.name, o.oracle_id`;
    default:
      return sql`o.name ${way}, o.oracle_id`;
  }
}

function lotOrder(sort: CollectionSort, dir: 'asc' | 'desc'): RawBuilder<unknown> {
  const way = direction(dir);
  const tie = sql`o.name, p.released_at, p.set_code, l.id`;
  switch (sort) {
    case 'quantity':
      return sql`l.quantity ${way}, ${tie}`;
    case 'value':
      return sql`(l.quantity * ${UNIT_PRICE}) ${way} NULLS LAST, ${tie}`;
    case 'set':
      return sql`p.set_code ${way}, ${tie}`;
    case 'location':
      return sql`loc.name ${way} NULLS LAST, ${tie}`;
    default:
      return sql`o.name ${way}, p.released_at, p.set_code, l.id`;
  }
}

async function pricesAsOf(scope: ActorScope): Promise<Date | null> {
  const row = await scope.trx
    .selectFrom('catalog_sync')
    .select('bulk_updated_at')
    .where('status', '=', 'succeeded')
    .orderBy('id', 'desc')
    .limit(1)
    .executeTakeFirst();
  return row?.bulk_updated_at ?? null;
}

/** The whole collection in four numbers. */
export async function collectionTotals(scope: ActorScope): Promise<CollectionTotals> {
  const result = await sql<{
    cards: string;
    distinct_cards: string;
    printings: string;
    value: string;
  }>`
    SELECT coalesce(sum(l.quantity), 0) AS cards,
           count(DISTINCT p.oracle_id) AS distinct_cards,
           count(DISTINCT (l.printing_id, l.finish)) AS printings,
           coalesce(sum(l.quantity * ${UNIT_PRICE}), 0)::numeric(14,2)::text AS value
      FROM inventory_lot l
      JOIN printing p ON p.printing_id = l.printing_id
     WHERE l.owner_id = ${scope.actor.userId} AND l.quantity > 0`.execute(scope.trx);
  const row = result.rows[0];
  return {
    cards: Number(row?.cards ?? 0),
    distinctCards: Number(row?.distinct_cards ?? 0),
    printings: Number(row?.printings ?? 0),
    value: row?.value ?? '0.00',
  };
}

interface CardRow {
  oracle_id: string;
  name: string;
  type_line: string;
  mana_cost: string | null;
  cmc: number;
  colors: string[];
  quantity: string;
  value: string;
  lots: string;
}

export async function queryCollection(
  scope: ActorScope,
  query: CollectionQuery,
): Promise<CollectionPage> {
  const owner = scope.actor.userId;
  const filter = await buildFilter(scope, query);
  // The lots the filters match, each with how many of its cards count.
  const matchedLots = sql`
    SELECT l.id, p.oracle_id, ${filter.quantity} AS quantity,
           (${filter.quantity} * ${UNIT_PRICE}) AS value
      FROM ${LOT_FROM} ${filter.joins}
     WHERE ${filter.where}`;

  const collection = await collectionTotals(scope);
  const asOf = await pricesAsOf(scope);
  const matchedResult = await sql<{
    cards: string;
    lots: string;
    copies: string;
    value: string;
    owned_in_all: string;
  }>`
    WITH f AS (${matchedLots})
    SELECT count(DISTINCT f.oracle_id) AS cards,
           count(*) AS lots,
           coalesce(sum(f.quantity), 0) AS copies,
           coalesce(sum(f.value), 0)::numeric(14,2)::text AS value,
           (SELECT coalesce(sum(l2.quantity), 0)
              FROM inventory_lot l2
              JOIN printing p2 ON p2.printing_id = l2.printing_id
             WHERE l2.owner_id = ${owner}
               AND p2.oracle_id IN (SELECT f2.oracle_id FROM f f2)) AS owned_in_all
      FROM f`.execute(scope.trx);
  const totals = matchedResult.rows[0];
  const matched = {
    rows: 0,
    cards: Number(totals?.cards ?? 0),
    lots: Number(totals?.lots ?? 0),
    copies: Number(totals?.copies ?? 0),
    value: totals?.value ?? '0.00',
    ownedInAll: Number(totals?.owned_in_all ?? 0),
  };
  const page = { pricesAsOf: asOf, collection, group: query.group };

  if (query.group === 'printing') {
    const rows = await sql<LotRow>`
      ${lotSelect(filter.imported)} ${filter.joins}
       WHERE ${filter.where}
       ORDER BY ${lotOrder(query.sort, query.dir)}
       LIMIT ${query.limit + 1} OFFSET ${query.offset}`.execute(scope.trx);
    return {
      ...page,
      matched: { ...matched, rows: matched.lots },
      cards: [],
      lots: await toLots(scope, rows.rows.slice(0, query.limit)),
      hasMore: rows.rows.length > query.limit,
    };
  }

  const cardRows = await sql<CardRow>`
    WITH f AS (${matchedLots})
    SELECT o.oracle_id, o.name, o.type_line, o.mana_cost, o.cmc, o.colors,
           a.quantity, a.value::numeric(14,2)::text AS value, a.lots
      FROM (SELECT f.oracle_id, sum(f.quantity) AS quantity, coalesce(sum(f.value), 0) AS value,
                   count(*) AS lots
              FROM f GROUP BY f.oracle_id) a
      JOIN oracle_card o ON o.oracle_id = a.oracle_id
     ORDER BY ${cardOrder(query.sort, query.dir)}
     LIMIT ${query.limit + 1} OFFSET ${query.offset}`.execute(scope.trx);
  const shown = cardRows.rows.slice(0, query.limit);
  const oracleIds = shown.map((row) => row.oracle_id);

  const lotsByCard = new Map<string, LotView[]>(oracleIds.map((oracleId) => [oracleId, []]));
  const ownedByCard = new Map<string, number>();
  if (oracleIds.length > 0) {
    // The first so many lots of each card, picked by id before anything
    // about them is worked out.
    const lotOrder = sql`p.released_at, p.set_code, p.collector_number, l.finish, l.condition, l.id`;
    const lots = await sql<LotRow>`
      WITH ranked AS (
        SELECT l.id, row_number() OVER (PARTITION BY p.oracle_id ORDER BY ${lotOrder}) AS position
          FROM ${LOT_FROM} ${filter.joins}
         WHERE ${filter.where} AND p.oracle_id = ANY(${oracleIds}::uuid[]))
      ${lotSelect(filter.imported)} ${filter.joins}
       WHERE l.owner_id = ${owner}
         AND l.id IN (SELECT r.id FROM ranked r WHERE r.position <= ${MAX_LOTS_PER_CARD})
       ORDER BY ${lotOrder}`.execute(scope.trx);
    for (const lot of await toLots(scope, lots.rows)) {
      lotsByCard.get(lot.printing.oracleId)?.push(lot);
    }

    const owned = await sql<{ oracle_id: string; quantity: string }>`
      SELECT p.oracle_id, sum(l.quantity) AS quantity
        FROM inventory_lot l
        JOIN printing p ON p.printing_id = l.printing_id
       WHERE l.owner_id = ${owner} AND l.quantity > 0 AND p.oracle_id = ANY(${oracleIds}::uuid[])
       GROUP BY p.oracle_id`.execute(scope.trx);
    for (const row of owned.rows) ownedByCard.set(row.oracle_id, Number(row.quantity));
  }

  return {
    ...page,
    matched: { ...matched, rows: matched.cards },
    cards: shown.map((row) => ({
      oracleId: row.oracle_id,
      name: row.name,
      typeLine: row.type_line,
      manaCost: row.mana_cost,
      cmc: row.cmc,
      colors: row.colors,
      quantity: Number(row.quantity),
      ownedTotal: ownedByCard.get(row.oracle_id) ?? 0,
      value: row.value,
      lotCount: Number(row.lots),
      lots: lotsByCard.get(row.oracle_id) ?? [],
    })),
    lots: [],
    hasMore: cardRows.rows.length > query.limit,
  };
}

export interface CollectionSet {
  code: string;
  name: string;
  /** Cards the account owns from the set. */
  cards: number;
}

/** The sets the account owns cards from, for a filter to offer. Newest first. */
export async function collectionSets(scope: ActorScope): Promise<CollectionSet[]> {
  const result = await sql<{ set_code: string; name: string; cards: string }>`
    SELECT s.set_code, s.name, sum(l.quantity) AS cards
      FROM inventory_lot l
      JOIN printing p ON p.printing_id = l.printing_id
      JOIN card_set s ON s.set_code = p.set_code
     WHERE l.owner_id = ${scope.actor.userId} AND l.quantity > 0
     GROUP BY s.set_code
     ORDER BY s.released_at DESC NULLS LAST, s.set_code`.execute(scope.trx);
  return result.rows.map((row) => ({
    code: row.set_code,
    name: row.name,
    cards: Number(row.cards),
  }));
}
