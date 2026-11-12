import {
  foldCardName,
  LEGALITY_STATUSES,
  type ImageSize,
  type LegalityStatus,
} from '@arcana/domain';
import { sql, type Kysely, type RawBuilder } from 'kysely';
import type { ActorScope } from '../db/runtime.js';
import type {
  CatalogSyncStatus,
  CatalogSyncTrigger,
  GlobalTables,
  OracleFace,
  PrintingFace,
} from '../db/schema.js';

/**
 * Reading the catalog. Everything here runs as the application role, which
 * can only read these tables, and needs no actor: card data belongs to no
 * account.
 *
 * Search runs on the local catalog. Scryfall is never asked on a user's
 * behalf.
 */

type Db = Kysely<GlobalTables>;

export interface PrintingView {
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
  games: string[];
  digital: boolean;
  promo: boolean;
  promoTypes: string[];
  border: string;
  frame: string;
  frameEffects: string[];
  fullArt: boolean;
  imageStatus: string;
  /** One entry per side with its own picture; `image` says whether there is one to show. */
  faces: { name: string; artist: string | null; image: boolean }[];
  prices: {
    usd: string | null;
    usdFoil: string | null;
    usdEtched: string | null;
    /** When Scryfall took these prices. They are an estimate, a day old at best. */
    asOf: Date | null;
  };
  /** True when Scryfall no longer lists this printing. */
  withdrawn: boolean;
  /** The printing Scryfall merged this one into, if it did. */
  replacedBy: string | null;
}

export interface CardSummary {
  oracleId: string;
  name: string;
  typeLine: string;
  manaCost: string | null;
  cmc: number;
  colors: string[];
  colorIdentity: string[];
  layout: string;
  /** A token, emblem or art card: collected, but never part of a deck. */
  extra: boolean;
  printingCount: number;
  printings?: PrintingView[];
}

export interface CardDetail extends CardSummary {
  oracleText: string | null;
  faces: OracleFace[];
  legalities: Record<string, LegalityStatus>;
  withdrawn: boolean;
}

export interface CardSearch {
  /** Part of a card name, as typed. */
  q?: string | undefined;
  /** Words to find in the rules text. */
  text?: string | undefined;
  /** Part of the type line. */
  type?: string | undefined;
  /** Only cards playable in this format. */
  format?: string | undefined;
  extras: boolean;
  includePrintings: boolean;
  limit: number;
  offset: number;
}

export interface CardSearchResult {
  cards: CardSummary[];
  hasMore: boolean;
  /** True when nothing matched as typed and these are the nearest names instead. */
  fuzzy: boolean;
}

interface CardRow {
  oracle_id: string;
  name: string;
  type_line: string;
  mana_cost: string | null;
  cmc: number;
  colors: string[];
  color_identity: string[];
  layout: string;
  extra: boolean;
  printing_count: string;
}

interface CardDetailRow extends CardRow {
  oracle_text: string | null;
  faces: OracleFace[];
  legalities: Record<string, LegalityStatus>;
  withdrawn_at: Date | null;
}

interface PrintingRow {
  printing_id: string;
  oracle_id: string;
  name: string;
  set_code: string;
  set_name: string;
  collector_number: string;
  lang: string;
  released_at: string;
  rarity: string;
  finishes: string[];
  games: string[];
  border: string;
  frame: string;
  frame_effects: string[];
  promo: boolean;
  promo_types: string[];
  digital: boolean;
  full_art: boolean;
  image_status: string;
  faces: PrintingFace[];
  price_usd: string | null;
  price_usd_foil: string | null;
  price_usd_etched: string | null;
  withdrawn_at: Date | null;
  replaced_by: string | null;
}

const CARD_COLUMNS = sql`
  o.oracle_id, o.name, o.type_line, o.mana_cost, o.cmc, o.colors, o.color_identity, o.layout,
  o.extra`;

const PRINTING_COUNT = sql`
  (SELECT count(*) FROM printing p
    WHERE p.oracle_id = o.oracle_id AND p.withdrawn_at IS NULL) AS printing_count`;

const PRINTING_SELECT = sql`
  SELECT p.printing_id, p.oracle_id, o.name, p.set_code, s.name AS set_name,
         p.collector_number, p.lang, p.released_at::text AS released_at, p.rarity, p.finishes,
         p.games, p.border, p.frame, p.frame_effects, p.promo, p.promo_types, p.digital,
         p.full_art, p.image_status, p.faces, p.price_usd, p.price_usd_foil, p.price_usd_etched,
         p.withdrawn_at,
         CASE WHEN p.withdrawn_at IS NOT NULL THEN
           (SELECT m.new_printing_id FROM printing_migration m
             WHERE m.old_printing_id = p.printing_id AND m.strategy = 'merge'
             ORDER BY m.performed_at DESC LIMIT 1)
         END AS replaced_by
    FROM printing p
    JOIN card_set s ON s.set_code = p.set_code
    JOIN oracle_card o ON o.oracle_id = p.oracle_id`;

/** Newest first; within a set, in collector-number order ("9" before "10", "10a" after "10"). */
const PRINTING_ORDER = sql`
  ORDER BY p.released_at DESC, p.set_code,
           NULLIF(regexp_replace(p.collector_number, '\\D', '', 'g'), '')::numeric NULLS LAST,
           p.collector_number, p.printing_id`;

/**
 * What a format says about a card, as one of the statuses the API promises.
 * The catalog normalises statuses when it loads them, but what is stored is
 * still data from outside: a status this version does not know, or none at
 * all, is reported as not_legal instead of failing the whole response.
 */
function knownStatus(status: unknown): LegalityStatus {
  return (LEGALITY_STATUSES as readonly unknown[]).includes(status)
    ? (status as LegalityStatus)
    : 'not_legal';
}

function toSummary(row: CardRow): CardSummary {
  return {
    oracleId: row.oracle_id,
    name: row.name,
    typeLine: row.type_line,
    manaCost: row.mana_cost,
    cmc: row.cmc,
    colors: row.colors,
    colorIdentity: row.color_identity,
    layout: row.layout,
    extra: row.extra,
    printingCount: Number(row.printing_count),
  };
}

function toPrinting(row: PrintingRow, pricesAsOf: Date | null): PrintingView {
  return {
    printingId: row.printing_id,
    oracleId: row.oracle_id,
    name: row.name,
    set: { code: row.set_code, name: row.set_name },
    collectorNumber: row.collector_number,
    lang: row.lang,
    releasedAt: row.released_at,
    rarity: row.rarity,
    finishes: row.finishes,
    games: row.games,
    digital: row.digital,
    promo: row.promo,
    promoTypes: row.promo_types,
    border: row.border,
    frame: row.frame,
    frameEffects: row.frame_effects,
    fullArt: row.full_art,
    imageStatus: row.image_status,
    faces: row.faces.map((face) => ({
      name: face.name,
      artist: face.artist,
      image: face.images !== null,
    })),
    prices: {
      usd: row.price_usd,
      usdFoil: row.price_usd_foil,
      usdEtched: row.price_usd_etched,
      asOf: pricesAsOf,
    },
    withdrawn: row.withdrawn_at !== null,
    replacedBy: row.replaced_by,
  };
}

/** When the prices in the catalog were taken: the date on the last bulk file loaded. */
export async function pricesAsOf(db: Db): Promise<Date | null> {
  const row = await db
    .selectFrom('catalog_sync')
    .select('bulk_updated_at')
    .where('status', '=', 'succeeded')
    .orderBy('id', 'desc')
    .limit(1)
    .executeTakeFirst();
  return row?.bulk_updated_at ?? null;
}

async function printingsOf(db: Db, oracleIds: string[]): Promise<Map<string, PrintingView[]>> {
  const byCard = new Map<string, PrintingView[]>(oracleIds.map((oracleId) => [oracleId, []]));
  if (oracleIds.length === 0) return byCard;
  const [rows, asOf] = await Promise.all([
    sql<PrintingRow>`
      ${PRINTING_SELECT}
       WHERE p.oracle_id = ANY(${oracleIds}::uuid[]) AND p.withdrawn_at IS NULL
      ${PRINTING_ORDER}`.execute(db),
    pricesAsOf(db),
  ]);
  for (const row of rows.rows) byCard.get(row.oracle_id)?.push(toPrinting(row, asOf));
  return byCard;
}

/** Every printing Scryfall still lists of each of several cards, newest first within a card. */
export async function listPrintingsOfCards(db: Db, oracleIds: string[]): Promise<PrintingView[]> {
  const byCard = await printingsOf(db, [...new Set(oracleIds)]);
  return [...byCard.values()].flat();
}

export async function searchCards(db: Db, search: CardSearch): Promise<CardSearchResult> {
  const name = search.q === undefined ? undefined : foldCardName(search.q);
  // Something was typed, and none of it is a letter or a digit.
  if (name === '') return { cards: [], hasMore: false, fuzzy: false };

  const filters: RawBuilder<unknown>[] = [sql`o.withdrawn_at IS NULL`];
  if (search.text !== undefined) {
    filters.push(sql`o.text_search @@ websearch_to_tsquery('english', ${search.text})`);
  }
  if (search.type !== undefined) {
    const pattern = `%${search.type.toLowerCase().replace(/[\\%_]/g, '\\$&')}%`;
    filters.push(sql`lower(o.type_line) LIKE ${pattern}`);
  }
  if (search.format !== undefined) {
    filters.push(sql`o.legalities ->> ${search.format} IN ('legal', 'restricted')`);
  }
  if (!search.extras) filters.push(sql`NOT o.extra`);

  const run = async (match: RawBuilder<unknown> | undefined, order: RawBuilder<unknown>) => {
    const where = sql.join(match ? [...filters, match] : filters, sql` AND `);
    // One more than asked for, to know whether there is another page. The
    // printing count is not a sort key, so PostgreSQL works it out only for
    // the rows that survive the LIMIT.
    return sql<CardRow>`
      SELECT ${CARD_COLUMNS}, ${PRINTING_COUNT}
        FROM oracle_card o
       WHERE ${where}
       ORDER BY ${order}
       LIMIT ${search.limit + 1} OFFSET ${search.offset}`.execute(db);
  };

  const anyCard = async (match: RawBuilder<unknown>) => {
    const where = sql.join([...filters, match], sql` AND `);
    const found = await sql`SELECT 1 FROM oracle_card o WHERE ${where} LIMIT 1`.execute(db);
    return found.rows.length > 0;
  };

  let fuzzy = false;
  let rows: CardRow[];
  if (name === undefined) {
    rows = (await run(undefined, sql`o.name, o.oracle_id`)).rows;
  } else {
    // The folded name holds only a-z, 0-9 and spaces, so it is a safe LIKE pattern.
    const exactness = sql`
      CASE WHEN o.name_search = ${name} THEN 0
           WHEN o.name_search LIKE ${`${name}%`} THEN 1
           WHEN o.name_search LIKE ${`% ${name}%`} THEN 2
           ELSE 3 END`;
    rows = (
      await run(
        sql`o.name_search LIKE ${`%${name}%`}`,
        sql`${exactness}, o.extra, length(o.name_search), o.name, o.oracle_id`,
      )
    ).rows;
    // Nearest names are offered when no name contains what was typed, on
    // every page alike. An empty page past the first only means that if some
    // name does contain it: this page is then simply beyond the last one.
    const nothingContains =
      rows.length === 0 &&
      name.length >= 3 &&
      (search.offset === 0 || !(await anyCard(sql`o.name_search LIKE ${`%${name}%`}`)));
    if (nothingContains) {
      rows = (
        await run(
          sql`(o.name_search % ${name} OR ${name} <% o.name_search)`,
          // Close to the whole name, and close to some run of whole words in
          // it: a slip in a full name and a slip in its first few words both
          // find their card. Whole words, so "Lightning Bolt // Lightning
          // Bolt", an art card, is no nearer to "lightnign bolt" than
          // Lightning Bolt is, and the real card is listed first.
          sql`similarity(o.name_search, ${name}) + strict_word_similarity(${name}, o.name_search) DESC,
              o.extra, o.name, o.oracle_id`,
        )
      ).rows;
      fuzzy = rows.length > 0;
    }
  }

  const hasMore = rows.length > search.limit;
  const cards = rows.slice(0, search.limit).map(toSummary);
  if (search.includePrintings) {
    const printings = await printingsOf(
      db,
      cards.map((card) => card.oracleId),
    );
    for (const card of cards) card.printings = printings.get(card.oracleId) ?? [];
  }
  return { cards, hasMore, fuzzy };
}

export async function getCard(db: Db, oracleId: string): Promise<CardDetail | undefined> {
  const result = await sql<CardDetailRow>`
    SELECT ${CARD_COLUMNS}, o.oracle_text, o.faces, o.legalities, o.withdrawn_at, ${PRINTING_COUNT}
      FROM oracle_card o
     WHERE o.oracle_id = ${oracleId}`.execute(db);
  const row = result.rows[0];
  if (!row) return undefined;
  return {
    ...toSummary(row),
    oracleText: row.oracle_text,
    faces: row.faces,
    legalities: Object.fromEntries(
      Object.entries(row.legalities).map(([format, status]) => [format, knownStatus(status)]),
    ),
    withdrawn: row.withdrawn_at !== null,
  };
}

/** Every printing of a card that Scryfall still lists, newest first. */
export async function listPrintings(db: Db, oracleId: string): Promise<PrintingView[] | undefined> {
  const known = await db
    .selectFrom('oracle_card')
    .select('oracle_id')
    .where('oracle_id', '=', oracleId)
    .executeTakeFirst();
  if (!known) return undefined;
  return (await printingsOf(db, [oracleId])).get(oracleId) ?? [];
}

/** One printing by id, including one that has been withdrawn. */
export async function getPrinting(db: Db, printingId: string): Promise<PrintingView | undefined> {
  const [rows, asOf] = await Promise.all([
    sql<PrintingRow>`${PRINTING_SELECT} WHERE p.printing_id = ${printingId}`.execute(db),
    pricesAsOf(db),
  ]);
  const row = rows.rows[0];
  return row ? toPrinting(row, asOf) : undefined;
}

/** The printings with a set code and collector number, as printed on the card. */
export async function findPrintings(
  db: Db,
  key: { set: string; number: string; lang?: string | undefined },
): Promise<PrintingView[]> {
  const lang = key.lang === undefined ? sql`` : sql`AND p.lang = ${key.lang.toLowerCase()}`;
  const [rows, asOf] = await Promise.all([
    sql<PrintingRow>`
      ${PRINTING_SELECT}
       WHERE p.set_code = ${key.set.toLowerCase()} AND p.collector_number = ${key.number}
         AND p.withdrawn_at IS NULL ${lang}
      ${PRINTING_ORDER}`.execute(db),
    pricesAsOf(db),
  ]);
  return rows.rows.map((row) => toPrinting(row, asOf));
}

/** Where Scryfall keeps one side's picture, or undefined when there is none to show. */
export async function getImageSource(
  db: Db,
  printingId: string,
  face: number,
  size: ImageSize,
): Promise<{ found: false } | { found: true; url: string | undefined }> {
  const row = await db
    .selectFrom('printing')
    .select('faces')
    .where('printing_id', '=', printingId)
    .executeTakeFirst();
  if (!row) return { found: false };
  return { found: true, url: row.faces[face]?.images?.[size] };
}

export interface SetView {
  code: string;
  name: string;
  setType: string;
  releasedAt: string | null;
  printingCount: number;
}

export async function listSets(db: Db): Promise<SetView[]> {
  const result = await sql<{
    set_code: string;
    name: string;
    set_type: string;
    released_at: string | null;
    printing_count: string;
  }>`
    SELECT s.set_code, s.name, s.set_type, s.released_at::text AS released_at,
           count(p.printing_id) AS printing_count
      FROM card_set s
      LEFT JOIN printing p ON p.set_code = s.set_code AND p.withdrawn_at IS NULL
     GROUP BY s.set_code
     ORDER BY s.released_at DESC NULLS LAST, s.set_code`.execute(db);
  return result.rows.map((row) => ({
    code: row.set_code,
    name: row.name,
    setType: row.set_type,
    releasedAt: row.released_at,
    printingCount: Number(row.printing_count),
  }));
}

/**
 * The formats the catalog knows. Scryfall lists every format on every card,
 * so one card's legalities name them all.
 */
export async function listFormats(db: Db): Promise<string[]> {
  const row = await db
    .selectFrom('oracle_card')
    .select('legalities')
    .where('withdrawn_at', 'is', null)
    .limit(1)
    .executeTakeFirst();
  return row ? Object.keys(row.legalities).sort() : [];
}

export interface LegalityCheck {
  format: string;
  cards: { oracleId: string; name: string; status: LegalityStatus }[];
  /** Ids that are not in the catalog. */
  unknown: string[];
}

/** What one format says about each of a list of cards. Undefined for a format the catalog lacks. */
export async function checkLegality(
  db: Db,
  format: string,
  oracleIds: string[],
): Promise<LegalityCheck | undefined> {
  if (!(await listFormats(db)).includes(format)) return undefined;
  const wanted = [...new Set(oracleIds)];
  const result = await sql<{ oracle_id: string; name: string; status: LegalityStatus | null }>`
    SELECT o.oracle_id, o.name, o.legalities ->> ${format} AS status
      FROM oracle_card o
     WHERE o.oracle_id = ANY(${wanted}::uuid[])
     ORDER BY o.name, o.oracle_id`.execute(db);
  const found = new Set(result.rows.map((row) => row.oracle_id));
  return {
    format,
    cards: result.rows.map((row) => ({
      oracleId: row.oracle_id,
      name: row.name,
      status: knownStatus(row.status),
    })),
    unknown: wanted.filter((oracleId) => !found.has(oracleId)),
  };
}

// ---------------------------------------------------------------------------
// Sync record
// ---------------------------------------------------------------------------

export interface SyncView {
  id: string;
  trigger: CatalogSyncTrigger;
  status: CatalogSyncStatus;
  force: boolean;
  requestedBy: string | null;
  requestedAt: Date;
  startedAt: Date | null;
  finishedAt: Date | null;
  /** Scryfall's timestamp on the bulk file this run loaded or found unchanged. */
  bulkUpdatedAt: Date | null;
  source: string | null;
  counts: Record<string, number>;
  error: string | null;
}

const SYNC_COLUMNS = [
  'id',
  'trigger',
  'status',
  'force',
  'requested_by',
  'requested_at',
  'started_at',
  'finished_at',
  'bulk_updated_at',
  'source',
  'counts',
  'error',
] as const;

interface SyncRow {
  id: string;
  trigger: CatalogSyncTrigger;
  status: CatalogSyncStatus;
  force: boolean;
  requested_by: string | null;
  requested_at: Date;
  started_at: Date | null;
  finished_at: Date | null;
  bulk_updated_at: Date | null;
  source: string | null;
  counts: Record<string, number>;
  error: string | null;
}

function toSync(row: SyncRow): SyncView {
  return {
    id: row.id,
    trigger: row.trigger,
    status: row.status,
    force: row.force,
    requestedBy: row.requested_by,
    requestedAt: row.requested_at,
    startedAt: row.started_at,
    finishedAt: row.finished_at,
    bulkUpdatedAt: row.bulk_updated_at,
    source: row.source,
    counts: row.counts,
    error: row.error,
  };
}

/** Sync runs, newest first. */
export async function listSyncs(db: Db, limit: number): Promise<SyncView[]> {
  const rows = await db
    .selectFrom('catalog_sync')
    .select(SYNC_COLUMNS)
    .orderBy('id', 'desc')
    .limit(limit)
    .execute();
  return rows.map(toSync);
}

export interface CatalogStatus {
  /** Scryfall's timestamp on the card data in the catalog. Null before the first load. */
  dataAsOf: Date | null;
  /** When a sync last finished, whatever its outcome. */
  lastCheckedAt: Date | null;
  /** True while a sync is waiting or running. */
  syncing: boolean;
  sets: number;
  cards: number;
  printings: number;
}

export async function getCatalogStatus(db: Db): Promise<CatalogStatus> {
  const [loaded, checked, outstanding] = await Promise.all([
    db
      .selectFrom('catalog_sync')
      .select(['bulk_updated_at', 'counts'])
      .where('status', '=', 'succeeded')
      .orderBy('id', 'desc')
      .limit(1)
      .executeTakeFirst(),
    db
      .selectFrom('catalog_sync')
      .select('finished_at')
      .where('finished_at', 'is not', null)
      .orderBy('id', 'desc')
      .limit(1)
      .executeTakeFirst(),
    db
      .selectFrom('catalog_sync')
      .select('id')
      .where('status', 'in', ['queued', 'running'])
      .limit(1)
      .executeTakeFirst(),
  ]);
  return {
    dataAsOf: loaded?.bulk_updated_at ?? null,
    lastCheckedAt: checked?.finished_at ?? null,
    syncing: outstanding !== undefined,
    sets: loaded?.counts.sets ?? 0,
    cards: loaded?.counts.cards ?? 0,
    printings: loaded?.counts.printings ?? 0,
  };
}

/**
 * Asks for a sync. Only one can be waiting or running; asking again while one
 * is returns that one. The database lets only an administrator do this.
 */
export async function requestSync(
  scope: ActorScope,
  force: boolean,
): Promise<{ sync: SyncView; created: boolean }> {
  for (;;) {
    const created = await scope.trx
      .insertInto('catalog_sync')
      .values({ trigger: 'manual', status: 'queued', requested_by: scope.actor.userId, force })
      .onConflict((conflict) => conflict.doNothing())
      .returning(SYNC_COLUMNS)
      .executeTakeFirst();
    if (created) return { sync: toSync(created), created: true };
    const outstanding = await scope.trx
      .selectFrom('catalog_sync')
      .select(SYNC_COLUMNS)
      .where('status', 'in', ['queued', 'running'])
      .orderBy('id', 'desc')
      .limit(1)
      .executeTakeFirst();
    if (outstanding) return { sync: toSync(outstanding), created: false };
  }
}
