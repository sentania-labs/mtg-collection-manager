import {
  deckTypeGroup,
  LEGALITY_STATUSES,
  type DeckTypeGroup,
  type Finish,
  type LegalityStatus,
} from '@arcana/domain';
import { sql } from 'kysely';
import type { ActorScope } from '../db/runtime.js';
import type { PrintingFace } from '../db/schema.js';

/**
 * What a deck needs to know about the cards it names: the card itself, from
 * the catalog; the printing chosen for it, or one to show when none was; and
 * how many of it the account owns.
 *
 * A deck does not reserve cards. "Owned" is every copy of the card the
 * account holds, in any printing, finish, condition and place, and two decks
 * that ask for the same four cards are both told the same four are owned.
 */

/** A printing, in as much detail as a deck list shows. */
export interface PrintingRef {
  printingId: string;
  set: { code: string; name: string };
  collectorNumber: string;
  /** YYYY-MM-DD. */
  releasedAt: string;
  /** Whether there is a picture to show for its front. */
  image: boolean;
  /** True when Scryfall no longer lists this printing. */
  withdrawn: boolean;
}

export interface PrintingInfo extends PrintingRef {
  oracleId: string;
  /** Scryfall's daily estimate for one copy: nonfoil where there is one, as a decimal string. */
  unitPrice: string | null;
}

export interface CardInfo {
  oracleId: string;
  name: string;
  typeLine: string;
  manaCost: string | null;
  cmc: number;
  colors: string[];
  layout: string;
  oracleText: string | null;
  /** The group it is listed under: Creature, Instant, Land. */
  typeGroup: DeckTypeGroup;
  /** A token, emblem or art card: never part of a deck. */
  extra: boolean;
  /** True when Scryfall no longer lists this card. */
  withdrawn: boolean;
  /** What the deck's format says about it. Null when the catalog has no word on that format. */
  legality: LegalityStatus | null;
}

/** Copies of a card the account holds in one printing and finish, across every place. */
export interface OwnedLot {
  printingId: string;
  set: { code: string; name: string };
  collectorNumber: string;
  finish: Finish;
  quantity: number;
}

export interface Owned {
  /** Every copy of the card the account holds. */
  total: number;
  /** By printing and finish, newest printing first. */
  lots: OwnedLot[];
}

interface PrintingRow {
  printing_id: string;
  oracle_id: string;
  set_code: string;
  set_name: string;
  collector_number: string;
  released_at: string;
  faces: PrintingFace[];
  withdrawn_at: Date | null;
  unit_price: string | null;
}

const PRINTING_COLUMNS = sql`
  p.printing_id, p.oracle_id, p.set_code, s.name AS set_name, p.collector_number,
  p.released_at::text AS released_at, p.faces, p.withdrawn_at,
  coalesce(p.price_usd, p.price_usd_foil, p.price_usd_etched)::text AS unit_price`;

const PRINTING_FROM = sql`printing p JOIN card_set s ON s.set_code = p.set_code`;

function toPrinting(row: PrintingRow): PrintingInfo {
  return {
    printingId: row.printing_id,
    oracleId: row.oracle_id,
    set: { code: row.set_code, name: row.set_name },
    collectorNumber: row.collector_number,
    releasedAt: row.released_at,
    image: row.faces[0]?.images != null,
    withdrawn: row.withdrawn_at !== null,
    unitPrice: row.unit_price,
  };
}

/** The part of a printing a response carries. */
export function printingRef(printing: PrintingInfo | undefined): PrintingRef | null {
  if (!printing) return null;
  return {
    printingId: printing.printingId,
    set: printing.set,
    collectorNumber: printing.collectorNumber,
    releasedAt: printing.releasedAt,
    image: printing.image,
    withdrawn: printing.withdrawn,
  };
}

function knownStatus(status: unknown): LegalityStatus {
  return (LEGALITY_STATUSES as readonly unknown[]).includes(status)
    ? (status as LegalityStatus)
    : 'not_legal';
}

/**
 * Whether the catalog has legality for a format. Scryfall lists every format
 * on every card, so one card answers for all of them. False before the first
 * card data sync.
 */
export async function formatInCatalog(scope: ActorScope, format: string): Promise<boolean> {
  const result = await sql<{ known: boolean }>`
    SELECT jsonb_exists(o.legalities, ${format}) AS known
      FROM oracle_card o
     WHERE o.withdrawn_at IS NULL
     LIMIT 1`.execute(scope.trx);
  return result.rows[0]?.known ?? false;
}

/** Every format the catalog has legality for. */
export async function catalogFormats(scope: ActorScope): Promise<string[]> {
  const row = await scope.trx
    .selectFrom('oracle_card')
    .select('legalities')
    .where('withdrawn_at', 'is', null)
    .limit(1)
    .executeTakeFirst();
  return row ? Object.keys(row.legalities).sort() : [];
}

/** Cards by id, each with what `format` says about it. */
export async function loadCards(
  scope: ActorScope,
  oracleIds: readonly string[],
  format: string,
): Promise<Map<string, CardInfo>> {
  const cards = new Map<string, CardInfo>();
  const ids = [...new Set(oracleIds)];
  if (ids.length === 0) return cards;
  const formatKnown = await formatInCatalog(scope, format);
  const result = await sql<{
    oracle_id: string;
    name: string;
    type_line: string;
    mana_cost: string | null;
    cmc: number;
    colors: string[];
    layout: string;
    oracle_text: string | null;
    extra: boolean;
    withdrawn_at: Date | null;
    status: string | null;
  }>`
    SELECT o.oracle_id, o.name, o.type_line, o.mana_cost, o.cmc, o.colors, o.layout,
           o.oracle_text, o.extra, o.withdrawn_at, o.legalities ->> ${format} AS status
      FROM oracle_card o
     WHERE o.oracle_id = ANY(${ids}::uuid[])`.execute(scope.trx);
  for (const row of result.rows) {
    cards.set(row.oracle_id, {
      oracleId: row.oracle_id,
      name: row.name,
      typeLine: row.type_line,
      manaCost: row.mana_cost,
      cmc: row.cmc,
      colors: row.colors,
      layout: row.layout,
      oracleText: row.oracle_text,
      typeGroup: deckTypeGroup(row.type_line),
      extra: row.extra,
      withdrawn: row.withdrawn_at !== null,
      legality: formatKnown ? knownStatus(row.status) : null,
    });
  }
  return cards;
}

/** Printings by id, withdrawn ones included: a deck may still name one. */
export async function loadPrintings(
  scope: ActorScope,
  printingIds: readonly string[],
): Promise<Map<string, PrintingInfo>> {
  const ids = [...new Set(printingIds)];
  if (ids.length === 0) return new Map();
  const result = await sql<PrintingRow>`
    SELECT ${PRINTING_COLUMNS}
      FROM ${PRINTING_FROM}
     WHERE p.printing_id = ANY(${ids}::uuid[])`.execute(scope.trx);
  return new Map(result.rows.map((row) => [row.printing_id, toPrinting(row)]));
}

/**
 * The printing to show for each card when the deck has chosen none: the
 * newest one printed on paper, in English where there is one.
 */
export async function loadDefaultPrintings(
  scope: ActorScope,
  oracleIds: readonly string[],
): Promise<Map<string, PrintingInfo>> {
  const ids = [...new Set(oracleIds)];
  if (ids.length === 0) return new Map();
  const result = await sql<PrintingRow>`
    SELECT DISTINCT ON (p.oracle_id) ${PRINTING_COLUMNS}
      FROM ${PRINTING_FROM}
     WHERE p.oracle_id = ANY(${ids}::uuid[]) AND p.withdrawn_at IS NULL
     ORDER BY p.oracle_id, p.digital, NOT ('paper' = ANY(p.games)), (p.lang <> 'en'),
              p.released_at DESC, p.set_code, p.collector_number, p.printing_id`.execute(scope.trx);
  return new Map(result.rows.map((row) => [row.oracle_id, toPrinting(row)]));
}

/** What the account owns of each card, across every printing and place. */
export async function loadOwned(
  scope: ActorScope,
  oracleIds: readonly string[],
): Promise<Map<string, Owned>> {
  const owned = new Map<string, Owned>();
  const ids = [...new Set(oracleIds)];
  if (ids.length === 0) return owned;
  const result = await sql<{
    oracle_id: string;
    printing_id: string;
    set_code: string;
    set_name: string;
    collector_number: string;
    finish: Finish;
    quantity: string;
  }>`
    SELECT p.oracle_id, p.printing_id, p.set_code, s.name AS set_name, p.collector_number,
           l.finish, sum(l.quantity) AS quantity
      FROM inventory_lot l
      JOIN printing p ON p.printing_id = l.printing_id
      JOIN card_set s ON s.set_code = p.set_code
     WHERE l.owner_id = ${scope.actor.userId} AND l.quantity > 0
       AND p.oracle_id = ANY(${ids}::uuid[])
     GROUP BY p.oracle_id, p.printing_id, s.name, l.finish
     ORDER BY p.released_at DESC, p.set_code, p.collector_number, p.printing_id, l.finish`.execute(
    scope.trx,
  );
  for (const row of result.rows) {
    const card = owned.get(row.oracle_id) ?? { total: 0, lots: [] };
    const quantity = Number(row.quantity);
    card.total += quantity;
    card.lots.push({
      printingId: row.printing_id,
      set: { code: row.set_code, name: row.set_name },
      collectorNumber: row.collector_number,
      finish: row.finish,
      quantity,
    });
    owned.set(row.oracle_id, card);
  }
  return owned;
}
