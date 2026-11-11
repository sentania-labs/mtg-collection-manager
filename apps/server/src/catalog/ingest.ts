import type pg from 'pg';
import type { Logger } from '../platform/logger.js';
import { bulkObjects } from './bulk-stream.js';
import {
  mapScryfallCard,
  type MappedCard,
  type OracleRow,
  type PrintingRow,
  type SetRow,
} from './scryfall-card.js';

/**
 * Loads a Scryfall bulk data file into the catalog tables.
 *
 * The file is read as a stream and written in batches, each batch in its own
 * transaction, so memory use does not grow with the file and a reader never
 * waits on one long transaction. Every statement is an upsert that leaves an
 * unchanged row untouched, so loading the same file twice writes nothing the
 * second time, and a load that fails part way is safe to repeat.
 *
 * Nothing is ever deleted. A printing that is no longer in the file is marked
 * withdrawn, because inventory and decks may still refer to it.
 */

export class IngestError extends Error {
  override readonly name = 'IngestError';
}

export interface IngestCounts {
  /** Card objects in the file. */
  read: number;
  /** Card objects that could not be used. */
  skipped: number;
  setsAdded: number;
  cardsAdded: number;
  cardsChanged: number;
  printingsAdded: number;
  printingsChanged: number;
  printingsWithdrawn: number;
  cardsWithdrawn: number;
  migrationsApplied: number;
  /** What the catalog holds after the load, not counting withdrawn rows. */
  sets: number;
  cards: number;
  printings: number;
}

export interface IngestOptions {
  readonly log: Logger;
  readonly batchSize?: number;
}

const DEFAULT_BATCH_SIZE = 500;

const PRINTING_ID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** A file may contain a few objects that cannot be used. More than this and it is the wrong file. */
const MAX_SKIPPED_SHARE = 0.01;
const MAX_SKIPPED_FLOOR = 10;

/**
 * A complete Default Cards file only ever grows, give or take the few
 * printings Scryfall removes. One with fewer than this share of the printings
 * already in the catalog is truncated or is a different file, and must not
 * withdraw the rest. A gzipped file that was cut short fails before this,
 * when it is read; this is what protects against a plain one.
 */
const MIN_SHARE_OF_EXISTING = 0.9;

const UPSERT_SETS = `
  INSERT INTO card_set (set_code, name, set_type, released_at)
  SELECT x.set_code, x.name, x.set_type, x.released_at
    FROM jsonb_to_recordset($1::jsonb)
      AS x(set_code text, name text, set_type text, released_at date)
  ON CONFLICT (set_code) DO UPDATE
    SET name = EXCLUDED.name, set_type = EXCLUDED.set_type, updated_at = now()
    WHERE (card_set.name, card_set.set_type) IS DISTINCT FROM (EXCLUDED.name, EXCLUDED.set_type)
  RETURNING (xmax = 0) AS inserted`;

const ORACLE_COLUMNS = `oracle_id uuid, name text, name_search text, type_line text, mana_cost text,
  cmc double precision, colors text[], color_identity text[], oracle_text text, layout text,
  legalities jsonb, faces jsonb`;

const UPSERT_ORACLE_CARDS = `
  INSERT INTO oracle_card (oracle_id, name, name_search, type_line, mana_cost, cmc, colors,
                           color_identity, oracle_text, layout, legalities, faces)
  SELECT x.oracle_id, x.name, x.name_search, x.type_line, x.mana_cost, x.cmc, x.colors,
         x.color_identity, x.oracle_text, x.layout, x.legalities, x.faces
    FROM jsonb_to_recordset($1::jsonb) AS x(${ORACLE_COLUMNS})
  ON CONFLICT (oracle_id) DO UPDATE
    SET name = EXCLUDED.name, name_search = EXCLUDED.name_search, type_line = EXCLUDED.type_line,
        mana_cost = EXCLUDED.mana_cost, cmc = EXCLUDED.cmc, colors = EXCLUDED.colors,
        color_identity = EXCLUDED.color_identity, oracle_text = EXCLUDED.oracle_text,
        layout = EXCLUDED.layout, faces = EXCLUDED.faces,
        withdrawn_at = NULL, updated_at = now()
    WHERE (oracle_card.name, oracle_card.name_search, oracle_card.type_line, oracle_card.mana_cost,
           oracle_card.cmc, oracle_card.colors, oracle_card.color_identity, oracle_card.oracle_text,
           oracle_card.layout, oracle_card.faces, oracle_card.withdrawn_at)
      IS DISTINCT FROM
          (EXCLUDED.name, EXCLUDED.name_search, EXCLUDED.type_line, EXCLUDED.mana_cost,
           EXCLUDED.cmc, EXCLUDED.colors, EXCLUDED.color_identity, EXCLUDED.oracle_text,
           EXCLUDED.layout, EXCLUDED.faces, NULL::timestamptz)
  RETURNING oracle_id, (xmax = 0) AS inserted`;

/**
 * For an Oracle card known only from the face of a reversible card: add it if
 * the catalog has no row for it, bring it back if it was withdrawn, and
 * otherwise leave alone the fuller row an ordinary printing supplied.
 */
const INSERT_ORACLE_CARDS_FROM_FACES = `
  INSERT INTO oracle_card (oracle_id, name, name_search, type_line, mana_cost, cmc, colors,
                           color_identity, oracle_text, layout, legalities, faces)
  SELECT x.oracle_id, x.name, x.name_search, x.type_line, x.mana_cost, x.cmc, x.colors,
         x.color_identity, x.oracle_text, x.layout, x.legalities, x.faces
    FROM jsonb_to_recordset($1::jsonb) AS x(${ORACLE_COLUMNS})
  ON CONFLICT (oracle_id) DO UPDATE
    SET withdrawn_at = NULL, updated_at = now()
    WHERE oracle_card.withdrawn_at IS NOT NULL
  RETURNING oracle_id, (xmax = 0) AS inserted`;

const UPSERT_PRINTINGS = `
  INSERT INTO printing (printing_id, oracle_id, set_code, collector_number, lang, released_at,
                        rarity, finishes, games, border, frame, frame_effects, promo, promo_types,
                        digital, full_art, image_status, faces, price_usd, price_usd_foil,
                        price_usd_etched)
  SELECT x.printing_id, x.oracle_id, x.set_code, x.collector_number, x.lang, x.released_at,
         x.rarity, x.finishes, x.games, x.border, x.frame, x.frame_effects, x.promo, x.promo_types,
         x.digital, x.full_art, x.image_status, x.faces, x.price_usd, x.price_usd_foil,
         x.price_usd_etched
    FROM jsonb_to_recordset($1::jsonb)
      AS x(printing_id uuid, oracle_id uuid, set_code text, collector_number text, lang text,
           released_at date, rarity text, finishes text[], games text[], border text, frame text,
           frame_effects text[], promo boolean, promo_types text[], digital boolean,
           full_art boolean, image_status text, faces jsonb, price_usd numeric(10,2),
           price_usd_foil numeric(10,2), price_usd_etched numeric(10,2))
  ON CONFLICT (printing_id) DO UPDATE
    SET oracle_id = EXCLUDED.oracle_id, set_code = EXCLUDED.set_code,
        collector_number = EXCLUDED.collector_number, lang = EXCLUDED.lang,
        released_at = EXCLUDED.released_at, rarity = EXCLUDED.rarity,
        finishes = EXCLUDED.finishes, games = EXCLUDED.games, border = EXCLUDED.border,
        frame = EXCLUDED.frame, frame_effects = EXCLUDED.frame_effects, promo = EXCLUDED.promo,
        promo_types = EXCLUDED.promo_types, digital = EXCLUDED.digital,
        full_art = EXCLUDED.full_art, image_status = EXCLUDED.image_status,
        faces = EXCLUDED.faces, price_usd = EXCLUDED.price_usd,
        price_usd_foil = EXCLUDED.price_usd_foil, price_usd_etched = EXCLUDED.price_usd_etched,
        withdrawn_at = NULL, updated_at = now()
    WHERE (printing.oracle_id, printing.set_code, printing.collector_number, printing.lang,
           printing.released_at, printing.rarity, printing.finishes, printing.games,
           printing.border, printing.frame, printing.frame_effects, printing.promo,
           printing.promo_types, printing.digital, printing.full_art, printing.image_status,
           printing.faces, printing.price_usd, printing.price_usd_foil,
           printing.price_usd_etched, printing.withdrawn_at)
      IS DISTINCT FROM
          (EXCLUDED.oracle_id, EXCLUDED.set_code, EXCLUDED.collector_number, EXCLUDED.lang,
           EXCLUDED.released_at, EXCLUDED.rarity, EXCLUDED.finishes, EXCLUDED.games,
           EXCLUDED.border, EXCLUDED.frame, EXCLUDED.frame_effects, EXCLUDED.promo,
           EXCLUDED.promo_types, EXCLUDED.digital, EXCLUDED.full_art, EXCLUDED.image_status,
           EXCLUDED.faces, EXCLUDED.price_usd, EXCLUDED.price_usd_foil,
           EXCLUDED.price_usd_etched, NULL::timestamptz)
  RETURNING (xmax = 0) AS inserted`;

/**
 * Legality is written once the whole file has been read, because it is the
 * one thing about a card that the file does not say the same way on every
 * printing. See mergeLegalities.
 */
const UPDATE_LEGALITIES = `
  UPDATE oracle_card o SET legalities = x.legalities, updated_at = now()
    FROM jsonb_to_recordset($1::jsonb) AS x(oracle_id uuid, legalities jsonb)
   WHERE o.oracle_id = x.oracle_id AND o.legalities IS DISTINCT FROM x.legalities
  RETURNING o.oracle_id`;

const LEGALITY_CHUNK = 2000;

const MARK_SEEN = `
  INSERT INTO catalog_seen (printing_id)
  SELECT unnest($1::uuid[])
  ON CONFLICT DO NOTHING`;

interface Tally {
  inserted: number;
  updated: number;
  /** The oracle ids written, for the statements that return them. */
  oracleIds: string[];
}

async function upsert(client: pg.ClientBase, statement: string, rows: unknown[]): Promise<Tally> {
  if (rows.length === 0) return { inserted: 0, updated: 0, oracleIds: [] };
  const result = await client.query<{ inserted: boolean; oracle_id?: string }>(statement, [
    JSON.stringify(rows),
  ]);
  const inserted = result.rows.filter((row) => row.inserted).length;
  return {
    inserted,
    updated: result.rows.length - inserted,
    oracleIds: result.rows.flatMap((row) => (row.oracle_id === undefined ? [] : [row.oracle_id])),
  };
}

/** Strictest first. A status the catalog has not seen before ranks with not_legal. */
const LEGALITY_RANK: Record<string, number> = { banned: 3, restricted: 2, legal: 1, not_legal: 0 };

/**
 * Combines what two printings of one card say about its legality.
 *
 * Every format but one says the same thing on every printing. The exception
 * is Old School, where what is legal is the printing, not the card: Scryfall
 * marks a 1994 printing legal and a modern reprint of the same card not. The
 * catalog keeps one answer per card, "can this card be played in the format
 * at all", so a card is legal if any printing is, and a restriction or a ban
 * on any printing wins over that.
 */
export function mergeLegalities(
  known: Record<string, string> | undefined,
  next: Record<string, string>,
): Record<string, string> {
  if (known === undefined) return next;
  let merged = known;
  for (const [format, status] of Object.entries(next)) {
    const current = known[format];
    if (current === status) continue;
    if (current === undefined || (LEGALITY_RANK[status] ?? 0) > (LEGALITY_RANK[current] ?? 0)) {
      if (merged === known) merged = { ...known };
      merged[format] = status;
    }
  }
  return merged;
}

async function inTransaction<T>(client: pg.ClientBase, fn: () => Promise<T>): Promise<T> {
  await client.query('BEGIN');
  try {
    const result = await fn();
    await client.query('COMMIT');
    return result;
  } catch (error) {
    await client.query('ROLLBACK').catch(() => undefined);
    throw error;
  }
}

/** One statement cannot touch the same row twice, so a batch is reduced to one row per key. */
function reduceBatch(batch: MappedCard[]) {
  const sets = new Map<string, SetRow>();
  const oracles = new Map<string, OracleRow>();
  const oraclesFromFaces = new Map<string, OracleRow>();
  const printings = new Map<string, PrintingRow>();
  for (const card of batch) {
    const known = sets.get(card.set.set_code);
    if (!known || card.set.released_at < known.released_at) sets.set(card.set.set_code, card.set);
    if (card.oracleFromFace) oraclesFromFaces.set(card.oracle.oracle_id, card.oracle);
    else oracles.set(card.oracle.oracle_id, card.oracle);
    printings.set(card.printing.printing_id, card.printing);
  }
  for (const oracleId of oracles.keys()) oraclesFromFaces.delete(oracleId);
  return {
    sets: [...sets.values()],
    oracles: [...oracles.values()],
    oraclesFromFaces: [...oraclesFromFaces.values()],
    printings: [...printings.values()],
  };
}

async function count(client: pg.ClientBase, table: 'card_set' | 'oracle_card' | 'printing') {
  const live = table === 'card_set' ? '' : ' WHERE withdrawn_at IS NULL';
  const result = await client.query<{ n: string }>(`SELECT count(*) AS n FROM ${table}${live}`);
  return Number(result.rows[0]?.n ?? 0);
}

/**
 * Loads `source`, the bytes of a bulk file, gzipped or not. `client` must be a
 * dedicated connection as the role that owns the catalog tables: the load
 * keeps a temporary table on it from start to finish.
 */
export async function ingestBulkFile(
  client: pg.ClientBase,
  source: AsyncIterable<Uint8Array>,
  options: IngestOptions,
): Promise<IngestCounts> {
  const batchSize = options.batchSize ?? DEFAULT_BATCH_SIZE;
  const counts: IngestCounts = {
    read: 0,
    skipped: 0,
    setsAdded: 0,
    cardsAdded: 0,
    cardsChanged: 0,
    printingsAdded: 0,
    printingsChanged: 0,
    printingsWithdrawn: 0,
    cardsWithdrawn: 0,
    migrationsApplied: 0,
    sets: 0,
    cards: 0,
    printings: 0,
  };

  const printingsBefore = await count(client, 'printing');
  await client.query(
    'CREATE TEMP TABLE IF NOT EXISTS catalog_seen (printing_id uuid PRIMARY KEY) ON COMMIT PRESERVE ROWS',
  );
  await client.query('TRUNCATE catalog_seen');

  // What the file as a whole says about each card's legality, and which cards
  // this load has already written, so a legality change is counted once.
  const legalities = new Map<string, Record<string, string>>();
  const written = new Set<string>();

  const writeBatch = async (batch: MappedCard[]) => {
    for (const { oracle } of batch) {
      legalities.set(
        oracle.oracle_id,
        mergeLegalities(legalities.get(oracle.oracle_id), oracle.legalities),
      );
    }
    const rows = reduceBatch(batch);
    await inTransaction(client, async () => {
      const sets = await upsert(client, UPSERT_SETS, rows.sets);
      const oracles = await upsert(client, UPSERT_ORACLE_CARDS, rows.oracles);
      const fromFaces = await upsert(client, INSERT_ORACLE_CARDS_FROM_FACES, rows.oraclesFromFaces);
      const printings = await upsert(client, UPSERT_PRINTINGS, rows.printings);
      await client.query(MARK_SEEN, [rows.printings.map((printing) => printing.printing_id)]);
      for (const oracleId of [...oracles.oracleIds, ...fromFaces.oracleIds]) written.add(oracleId);
      counts.setsAdded += sets.inserted;
      counts.cardsAdded += oracles.inserted + fromFaces.inserted;
      counts.cardsChanged += oracles.updated + fromFaces.updated;
      counts.printingsAdded += printings.inserted;
      counts.printingsChanged += printings.updated;
    });
  };

  let batch: MappedCard[] = [];
  const unreadable: string[] = [];
  for await (const { lineNumber, value } of bulkObjects(source)) {
    counts.read += 1;
    const mapped = mapScryfallCard(value);
    if (!mapped.ok) {
      counts.skipped += 1;
      // The printing is in the file, even though this version of Arcana
      // cannot read it. It keeps what the catalog already has for it and is
      // not withdrawn.
      const id = (value as { id?: unknown } | null)?.id;
      if (typeof id === 'string' && PRINTING_ID.test(id)) unreadable.push(id);
      if (counts.skipped <= 5) {
        options.log.warn({ lineNumber, reason: mapped.reason }, 'catalog: skipped a card object');
      }
      continue;
    }
    batch.push(mapped.card);
    if (batch.length >= batchSize) {
      await writeBatch(batch);
      batch = [];
    }
  }
  if (batch.length > 0) await writeBatch(batch);
  if (unreadable.length > 0) await client.query(MARK_SEEN, [unreadable]);

  if (counts.read === 0) throw new IngestError('The bulk file contained no card objects.');
  if (counts.skipped > Math.max(MAX_SKIPPED_FLOOR, counts.read * MAX_SKIPPED_SHARE)) {
    throw new IngestError(
      `${counts.skipped} of ${counts.read} card objects could not be read. ` +
        'The file is not a Scryfall Default Cards file, or its format has changed.',
    );
  }
  const seen = counts.read - counts.skipped;
  if (seen < printingsBefore * MIN_SHARE_OF_EXISTING) {
    throw new IngestError(
      `The file has ${seen} printings and the catalog already has ${printingsBefore}. ` +
        'It looks incomplete, so nothing was withdrawn. Load a complete Default Cards file.',
    );
  }

  await inTransaction(client, async () => {
    const merged = [...legalities].map(([oracle_id, value]) => ({ oracle_id, legalities: value }));
    for (let start = 0; start < merged.length; start += LEGALITY_CHUNK) {
      const changed = await client.query<{ oracle_id: string }>(UPDATE_LEGALITIES, [
        JSON.stringify(merged.slice(start, start + LEGALITY_CHUNK)),
      ]);
      counts.cardsChanged += changed.rows.filter((row) => !written.has(row.oracle_id)).length;
    }

    const printings = await client.query(`
      UPDATE printing p SET withdrawn_at = now(), updated_at = now()
       WHERE p.withdrawn_at IS NULL
         AND NOT EXISTS (SELECT 1 FROM catalog_seen s WHERE s.printing_id = p.printing_id)`);
    counts.printingsWithdrawn = printings.rowCount ?? 0;

    const cards = await client.query(`
      UPDATE oracle_card o SET withdrawn_at = now(), updated_at = now()
       WHERE o.withdrawn_at IS NULL
         AND NOT EXISTS (SELECT 1 FROM printing p
                          WHERE p.oracle_id = o.oracle_id AND p.withdrawn_at IS NULL)`);
    counts.cardsWithdrawn = cards.rowCount ?? 0;

    await client.query(`
      UPDATE card_set s SET released_at = m.released_at, updated_at = now()
        FROM (SELECT set_code, min(released_at) AS released_at
                FROM printing WHERE withdrawn_at IS NULL GROUP BY set_code) m
       WHERE m.set_code = s.set_code AND s.released_at IS DISTINCT FROM m.released_at`);

    counts.migrationsApplied = await applyPrintingMigrations(client);
  });
  await client.query('TRUNCATE catalog_seen');
  // A first load adds every row at once; planning a search needs to know that now.
  await client.query('ANALYZE card_set, oracle_card, printing');

  counts.sets = await count(client, 'card_set');
  counts.cards = await count(client, 'oracle_card');
  counts.printings = await count(client, 'printing');
  return counts;
}

/**
 * Acts on Scryfall migrations that have been recorded but not applied. A
 * migration says a printing id was merged into another or deleted. It is
 * applied once that printing is no longer live in the catalog, which the load
 * above takes care of when the id leaves the bulk file.
 *
 * The catalog has nothing else to change. Tables that refer to printings
 * (inventory lots, deck entries) repoint or flag their own rows here when
 * they exist, before the migration is marked applied.
 */
export async function applyPrintingMigrations(client: pg.ClientBase): Promise<number> {
  const applied = await client.query(`
    UPDATE printing_migration m SET applied_at = now()
     WHERE m.applied_at IS NULL
       AND NOT EXISTS (SELECT 1 FROM printing p
                        WHERE p.printing_id = m.old_printing_id AND p.withdrawn_at IS NULL)`);
  return applied.rowCount ?? 0;
}
