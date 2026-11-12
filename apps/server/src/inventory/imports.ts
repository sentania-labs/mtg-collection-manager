import { createHash } from 'node:crypto';
import {
  foldCardName,
  foldLocationName,
  foundInReconciling,
  LOCATION_NAME_MAX,
  MAX_LOT_QUANTITY,
  needsPrinting,
  parseImport,
  placedLotKey,
  reconcileImport,
  resolveLine,
  type CandidateCard,
  type CandidatePrinting,
  type Condition,
  type ExistingLot,
  type Finish,
  type ImportFormat,
  type ImportIssue,
  type ImportMode,
  type ImportRowStatus,
  type ImportSuggestion,
  type LineFix,
  type LocationKind,
  type LineLookup,
  type ParsedLine,
  type ReconcileInput,
  type Resolution,
} from '@arcana/domain';
import { sql, type Kysely } from 'kysely';
import { searchCards } from '../catalog/queries.js';
import type { ActorScope } from '../db/runtime.js';
import type { GlobalTables, ImportBatchStatus, ImportBatchSummary } from '../db/schema.js';
import { AppError, conflict, invalid, notFound } from '../platform/errors.js';
import { lockInventory } from './lots.js';

/**
 * Importing a collection: preview, fix, commit, undo.
 *
 * Two phases. A preview reads the file, decides what every line means against
 * the catalog, works out what committing it would do to the collection, and
 * stores all of that as a batch and its rows. A commit applies the stored
 * rows in one transaction. It never reads the file again: what was previewed
 * is what is applied, or nothing is.
 *
 * Every query filters by the actor as well as relying on row-level security.
 */

export interface ImportView {
  id: string;
  /** "Import #3", counted per account. Null until the batch is committed. */
  number: number | null;
  status: ImportBatchStatus;
  format: ImportFormat;
  filename: string | null;
  mode: ImportMode;
  /** Where the cards go. Null: nowhere in particular. */
  location: { id: string; name: string } | null;
  summary: ImportBatchSummary;
  /**
   * The locations the file's own lines named that the account did not have:
   * the names a preview would make, the ones a commit made, and the ones
   * undoing it then removed because nothing was left in them.
   */
  locations: {
    toCreate: string[];
    created: { id: string; name: string }[];
    removed: string[];
  };
  /**
   * An earlier import of this exact file that is still in the collection.
   * Committing this one in `add` mode would count those cards twice.
   */
  duplicateOf: { id: string; number: number; committedAt: Date } | null;
  createdAt: Date;
  committedAt: Date | null;
  undoneAt: Date | null;
}

export interface ImportRowView {
  line: number;
  /** The line as it is in the file. */
  text: string;
  /** What the file says, as it says it. */
  file: {
    name: string;
    set: string;
    collectorNumber: string;
    quantity: string;
    finish: string;
    condition: string;
    language: string;
    /** The location the file gives for the line. Empty when it gives none. */
    location: string;
  };
  status: ImportRowStatus;
  /**
   * Where this line's cards go, once the line is going to be imported (null
   * for a line that is skipped). `fromFile` is true when the file named the
   * place and false when the import's own choice applies; `name` is null for
   * nowhere in particular. `willCreate` is true while the location is yet to
   * be made.
   */
  destination: {
    id: string | null;
    name: string | null;
    fromFile: boolean;
    willCreate: boolean;
  } | null;
  /** The earlier line this one repeats. Its quantity is counted there. */
  combinedInto: number | null;
  card: { oracleId: string; name: string } | null;
  printing: {
    printingId: string;
    set: { code: string; name: string };
    collectorNumber: string;
    lang: string;
    releasedAt: string;
    finishes: string[];
  } | null;
  finish: Finish | null;
  condition: Condition | null;
  language: string | null;
  quantity: number | null;
  /** Why the line needs attention, as a stable code and in words. */
  issue: ImportIssue | null;
  message: string | null;
  suggestion: ImportSuggestion | null;
  /** What the account chose for this line. Empty when nothing was. */
  fix: LineFix;
  /** The lot the cards join or joined, when there is one. */
  lotId: string | null;
  /** What the account holds of this card here before the import; null on a skipped line. */
  owned: number | null;
  /** This line's quantity plus the lines combined into it. */
  effectiveQuantity: number | null;
  /** The change this line makes to the quantity owned. */
  delta: number;
}

export const ROW_FILTERS = ['all', 'ready', 'attention', 'combined'] as const;
export type RowFilter = (typeof ROW_FILTERS)[number];

/** Previews nobody committed are removed after this long, when the account next previews a file. */
const ABANDONED_PREVIEW_DAYS = 7;
const CHUNK = 500;
/**
 * How many unknown names of one file the nearest name is looked up for. Each
 * is a search of the catalog; a file in the wrong format is all unknown names.
 */
const MAX_SUGGESTIONS = 50;

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;

function chunks<T>(items: readonly T[], size = CHUNK): T[][] {
  const out: T[][] = [];
  for (let at = 0; at < items.length; at += size) out.push(items.slice(at, at + size));
  return out;
}

/** The same file pasted with other line endings, or with a byte-order mark, is the same file. */
function fileHash(text: string): string {
  const normal = text
    .replace(/^\uFEFF/, '')
    .replace(/\r\n?/g, '\n')
    .trim();
  return createHash('sha256').update(normal).digest('hex');
}

// ---------------------------------------------------------------------------
// The catalog, as far as an import needs it
// ---------------------------------------------------------------------------

interface CandidateRow {
  printing_id: string;
  oracle_id: string;
  set_code: string;
  collector_number: string;
  lang: string;
  finishes: string[];
  digital: boolean;
}

/** Cards by id, each with the printings Scryfall still lists. */
export async function loadCards(
  scope: ActorScope,
  oracleIds: readonly string[],
): Promise<Map<string, CandidateCard>> {
  const cards = new Map<
    string,
    { oracleId: string; name: string; printings: CandidatePrinting[] }
  >();
  for (const ids of chunks([...new Set(oracleIds)])) {
    const names = await scope.trx
      .selectFrom('oracle_card')
      .select(['oracle_id', 'name'])
      .where('oracle_id', 'in', ids)
      .execute();
    for (const row of names) {
      cards.set(row.oracle_id, { oracleId: row.oracle_id, name: row.name, printings: [] });
    }
    const printings = await sql<CandidateRow>`
      SELECT p.printing_id, p.oracle_id, p.set_code, p.collector_number, p.lang, p.finishes,
             p.digital
        FROM printing p
       WHERE p.oracle_id = ANY(${ids}::uuid[]) AND p.withdrawn_at IS NULL
       ORDER BY p.released_at DESC, p.set_code, p.collector_number, p.printing_id`.execute(
      scope.trx,
    );
    for (const row of printings.rows) {
      cards.get(row.oracle_id)?.printings.push({
        printingId: row.printing_id,
        oracleId: row.oracle_id,
        setCode: row.set_code,
        collectorNumber: row.collector_number,
        lang: row.lang,
        finishes: row.finishes,
        digital: row.digital,
      });
    }
  }
  return cards;
}

/**
 * Printings by the Scryfall id a file gives for them. An id Scryfall has
 * since merged into another printing finds that printing.
 */
async function printingsById(
  scope: ActorScope,
  ids: readonly string[],
): Promise<Map<string, { printingId: string; oracleId: string }>> {
  const found = new Map<string, { printingId: string; oracleId: string }>();
  for (const chunk of chunks(ids)) {
    const rows = await sql<{ id: string; printing_id: string; oracle_id: string }>`
      SELECT p.printing_id AS id, p.printing_id, p.oracle_id, 0 AS rank
        FROM printing p
       WHERE p.printing_id = ANY(${chunk}::uuid[]) AND p.withdrawn_at IS NULL
      UNION ALL
      SELECT m.old_printing_id AS id, n.printing_id, n.oracle_id, 1 AS rank
        FROM printing_migration m
        JOIN printing n ON n.printing_id = m.new_printing_id AND n.withdrawn_at IS NULL
       WHERE m.strategy = 'merge' AND m.old_printing_id = ANY(${chunk}::uuid[])
       ORDER BY rank`.execute(scope.trx);
    for (const row of rows.rows) {
      if (!found.has(row.id)) {
        found.set(row.id, { printingId: row.printing_id, oracleId: row.oracle_id });
      }
    }
  }
  return found;
}

/**
 * Cards by name, as files write names: the whole name, or for a card with two
 * faces only the front one. Returns card ids by folded name. Where a real
 * card and a token or art card share a name, the real card is meant.
 */
export async function cardsByName(
  scope: ActorScope,
  folded: readonly string[],
): Promise<Map<string, string[]>> {
  const matches = new Map<string, { oracleId: string; extra: boolean }[]>();
  const add = (name: string, oracleId: string, extra: boolean) => {
    const list = matches.get(name) ?? [];
    if (!list.some((match) => match.oracleId === oracleId)) list.push({ oracleId, extra });
    matches.set(name, list);
  };

  for (const names of chunks(folded)) {
    const rows = await sql<{ oracle_id: string; name_search: string; extra: boolean }>`
      SELECT o.oracle_id, o.name_search, o.extra
        FROM oracle_card o
       WHERE o.withdrawn_at IS NULL AND o.name_search = ANY(${names}::text[])`.execute(scope.trx);
    for (const row of rows.rows) add(row.name_search, row.oracle_id, row.extra);
  }

  // "Delver of Secrets" for "Delver of Secrets // Insectile Aberration": the
  // cards whose folded name is the line's name, a space, and more. Written as
  // a range for each name, which the index on name_search can answer; a LIKE
  // against a list of patterns would read every card for every chunk. A
  // folded name holds only a-z, 0-9 and spaces, and "!" is the character
  // after the space.
  const unmatched = folded.filter((name) => !matches.has(name));
  const wanted = new Set(unmatched);
  for (const names of chunks(unmatched)) {
    const rows = await sql<{ oracle_id: string; name: string; extra: boolean }>`
      SELECT o.oracle_id, o.name, o.extra
        FROM unnest(${names}::text[]) AS n(name)
        JOIN oracle_card o
          ON o.name_search ~>=~ (n.name || ' ') AND o.name_search ~<~ (n.name || '!')
       WHERE o.withdrawn_at IS NULL`.execute(scope.trx);
    for (const row of rows.rows) {
      const front = foldCardName(row.name.split(' // ')[0] ?? '');
      if (row.name.includes(' // ') && wanted.has(front)) add(front, row.oracle_id, row.extra);
    }
  }

  return new Map(
    [...matches].map(([name, found]) => {
      const real = found.filter((match) => !match.extra);
      return [name, (real.length > 0 ? real : found).map((match) => match.oracleId)];
    }),
  );
}

/** Looks every line up in the catalog. Returns what `resolveLine` needs, by line number. */
async function lookupLines(
  scope: ActorScope,
  entries: readonly { line: ParsedLine; fix: LineFix }[],
): Promise<Map<number, LineLookup>> {
  const usable = entries.filter(({ line }) => !line.unreadable && !line.proxy);
  const chosen = usable.filter(({ fix }) => fix.oracleId !== undefined);
  const open = usable.filter(({ fix }) => fix.oracleId === undefined);

  const byId = await printingsById(scope, [
    ...new Set(open.map(({ line }) => line.scryfallId).filter((id) => UUID.test(id))),
  ]);
  const named = open.filter(({ line }) => !byId.has(line.scryfallId));
  const names = new Map(named.map(({ line }) => [line.lineNo, foldCardName(line.name)]));
  const byName = await cardsByName(
    scope,
    [...new Set(names.values())].filter((name) => name !== ''),
  );

  const cards = await loadCards(scope, [
    ...chosen.flatMap(({ fix }) => (fix.oracleId === undefined ? [] : [fix.oracleId])),
    ...[...byId.values()].map((match) => match.oracleId),
    ...[...byName.values()].flat(),
  ]);
  const cardsOf = (oracleIds: readonly string[]) =>
    oracleIds.flatMap((oracleId) => {
      const card = cards.get(oracleId);
      return card ? [card] : [];
    });

  // The nearest name is worth a query only for names that matched nothing,
  // and only so many of them: a file in the wrong format is all such names.
  // The catalog tables are among those the actor's transaction can read.
  const catalog = scope.trx as unknown as Kysely<GlobalTables>;
  const nearest = new Map<string, { oracleId: string; name: string } | undefined>();
  for (const { line } of named) {
    const name = names.get(line.lineNo) ?? '';
    if (name === '' || byName.has(name) || nearest.has(name)) continue;
    if (nearest.size >= MAX_SUGGESTIONS) break;
    const result = await searchCards(catalog, {
      q: line.name,
      extras: true,
      includePrintings: false,
      limit: 1,
      offset: 0,
    });
    const card = result.cards[0];
    nearest.set(name, card && { oracleId: card.oracleId, name: card.name });
  }

  const lookups = new Map<number, LineLookup>();
  for (const { line, fix } of entries) {
    if (fix.oracleId !== undefined) {
      lookups.set(line.lineNo, { cards: cardsOf([fix.oracleId]) });
      continue;
    }
    const id = byId.get(line.scryfallId);
    if (id) {
      lookups.set(line.lineNo, { cards: cardsOf([id.oracleId]), idPrintingId: id.printingId });
      continue;
    }
    const name = names.get(line.lineNo) ?? '';
    lookups.set(line.lineNo, {
      cards: cardsOf(byName.get(name) ?? []),
      nearest: nearest.get(name),
    });
  }
  return lookups;
}

// ---------------------------------------------------------------------------
// Reconciliation
// ---------------------------------------------------------------------------

interface BatchRow {
  id: string;
  number: number | null;
  source_format: ImportFormat;
  filename: string | null;
  file_sha256: string;
  mode: ImportMode;
  location_id: string | null;
  status: ImportBatchStatus;
  summary: ImportBatchSummary;
  created_at: Date;
  committed_at: Date | null;
  undone_at: Date | null;
  location_name: string | null;
  duplicate_id: string | null;
  duplicate_number: number | null;
  duplicate_committed_at: Date | null;
}

function toImport(row: BatchRow): ImportView {
  return {
    id: row.id,
    number: row.number,
    status: row.status,
    format: row.source_format,
    filename: row.filename,
    mode: row.mode,
    location:
      row.location_id === null ? null : { id: row.location_id, name: row.location_name ?? '' },
    summary: row.summary,
    locations: {
      toCreate: row.summary.locationsToCreate ?? [],
      created: row.summary.createdLocations ?? [],
      removed: row.summary.removedLocations ?? [],
    },
    duplicateOf:
      row.duplicate_id === null ||
      row.duplicate_number === null ||
      row.duplicate_committed_at === null
        ? null
        : {
            id: row.duplicate_id,
            number: row.duplicate_number,
            committedAt: row.duplicate_committed_at,
          },
    createdAt: row.created_at,
    committedAt: row.committed_at,
    undoneAt: row.undone_at,
  };
}

const BATCH_SELECT = sql`
  SELECT b.id, b.number, b.source_format, b.filename, b.file_sha256, b.mode, b.location_id,
         b.status, b.summary, b.created_at, b.committed_at, b.undone_at,
         loc.name AS location_name,
         d.id AS duplicate_id, d.number AS duplicate_number,
         d.committed_at AS duplicate_committed_at
    FROM import_batch b
    LEFT JOIN location loc ON loc.id = b.location_id
    LEFT JOIN LATERAL (
      SELECT x.id, x.number, x.committed_at
        FROM import_batch x
       WHERE x.owner_id = b.owner_id AND x.file_sha256 = b.file_sha256
         AND x.status = 'committed' AND x.id <> b.id
       ORDER BY x.number DESC
       LIMIT 1) d ON true`;

export async function getImport(scope: ActorScope, id: string): Promise<ImportView | undefined> {
  const result = await sql<BatchRow>`
    ${BATCH_SELECT}
     WHERE b.owner_id = ${scope.actor.userId} AND b.id = ${id}`.execute(scope.trx);
  const row = result.rows[0];
  return row && toImport(row);
}

async function requireImport(scope: ActorScope, id: string): Promise<ImportView> {
  const found = await getImport(scope, id);
  if (!found) throw notFound('Import');
  return found;
}

/**
 * Imports that were committed, newest first, including ones since undone.
 * With `previews`, previews not yet committed come first.
 */
export async function listImports(
  scope: ActorScope,
  options: { previews: boolean; limit: number },
): Promise<ImportView[]> {
  const status = options.previews ? sql`true` : sql`b.status <> 'preview'`;
  const result = await sql<BatchRow>`
    ${BATCH_SELECT}
     WHERE b.owner_id = ${scope.actor.userId} AND ${status}
     ORDER BY b.number DESC NULLS FIRST, b.created_at DESC
     LIMIT ${options.limit}`.execute(scope.trx);
  return result.rows.map(toImport);
}

async function collectionSize(scope: ActorScope): Promise<number> {
  const result = await sql<{ cards: string }>`
    SELECT coalesce(sum(l.quantity), 0) AS cards
      FROM inventory_lot l
     WHERE l.owner_id = ${scope.actor.userId}`.execute(scope.trx);
  return Number(result.rows[0]?.cards ?? 0);
}

/**
 * The lots the account holds in the given places, of the given printings, by
 * where they are and what they hold. A place is a location's id, or null for
 * nowhere in particular.
 */
async function existingLots(
  scope: ActorScope,
  locationIds: readonly (string | null)[],
  printingIds: readonly string[],
): Promise<Map<string, ExistingLot>> {
  const lots = new Map<string, ExistingLot>();
  const places = locationIds.filter((id): id is string => id !== null);
  const nowhere = locationIds.includes(null);
  if (places.length === 0 && !nowhere) return lots;
  for (const ids of chunks([...new Set(printingIds)])) {
    const rows = await sql<{
      id: string;
      location_id: string | null;
      printing_id: string;
      finish: Finish;
      condition: Condition;
      language: string;
      quantity: number;
      copies: string;
    }>`
      SELECT l.id, l.location_id, l.printing_id, l.finish, l.condition, l.language, l.quantity,
             (SELECT count(*) FROM physical_copy c WHERE c.lot_id = l.id) AS copies
        FROM inventory_lot l
       WHERE l.owner_id = ${scope.actor.userId} AND l.quantity > 0
         AND (l.location_id = ANY(${places}::uuid[]) OR (${nowhere} AND l.location_id IS NULL))
         AND l.printing_id = ANY(${ids}::uuid[])`.execute(scope.trx);
    for (const row of rows.rows) {
      lots.set(
        placedLotKey(row.location_id ?? '', {
          printingId: row.printing_id,
          finish: row.finish,
          condition: row.condition,
          language: row.language,
        }),
        { lotId: row.id, quantity: row.quantity, copies: Number(row.copies) },
      );
    }
  }
  return lots;
}

/** What reconciliation writes on a row. */
interface Reconciled {
  line_no: number;
  status: ImportRowStatus;
  combined_into: number | null;
  lot_id: string | null;
  lot_quantity_before: number | null;
  effective_quantity: number | null;
  delta: number;
  issue: ImportIssue | null;
  message: string | null;
  place_name: string | null;
  place_id: string | null;
  place_new: boolean;
}

/** A row as reconciliation reads it: what it resolved to, and what was last written on it. */
interface ResolvedRow extends Reconciled {
  printing_id: string | null;
  finish: Finish | null;
  condition: Condition | null;
  language: string | null;
  quantity: number | null;
  /** The location the file gave this line. Empty when it gave none. */
  location: string;
}

/** The location a stored line names. Lines stored before files could name one name none. */
function lineLocation(raw: ParsedLine): string {
  return (raw as Partial<ParsedLine>).location ?? '';
}

/** The place of a location the import will make, in the form reconciliation compares places. */
const newPlace = (folded: string) => `new:${folded}`;

/** Where each line of a batch goes, worked out against the account's locations as they are now. */
interface Placing {
  /** Per line number: the place key, and what is stored on the row. */
  readonly byLine: ReadonlyMap<
    number,
    {
      place: string;
      name: string | null;
      id: string | null;
      isNew: boolean;
      locationId: string | null;
    }
  >;
}

/**
 * Matches the locations the file names against the account's own, ignoring
 * case and the white space around a name. A name the account has none of is
 * to be made, in the spelling of its first line. Where several locations
 * share a name (one inside another), the top-level one is meant, then the
 * oldest. Only the actor's own locations are ever read.
 */
async function placeLines(
  scope: ActorScope,
  batchLocationId: string | null,
  rows: readonly ResolvedRow[],
): Promise<Placing> {
  const named = rows.filter((row) => foldLocationName(row.location) !== '');
  const known = new Map<string, { id: string; name: string }>();
  if (named.length > 0) {
    const locations = await scope.trx
      .selectFrom('location')
      .select(['id', 'name', 'parent_id', 'created_at'])
      .where('owner_id', '=', scope.actor.userId)
      .orderBy(sql`parent_id IS NOT NULL`)
      .orderBy('created_at')
      .orderBy('id')
      .execute();
    for (const location of locations) {
      const key = foldLocationName(location.name);
      if (!known.has(key)) known.set(key, { id: location.id, name: location.name });
    }
  }
  const spelling = new Map<string, string>();
  const byLine = new Map<
    number,
    {
      place: string;
      name: string | null;
      id: string | null;
      isNew: boolean;
      locationId: string | null;
    }
  >();
  for (const row of rows) {
    const key = foldLocationName(row.location);
    if (key === '') {
      byLine.set(row.line_no, {
        place: batchLocationId ?? '',
        name: null,
        id: null,
        isNew: false,
        locationId: batchLocationId,
      });
      continue;
    }
    const found = known.get(key);
    if (found) {
      byLine.set(row.line_no, {
        place: found.id,
        name: found.name,
        id: found.id,
        isNew: false,
        locationId: found.id,
      });
      continue;
    }
    const name = spelling.get(key) ?? row.location.trim();
    spelling.set(key, name);
    byLine.set(row.line_no, {
      place: newPlace(key),
      name,
      id: null,
      isNew: true,
      locationId: null,
    });
  }
  return { byLine };
}

function reconcileInput(row: ResolvedRow, place: string): ReconcileInput {
  // What reconciliation itself found last time is about the collection and
  // not the line; it is worked out afresh each time.
  const issue = row.issue !== null && foundInReconciling(row.issue) ? null : row.issue;
  if (
    issue === null &&
    row.printing_id !== null &&
    row.finish !== null &&
    row.condition !== null &&
    row.language !== null &&
    row.quantity !== null
  ) {
    return {
      lineNo: row.line_no,
      place,
      lot: {
        printingId: row.printing_id,
        finish: row.finish,
        condition: row.condition,
        language: row.language,
        quantity: row.quantity,
      },
      blocked: null,
    };
  }
  return {
    lineNo: row.line_no,
    place,
    lot: null,
    blocked: issue !== null && needsPrinting(issue) ? 'needs_printing' : 'problem',
  };
}

/**
 * Works out what each row would do to the collection as it is now. Pure but
 * for reading the lots: nothing is written.
 */
async function reconcileRows(
  scope: ActorScope,
  batch: { mode: ImportMode; locationId: string | null },
  rows: readonly ResolvedRow[],
): Promise<{ rows: Reconciled[]; summary: ImportBatchSummary }> {
  const placing = await placeLines(scope, batch.locationId, rows);
  const placeOf = (row: ResolvedRow) => placing.byLine.get(row.line_no);
  const inputs = rows.map((row) => reconcileInput(row, placeOf(row)?.place ?? ''));
  // The lots already held in the places lines go to. A location still to be
  // made holds nothing.
  const places = new Set<string | null>();
  for (const [position, input] of inputs.entries()) {
    const at = rows[position] && placeOf(rows[position]);
    if (input.lot && at && !at.isNew) places.add(at.locationId);
  }
  const existing = await existingLots(
    scope,
    [...places],
    inputs.flatMap((input) => (input.lot ? [input.lot.printingId] : [])),
  );
  const result = reconcileImport(inputs, batch.mode, existing);
  const collectionBefore = await collectionSize(scope);
  const reconciled = result.lines.map((line, position): Reconciled => {
    const row = rows[position];
    const stored = row?.issue ?? null;
    const own = stored !== null && foundInReconciling(stored) ? null : stored;
    const at = row && placeOf(row);
    return {
      line_no: line.lineNo,
      status: line.status,
      combined_into: line.combinedInto,
      lot_id: line.lotId,
      lot_quantity_before: line.lotQuantityBefore,
      effective_quantity: line.effectiveQuantity,
      delta: line.delta,
      issue: line.issue ?? own,
      message: line.issue ? line.message : own === null ? null : (row?.message ?? null),
      place_name: at?.name ?? null,
      place_id: at?.id ?? null,
      place_new: at?.isNew ?? false,
    };
  });
  // Only a line that brings cards into a place that does not exist yet makes it.
  const toCreate: string[] = [];
  const seen = new Set<string>();
  for (const line of reconciled) {
    if (line.place_new && line.place_name !== null && makesLocation(line)) {
      const key = foldLocationName(line.place_name);
      if (!seen.has(key)) {
        seen.add(key);
        toCreate.push(line.place_name);
      }
    }
  }
  return {
    rows: reconciled,
    summary: {
      ...result.summary,
      collectionBefore,
      collectionAfter: collectionBefore + result.summary.delta,
      locationId: batch.locationId,
      locationsToCreate: toCreate,
    },
  };
}

/** True for a line whose cards start a lot, so that the place it names has to exist. */
function makesLocation(line: {
  status: ImportRowStatus;
  combined_into: number | null;
  delta: number;
}): boolean {
  return line.status === 'new' && line.combined_into === null && line.delta > 0;
}

const RECONCILED_KEYS = [
  'status',
  'combined_into',
  'lot_id',
  'lot_quantity_before',
  'effective_quantity',
  'delta',
  'issue',
  'message',
  'place_name',
  'place_id',
  'place_new',
] as const;

/**
 * Reconciles a stored batch again and writes what changed: after a fix, after
 * the mode or the location changes, and once more inside the commit.
 */
async function reconcileBatch(
  scope: ActorScope,
  batch: { id: string; mode: ImportMode; locationId: string | null },
): Promise<{ summary: ImportBatchSummary; changedRows: number }> {
  const owner = scope.actor.userId;
  const stored = await scope.trx
    .selectFrom('import_row')
    .select([
      'line_no',
      'printing_id',
      'finish',
      'condition',
      'language',
      'quantity',
      'raw',
      ...RECONCILED_KEYS,
    ])
    .where('owner_id', '=', owner)
    .where('batch_id', '=', batch.id)
    .orderBy('line_no')
    .execute();
  const { rows, summary } = await reconcileRows(
    scope,
    batch,
    stored.map((row) => ({ ...row, location: lineLocation(row.raw) })),
  );

  const changed = rows.filter((row, position) => {
    const before = stored[position];
    return !before || RECONCILED_KEYS.some((key) => row[key] !== before[key]);
  });
  for (const chunk of chunks(changed)) {
    await sql`
      UPDATE import_row r
         SET status = x.status, combined_into = x.combined_into, lot_id = x.lot_id,
             lot_quantity_before = x.lot_quantity_before,
             effective_quantity = x.effective_quantity, delta = x.delta,
             issue = x.issue, message = x.message,
             place_name = x.place_name, place_id = x.place_id, place_new = x.place_new
        FROM jsonb_to_recordset(${JSON.stringify(chunk)}::jsonb)
             AS x(line_no integer, status text, combined_into integer, lot_id uuid,
                  lot_quantity_before integer, effective_quantity integer, delta integer,
                  issue text, message text, place_name text, place_id uuid,
                  place_new boolean)
       WHERE r.owner_id = ${owner} AND r.batch_id = ${batch.id} AND r.line_no = x.line_no`.execute(
      scope.trx,
    );
  }
  await scope.trx
    .updateTable('import_batch')
    .set({ summary: JSON.stringify(summary) })
    .where('owner_id', '=', owner)
    .where('id', '=', batch.id)
    .execute();
  return { summary, changedRows: changed.length };
}

function resolvedColumns(resolution: Resolution) {
  return {
    oracle_id: resolution.oracleId,
    candidates: [...resolution.candidates],
    printing_id: resolution.printingId,
    finish: resolution.finish,
    condition: resolution.condition,
    language: resolution.language,
    quantity: resolution.quantity,
    issue: resolution.issue,
    message: resolution.message,
    suggestion: resolution.suggestion === null ? null : JSON.stringify(resolution.suggestion),
  };
}

async function requireLocation(scope: ActorScope, id: string): Promise<void> {
  const row = await scope.trx
    .selectFrom('location')
    .select('id')
    .where('owner_id', '=', scope.actor.userId)
    .where('id', '=', id)
    .executeTakeFirst();
  if (!row) throw notFound('Location');
}

// ---------------------------------------------------------------------------
// Preview
// ---------------------------------------------------------------------------

export interface PreviewInput {
  text: string;
  format: ImportFormat | 'auto';
  filename: string | null;
  mode: ImportMode;
  locationId: string | null;
}

/**
 * Reads a file and stores what importing it would do. Nothing in the
 * collection changes. A file that cannot be read at all is refused with the
 * reason; a file with bad lines in it is previewed, with those lines marked.
 */
export async function previewImport(scope: ActorScope, input: PreviewInput): Promise<ImportView> {
  const owner = scope.actor.userId;
  const parsed = parseImport(input.text, input.format);
  if (!parsed.ok) {
    throw new AppError(400, `import_${parsed.reason}`, parsed.message, {
      ...(parsed.headers ? { headers: parsed.headers } : {}),
    });
  }
  if (input.locationId !== null) await requireLocation(scope, input.locationId);

  await scope.trx
    .deleteFrom('import_batch')
    .where('owner_id', '=', owner)
    .where('status', '=', 'preview')
    .where('created_at', '<', sql<Date>`now() - make_interval(days => ${ABANDONED_PREVIEW_DAYS})`)
    .execute();

  const lookups = await lookupLines(
    scope,
    parsed.lines.map((line) => ({ line, fix: {} })),
  );
  const resolutions = parsed.lines.map((line) =>
    resolveLine(line, lookups.get(line.lineNo) ?? { cards: [] }),
  );
  const batch = { mode: input.mode, locationId: input.locationId };
  const { rows, summary } = await reconcileRows(
    scope,
    batch,
    parsed.lines.map((line, position): ResolvedRow => {
      const resolution = resolutions[position];
      return {
        line_no: line.lineNo,
        printing_id: resolution?.printingId ?? null,
        finish: resolution?.finish ?? null,
        condition: resolution?.condition ?? null,
        language: resolution?.language ?? null,
        quantity: resolution?.quantity ?? null,
        issue: resolution?.issue ?? null,
        message: resolution?.message ?? null,
        location: line.location,
        // Not reconciled yet: these are what reconcileRows works out.
        place_name: null,
        place_id: null,
        place_new: false,
        status: 'problem',
        combined_into: null,
        lot_id: null,
        lot_quantity_before: null,
        effective_quantity: null,
        delta: 0,
      };
    }),
  );

  const created = await scope.trx
    .insertInto('import_batch')
    .values({
      owner_id: owner,
      source_format: parsed.format,
      filename: input.filename,
      file_sha256: fileHash(input.text),
      mode: input.mode,
      location_id: input.locationId,
      summary: JSON.stringify(summary),
    })
    .returning('id')
    .executeTakeFirstOrThrow();

  const values = parsed.lines.map((line, position) => {
    const resolution = resolutions[position];
    const reconciled = rows[position];
    if (!resolution || !reconciled) throw new Error(`line ${line.lineNo} was not reconciled`);
    return {
      owner_id: owner,
      batch_id: created.id,
      line_no: line.lineNo,
      raw: JSON.stringify(line),
      ...resolvedColumns(resolution),
      status: reconciled.status,
      combined_into: reconciled.combined_into,
      lot_id: reconciled.lot_id,
      lot_quantity_before: reconciled.lot_quantity_before,
      effective_quantity: reconciled.effective_quantity,
      delta: reconciled.delta,
      issue: reconciled.issue,
      message: reconciled.message,
      place_name: reconciled.place_name,
      place_id: reconciled.place_id,
      place_new: reconciled.place_new,
    };
  });
  for (const chunk of chunks(values)) {
    await scope.trx.insertInto('import_row').values(chunk).execute();
  }
  return requireImport(scope, created.id);
}

/** A preview only: a batch that was committed is a record and does not change. */
async function requirePreview(scope: ActorScope, id: string): Promise<ImportView> {
  const batch = await requireImport(scope, id);
  if (batch.status !== 'preview') {
    throw conflict(
      batch.status === 'undone'
        ? 'That import was undone. Preview the file again to import it.'
        : 'That import has already been committed.',
    );
  }
  return batch;
}

/** Changes how a preview would be applied, and works out again what it would do. */
export async function updateImport(
  scope: ActorScope,
  id: string,
  change: { mode?: ImportMode | undefined; locationId?: string | null | undefined },
): Promise<ImportView> {
  await lockInventory(scope);
  const batch = await requirePreview(scope, id);
  const mode = change.mode ?? batch.mode;
  const locationId =
    change.locationId === undefined ? (batch.location?.id ?? null) : change.locationId;
  if (locationId !== null) await requireLocation(scope, locationId);
  await scope.trx
    .updateTable('import_batch')
    .set({ mode, location_id: locationId })
    .where('owner_id', '=', scope.actor.userId)
    .where('id', '=', id)
    .execute();
  await reconcileBatch(scope, { id, mode, locationId });
  return requireImport(scope, id);
}

// ---------------------------------------------------------------------------
// Rows
// ---------------------------------------------------------------------------

interface RowRow {
  line_no: number;
  raw: ParsedLine;
  fix: LineFix;
  candidates: string[];
  status: ImportRowStatus;
  combined_into: number | null;
  oracle_id: string | null;
  card_name: string | null;
  printing_id: string | null;
  set_code: string | null;
  set_name: string | null;
  collector_number: string | null;
  printing_lang: string | null;
  released_at: string | null;
  finishes: string[] | null;
  finish: Finish | null;
  condition: Condition | null;
  language: string | null;
  quantity: number | null;
  issue: ImportIssue | null;
  message: string | null;
  suggestion: ImportSuggestion | null;
  lot_id: string | null;
  lot_quantity_before: number | null;
  effective_quantity: number | null;
  delta: number;
  place_name: string | null;
  place_id: string | null;
  place_new: boolean;
  batch_location_id: string | null;
  batch_location_name: string | null;
}

function toRow(row: RowRow): ImportRowView {
  return {
    line: row.line_no,
    text: row.raw.text,
    file: {
      name: row.raw.name,
      set: row.raw.setCode,
      collectorNumber: row.raw.collectorNumber,
      quantity: row.raw.quantity,
      finish: row.raw.finish,
      condition: row.raw.condition,
      language: row.raw.language,
      location: lineLocation(row.raw),
    },
    destination:
      row.status !== 'new' && row.status !== 'merge'
        ? null
        : row.place_name !== null
          ? {
              id: row.place_id,
              name: row.place_name,
              fromFile: true,
              willCreate: row.place_new,
            }
          : {
              id: row.batch_location_id,
              name: row.batch_location_name,
              fromFile: false,
              willCreate: false,
            },
    status: row.status,
    combinedInto: row.combined_into,
    card:
      row.oracle_id === null || row.card_name === null
        ? null
        : { oracleId: row.oracle_id, name: row.card_name },
    printing:
      row.printing_id === null || row.set_code === null
        ? null
        : {
            printingId: row.printing_id,
            set: { code: row.set_code, name: row.set_name ?? '' },
            collectorNumber: row.collector_number ?? '',
            lang: row.printing_lang ?? '',
            releasedAt: row.released_at ?? '',
            finishes: row.finishes ?? [],
          },
    finish: row.finish,
    condition: row.condition,
    language: row.language,
    quantity: row.quantity,
    issue: row.issue,
    message: row.message,
    suggestion: row.suggestion,
    fix: row.fix,
    lotId: row.lot_id,
    owned: row.lot_quantity_before,
    effectiveQuantity: row.effective_quantity,
    delta: row.delta,
  };
}

const ROW_SELECT = sql`
  SELECT r.line_no, r.raw, r.fix, r.candidates, r.status, r.combined_into, r.oracle_id,
         o.name AS card_name,
         r.printing_id, p.set_code, s.name AS set_name, p.collector_number,
         p.lang AS printing_lang, p.released_at::text AS released_at, p.finishes,
         r.finish, r.condition, r.language, r.quantity, r.issue, r.message, r.suggestion,
         r.lot_id, r.lot_quantity_before, r.effective_quantity, r.delta,
         r.place_name, r.place_id, r.place_new,
         b.location_id AS batch_location_id, bl.name AS batch_location_name
    FROM import_row r
    JOIN import_batch b ON b.owner_id = r.owner_id AND b.id = r.batch_id
    LEFT JOIN location bl ON bl.owner_id = b.owner_id AND bl.id = b.location_id
    LEFT JOIN oracle_card o ON o.oracle_id = r.oracle_id
    LEFT JOIN printing p ON p.printing_id = r.printing_id
    LEFT JOIN card_set s ON s.set_code = p.set_code`;

const ROW_FILTER_SQL = {
  all: sql`true`,
  ready: sql`r.status IN ('new', 'merge') AND r.combined_into IS NULL`,
  // Lines that need a choice, and lines a choice has already been made on.
  attention: sql`(r.status IN ('needs_printing', 'problem') OR r.fix <> '{}'::jsonb)`,
  combined: sql`r.combined_into IS NOT NULL`,
} as const;

/** A page of a batch's rows, in file order. Undefined when the actor has no such import. */
export async function listImportRows(
  scope: ActorScope,
  id: string,
  page: { show: RowFilter; limit: number; offset: number },
): Promise<{ rows: ImportRowView[]; hasMore: boolean } | undefined> {
  if (!(await getImport(scope, id))) return undefined;
  const result = await sql<RowRow>`
    ${ROW_SELECT}
     WHERE r.owner_id = ${scope.actor.userId} AND r.batch_id = ${id}
       AND ${ROW_FILTER_SQL[page.show]}
     ORDER BY r.line_no
     LIMIT ${page.limit + 1} OFFSET ${page.offset}`.execute(scope.trx);
  return {
    rows: result.rows.slice(0, page.limit).map(toRow),
    hasMore: result.rows.length > page.limit,
  };
}

async function getRow(scope: ActorScope, id: string, line: number): Promise<RowRow | undefined> {
  const result = await sql<RowRow>`
    ${ROW_SELECT}
     WHERE r.owner_id = ${scope.actor.userId} AND r.batch_id = ${id} AND r.line_no = ${line}`.execute(
    scope.trx,
  );
  return result.rows[0];
}

/**
 * The cards a printing may be chosen from for a line: the card a fix chose,
 * or the cards with the line's name. Undefined when there is no such line.
 */
export async function rowCandidateCards(
  scope: ActorScope,
  id: string,
  line: number,
): Promise<string[] | undefined> {
  if (!(await getImport(scope, id))) return undefined;
  const row = await getRow(scope, id, line);
  if (!row) return undefined;
  if (row.fix.oracleId !== undefined) return [row.fix.oracleId];
  return row.candidates;
}

/** A change to a line's fix. Null takes a choice back. */
export interface FixChange {
  oracleId?: string | null | undefined;
  printingId?: string | null | undefined;
  finish?: Finish | null | undefined;
  condition?: Condition | null | undefined;
  language?: string | null | undefined;
}

function applyFixChange(fix: LineFix, change: FixChange): LineFix {
  /** What was chosen before, unless the change says otherwise; null takes it back. */
  const pick = <T>(before: T | undefined, now: T | null | undefined): T | undefined =>
    now === undefined ? before : (now ?? undefined);
  const next = {
    oracleId: pick(fix.oracleId, change.oracleId),
    // A printing belongs to a card. Choosing another card takes the printing back.
    printingId:
      change.oracleId !== undefined && change.printingId === undefined
        ? undefined
        : pick(fix.printingId, change.printingId),
    finish: pick(fix.finish, change.finish),
    condition: pick(fix.condition, change.condition),
    language: pick(fix.language, change.language),
  };
  // Only what was chosen is stored: no key at all for what was not.
  return Object.fromEntries(Object.entries(next).filter(([, value]) => value !== undefined));
}

/**
 * Records what the account chose for one line of a preview, decides again
 * what the line means, and works out again what the whole import would do.
 */
export async function fixImportRow(
  scope: ActorScope,
  id: string,
  line: number,
  change: FixChange,
): Promise<{ import: ImportView; row: ImportRowView }> {
  const owner = scope.actor.userId;
  await lockInventory(scope);
  const batch = await requirePreview(scope, id);
  const stored = await getRow(scope, id, line);
  if (!stored) throw notFound('Line');

  const fix = applyFixChange(stored.fix, change);
  if (fix.oracleId !== undefined) {
    const card = await scope.trx
      .selectFrom('oracle_card')
      .select('oracle_id')
      .where('oracle_id', '=', fix.oracleId)
      .where('withdrawn_at', 'is', null)
      .executeTakeFirst();
    if (!card) throw notFound('Card');
  }
  const lookups = await lookupLines(scope, [{ line: stored.raw, fix }]);
  const lookup = lookups.get(line) ?? { cards: [] };
  if (
    fix.printingId !== undefined &&
    !lookup.cards.some((card) =>
      card.printings.some((printing) => printing.printingId === fix.printingId),
    )
  ) {
    throw invalid('That printing is not a printing of the card on this line.');
  }

  const resolution = resolveLine(stored.raw, lookup, fix);
  await scope.trx
    .updateTable('import_row')
    .set({ fix: JSON.stringify(fix), ...resolvedColumns(resolution) })
    .where('owner_id', '=', owner)
    .where('batch_id', '=', id)
    .where('line_no', '=', line)
    .execute();
  await reconcileBatch(scope, { id, mode: batch.mode, locationId: batch.location?.id ?? null });

  const row = await getRow(scope, id, line);
  if (!row) throw notFound('Line');
  return { import: await requireImport(scope, id), row: toRow(row) };
}

// ---------------------------------------------------------------------------
// Commit, undo, discard
// ---------------------------------------------------------------------------

/** The numbers that must be the same at commit as in the preview the account last saw. */
const PREVIEWED = [
  'new',
  'merge',
  'unchanged',
  'combined',
  'needsPrinting',
  'problem',
  'cardsAdded',
  'cardsRemoved',
  'lotsChanged',
  'collectionBefore',
] as const;

export type CommitOutcome =
  | { committed: true; import: ImportView }
  /** The collection changed since the preview. The preview has been brought up to date; nothing was imported. */
  | { committed: false; import: ImportView };

/** What ManaBox calls a place, as a kind of location. A file that does not say gets a binder. */
function locationKind(fileType: string): LocationKind {
  switch (fileType.trim().toLowerCase()) {
    case '':
    case 'binder':
      return 'binder';
    case 'deck':
      return 'deck_box';
    default:
      return 'other';
  }
}

/**
 * Makes the locations a batch's lines name and the account lacks, at the top
 * level, and notes the location on every row that goes there. A location is
 * made only when a line puts cards in it. Returns the locations made.
 */
async function createLocations(
  scope: ActorScope,
  batchId: string,
): Promise<{ id: string; name: string }[]> {
  const owner = scope.actor.userId;
  const rows = await scope.trx
    .selectFrom('import_row')
    .select(['line_no', 'raw', 'status', 'combined_into', 'delta', 'place_name'])
    .where('owner_id', '=', owner)
    .where('batch_id', '=', batchId)
    .where('place_new', '=', true)
    .orderBy('line_no')
    .execute();
  const made = new Map<string, { id: string; name: string }>();
  for (const row of rows) {
    if (row.place_name === null || !makesLocation(row)) continue;
    const key = foldLocationName(row.place_name);
    if (made.has(key)) continue;
    const name = row.place_name.slice(0, LOCATION_NAME_MAX).trim();
    const location = await scope.trx
      .insertInto('location')
      .values({
        owner_id: owner,
        name,
        kind: locationKind((row.raw as Partial<ParsedLine>).locationType ?? ''),
        parent_id: null,
      })
      .returning('id')
      .executeTakeFirstOrThrow();
    made.set(key, { id: location.id, name });
  }
  const lines = new Map<string, number[]>();
  for (const row of rows) {
    const location =
      row.place_name === null ? undefined : made.get(foldLocationName(row.place_name));
    if (location) lines.set(location.id, [...(lines.get(location.id) ?? []), row.line_no]);
  }
  for (const [placeId, lineNos] of lines) {
    for (const chunk of chunks(lineNos)) {
      await scope.trx
        .updateTable('import_row')
        .set({ place_id: placeId, place_new: false })
        .where('owner_id', '=', owner)
        .where('batch_id', '=', batchId)
        .where('line_no', 'in', chunk)
        .execute();
    }
  }
  return [...made.values()];
}

/**
 * Removes the locations an import made, as far as they are empty: nothing
 * left in them and no other location inside. Cards the account has moved
 * there since keep their location. Returns the names removed.
 */
async function removeCreatedLocations(
  scope: ActorScope,
  created: readonly { id: string; name: string }[],
): Promise<string[]> {
  const owner = scope.actor.userId;
  const removed: string[] = [];
  for (const { id } of created) {
    const empty = await sql<{ name: string }>`
      SELECT loc.name
        FROM location loc
       WHERE loc.owner_id = ${owner} AND loc.id = ${id}
         AND NOT EXISTS (SELECT 1 FROM location c WHERE c.owner_id = ${owner} AND c.parent_id = loc.id)
         AND NOT EXISTS (SELECT 1 FROM inventory_lot l
                          WHERE l.owner_id = ${owner} AND l.location_id = loc.id AND l.quantity > 0)`.execute(
      scope.trx,
    );
    const name = empty.rows[0]?.name;
    if (name === undefined) continue;
    // Emptied lots are history. They no longer need to say where they were.
    await scope.trx
      .updateTable('inventory_lot')
      .set({ location_id: null })
      .where('owner_id', '=', owner)
      .where('location_id', '=', id)
      .where('quantity', '=', 0)
      .execute();
    await scope.trx
      .deleteFrom('location')
      .where('owner_id', '=', owner)
      .where('id', '=', id)
      .execute();
    removed.push(name);
  }
  return removed;
}

/**
 * Applies a preview to the collection, in one transaction, exactly as it was
 * previewed. If the collection has changed since, so that the preview no
 * longer says what would happen, nothing is applied: the preview is brought
 * up to date and returned for the account to look at again.
 */
export async function commitImport(
  scope: ActorScope,
  id: string,
  options: { confirmDuplicate: boolean },
): Promise<CommitOutcome> {
  const owner = scope.actor.userId;
  await lockInventory(scope);
  const batch = await requirePreview(scope, id);
  const locationId = batch.location?.id ?? null;
  const { summary, changedRows } = await reconcileBatch(scope, {
    id,
    mode: batch.mode,
    locationId,
  });
  // Stale when any line would now do something else, when the collection is
  // not the size the preview said, or when the place the cards were going has
  // since been removed (which leaves the batch pointing nowhere).
  const stale =
    changedRows > 0 ||
    PREVIEWED.some((key) => summary[key] !== batch.summary[key]) ||
    (summary.locationsToCreate ?? []).join('\n') !==
      (batch.summary.locationsToCreate ?? []).join('\n') ||
    (batch.summary.locationId !== undefined && batch.summary.locationId !== locationId);
  if (stale) return { committed: false, import: await requireImport(scope, id) };

  if (summary.lotsChanged === 0) {
    throw new AppError(
      409,
      'nothing_to_import',
      'Nothing in this file would change your collection.',
    );
  }
  if (batch.mode === 'add' && batch.duplicateOf && !options.confirmDuplicate) {
    throw new AppError(
      409,
      'duplicate_import',
      `This exact file was already imported as import #${batch.duplicateOf.number}. Adding it again would count those cards twice.`,
      { import: { id: batch.duplicateOf.id, number: batch.duplicateOf.number } },
    );
  }

  // 0. Locations the file names that the account does not have: make them,
  // and say on the rows which they are. Lines in a place the file named go
  // there; the others go where the import was told to put them.
  const created = await createLocations(scope, id);
  const target = sql`(CASE WHEN r.place_name IS NOT NULL THEN r.place_id ELSE ${locationId}::uuid END)`;

  // 1. Lots the account already has: change their quantity.
  await sql`
    UPDATE inventory_lot l
       SET quantity = l.quantity + r.delta, updated_at = now()
      FROM import_row r
     WHERE r.owner_id = ${owner} AND r.batch_id = ${id}
       AND r.status = 'merge' AND r.combined_into IS NULL AND r.delta <> 0
       AND l.owner_id = ${owner} AND l.id = r.lot_id`.execute(scope.trx);
  // 2. Lots it does not have: make them, and note on the rows which they are.
  await sql`
    INSERT INTO inventory_lot
           (owner_id, printing_id, finish, condition, language, location_id, quantity)
    SELECT ${owner}, r.printing_id, r.finish, r.condition, r.language, ${target}, r.delta
      FROM import_row r
     WHERE r.owner_id = ${owner} AND r.batch_id = ${id}
       AND r.status = 'new' AND r.combined_into IS NULL AND r.delta > 0`.execute(scope.trx);
  await sql`
    UPDATE import_row r
       SET lot_id = l.id
      FROM inventory_lot l
     WHERE r.owner_id = ${owner} AND r.batch_id = ${id} AND r.status = 'new'
       AND l.owner_id = ${owner} AND l.quantity > 0
       AND l.printing_id = r.printing_id AND l.finish = r.finish
       AND l.condition = r.condition AND l.language = r.language
       AND l.location_id IS NOT DISTINCT FROM ${target}`.execute(scope.trx);
  // 3. The ledger: one row per lot changed, naming this import.
  await sql`
    INSERT INTO inventory_ledger (owner_id, lot_id, delta, reason, import_batch_id)
    SELECT ${owner}, r.lot_id, r.delta, 'import', ${id}
      FROM import_row r
     WHERE r.owner_id = ${owner} AND r.batch_id = ${id}
       AND r.status IN ('new', 'merge') AND r.combined_into IS NULL AND r.delta <> 0`.execute(
    scope.trx,
  );

  const applied = await sql<{ printings: string }>`
    SELECT count(DISTINCT r.printing_id) AS printings
      FROM import_row r
     WHERE r.owner_id = ${owner} AND r.batch_id = ${id}
       AND r.status IN ('new', 'merge') AND r.combined_into IS NULL AND r.delta <> 0`.execute(
    scope.trx,
  );
  const committed: ImportBatchSummary = {
    ...summary,
    skipped: summary.needsPrinting + summary.problem,
    printings: Number(applied.rows[0]?.printings ?? 0),
    createdLocations: created,
  };
  await sql`
    UPDATE import_batch b
       SET status = 'committed', committed_at = now(), summary = ${JSON.stringify(committed)}::jsonb,
           number = (SELECT coalesce(max(x.number), 0) + 1
                       FROM import_batch x WHERE x.owner_id = ${owner})
     WHERE b.owner_id = ${owner} AND b.id = ${id}`.execute(scope.trx);
  return { committed: true, import: await requireImport(scope, id) };
}

/**
 * Takes a committed import back out of the collection: every lot it changed
 * is changed back by the same amount. Refused, with nothing changed, when
 * cards the import added are no longer where it put them.
 */
export async function undoImport(scope: ActorScope, id: string): Promise<ImportView> {
  const owner = scope.actor.userId;
  await lockInventory(scope);
  const batch = await requireImport(scope, id);
  if (batch.status === 'preview') throw conflict('That import has not been committed.');
  if (batch.status === 'undone') throw conflict('That import has already been undone.');

  const short = await sql<{
    name: string;
    set_code: string;
    collector_number: string;
    delta: number;
    quantity: number;
    copies: string;
  }>`
    WITH net AS (
      SELECT g.lot_id, sum(g.delta)::integer AS delta
        FROM inventory_ledger g
       WHERE g.owner_id = ${owner} AND g.import_batch_id = ${id}
       GROUP BY g.lot_id)
    SELECT o.name, p.set_code, p.collector_number, net.delta, l.quantity,
           (SELECT count(*) FROM physical_copy c WHERE c.lot_id = l.id) AS copies
      FROM net
      JOIN inventory_lot l ON l.id = net.lot_id
      JOIN printing p ON p.printing_id = l.printing_id
      JOIN oracle_card o ON o.oracle_id = p.oracle_id
     WHERE l.quantity - net.delta < (SELECT count(*) FROM physical_copy c WHERE c.lot_id = l.id)
        OR l.quantity - net.delta > ${MAX_LOT_QUANTITY}
     ORDER BY o.name, p.set_code, p.collector_number
     LIMIT 20`.execute(scope.trx);
  if (short.rows.length > 0) {
    throw new AppError(
      409,
      'import_changed_since',
      'Cards from this import have since been moved, removed or individually identified, so it cannot be undone as a whole.',
      {
        lots: short.rows.map((row) => ({
          name: row.name,
          set: row.set_code,
          collectorNumber: row.collector_number,
          imported: row.delta,
          remaining: row.quantity,
          identifiedCopies: Number(row.copies),
        })),
      },
    );
  }

  try {
    await sql`
      WITH net AS (
        SELECT g.lot_id, sum(g.delta)::integer AS delta
          FROM inventory_ledger g
         WHERE g.owner_id = ${owner} AND g.import_batch_id = ${id}
         GROUP BY g.lot_id),
      changed AS (
        UPDATE inventory_lot l
           SET quantity = l.quantity - net.delta, updated_at = now()
          FROM net
         WHERE l.owner_id = ${owner} AND l.id = net.lot_id AND net.delta <> 0
        RETURNING l.id, net.delta)
      INSERT INTO inventory_ledger (owner_id, lot_id, delta, reason, import_batch_id)
      SELECT ${owner}, changed.id, -changed.delta, 'import_undo', ${id} FROM changed`.execute(
      scope.trx,
    );
  } catch (error) {
    // Cards the import took away, in `set` mode, going back into a lot whose
    // place has since been taken by another lot of the same cards.
    if (typeof error === 'object' && error !== null && 'code' in error && error.code === '23505') {
      throw new AppError(
        409,
        'import_changed_since',
        'Cards this import removed have since been added again, so it cannot be undone as a whole.',
      );
    }
    throw error;
  }
  const removed = await removeCreatedLocations(scope, batch.summary.createdLocations ?? []);
  await scope.trx
    .updateTable('import_batch')
    .set({
      status: 'undone',
      undone_at: sql<Date>`now()`,
      summary: JSON.stringify({ ...batch.summary, removedLocations: removed }),
    })
    .where('owner_id', '=', owner)
    .where('id', '=', id)
    .execute();
  return requireImport(scope, id);
}

/** Throws a preview away. A committed import is a record and stays. */
export async function discardImport(scope: ActorScope, id: string): Promise<void> {
  await requirePreview(scope, id);
  await scope.trx
    .deleteFrom('import_batch')
    .where('owner_id', '=', scope.actor.userId)
    .where('id', '=', id)
    .where('status', '=', 'preview')
    .execute();
}
