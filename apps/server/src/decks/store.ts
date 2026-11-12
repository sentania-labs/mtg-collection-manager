import {
  formatName,
  mergeEntries,
  type DeckEntry,
  type DeckZone,
  type RevisionKind,
} from '@arcana/domain';
import { sql, type RawBuilder } from 'kysely';
import type { ActorScope } from '../db/runtime.js';
import { notFound } from '../platform/errors.js';

/**
 * Decks, their working lists and their revisions, as rows.
 *
 * Two lists belong to a deck. The working list (`deck_entry`) is what the
 * deck holds right now; every edit is written to it at once. A revision
 * (`deck_revision` and its `deck_revision_entry` rows) is the whole list as
 * it was at one moment, written once and never changed.
 *
 * Every change to a deck starts by locking its row (`lockDeck`), so changes
 * to one deck take turns: revision numbers have no gaps and no duplicates,
 * and a revision is always a snapshot of one consistent list. Every read
 * that takes several statements holds the row shared (`holdDeck`), so what
 * it returns is the deck at one moment.
 *
 * Every query filters by the actor as well as relying on row-level security.
 */

/** SHA-256 of nothing: what `deck_list_hash` gives for a list with no cards. */
export const EMPTY_LIST_HASH = 'e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855';

export interface RevisionSummary {
  id: string;
  /** "r3": counted per deck, from 1. */
  number: number;
  name: string | null;
  note: string | null;
  kind: RevisionKind;
  createdAt: Date;
  mainCount: number;
  sideCount: number;
  /** The number of the revision this one was made on top of. Null for the first. */
  parent: number | null;
  /** For a restore: the number of the revision whose list it repeats. */
  restoredFrom: number | null;
}

/** A revision with what the store needs and a response does not carry. */
export interface RevisionState extends RevisionSummary {
  contentHash: string;
  parentId: string | null;
}

export interface DeckSummary {
  id: string;
  name: string;
  /** Scryfall's key for the format. */
  format: string;
  formatName: string;
  mainCount: number;
  sideCount: number;
  /** How many revisions the deck has. Also the number of the latest one. */
  revisionCount: number;
  /** The latest revision. Null for a deck that has never been saved. */
  head: RevisionSummary | null;
  /** True when the list differs from the latest revision: there are unsaved changes. */
  dirty: boolean;
  createdAt: Date;
  /** When anything about the deck last changed. */
  updatedAt: Date;
  /** When its list last changed. */
  listChangedAt: Date;
}

/** A deck as loaded to be worked on. */
export interface DeckState extends Omit<DeckSummary, 'head'> {
  head: RevisionState | null;
  listHash: string;
}

interface RevisionRow {
  id: string;
  number: number;
  name: string | null;
  note: string | null;
  kind: RevisionKind;
  created_at: Date;
  main_count: number;
  side_count: number;
  content_hash: string;
  parent_id: string | null;
  parent_number: number | null;
  restored_from_number: number | null;
}

interface DeckRow {
  id: string;
  name: string;
  format: string;
  revision_count: number;
  list_changed_at: Date;
  created_at: Date;
  updated_at: Date;
  list_hash: string;
  main_count: number;
  side_count: number;
  head: RevisionRow | null;
}

const REVISION_COLUMNS = sql`
  r.id, r.number, r.name, r.note, r.kind, r.created_at, r.main_count, r.side_count,
  r.content_hash, r.parent_id,
  (SELECT p.number FROM deck_revision p
    WHERE p.id = r.parent_id AND p.owner_id = r.owner_id) AS parent_number,
  (SELECT f.number FROM deck_revision f
    WHERE f.id = r.restored_from_id AND f.owner_id = r.owner_id) AS restored_from_number`;

function toRevisionState(row: RevisionRow): RevisionState {
  return {
    id: row.id,
    number: row.number,
    name: row.name,
    note: row.note,
    kind: row.kind,
    // The head comes back inside a JSON object, where a timestamp is text.
    createdAt: new Date(row.created_at),
    mainCount: row.main_count,
    sideCount: row.side_count,
    parent: row.parent_number,
    restoredFrom: row.restored_from_number,
    contentHash: row.content_hash,
    parentId: row.parent_id,
  };
}

/** The part of a revision a response carries. */
export function revisionSummary(revision: RevisionState): RevisionSummary {
  const { contentHash: _hash, parentId: _parent, ...summary } = revision;
  return summary;
}

function toDeckState(row: DeckRow): DeckState {
  const head = row.head ? toRevisionState(row.head) : null;
  return {
    id: row.id,
    name: row.name,
    format: row.format,
    formatName: formatName(row.format),
    mainCount: row.main_count,
    sideCount: row.side_count,
    revisionCount: row.revision_count,
    head,
    dirty: row.list_hash !== (head?.contentHash ?? EMPTY_LIST_HASH),
    createdAt: row.created_at,
    updatedAt: row.updated_at,
    listChangedAt: row.list_changed_at,
    listHash: row.list_hash,
  };
}

/** The part of a deck a response carries. */
export function deckSummary(deck: DeckState): DeckSummary {
  const { listHash: _hash, head, ...summary } = deck;
  return { ...summary, head: head ? revisionSummary(head) : null };
}

async function selectDecks(scope: ActorScope, where: RawBuilder<unknown>): Promise<DeckState[]> {
  const result = await sql<DeckRow>`
    SELECT d.id, d.name, d.format, d.revision_count, d.list_changed_at, d.created_at,
           d.updated_at, deck_list_hash(d.id) AS list_hash,
           c.main_count, c.side_count,
           (SELECT to_jsonb(h) FROM (
              SELECT ${REVISION_COLUMNS}
                FROM deck_revision r
               WHERE r.id = d.head_revision_id AND r.owner_id = d.owner_id) h) AS head
      FROM deck d
      CROSS JOIN LATERAL (
        SELECT coalesce(sum(e.quantity) FILTER (WHERE e.zone = 'main'), 0)::int AS main_count,
               coalesce(sum(e.quantity) FILTER (WHERE e.zone = 'side'), 0)::int AS side_count
          FROM deck_entry e
         WHERE e.deck_id = d.id AND e.owner_id = d.owner_id) c
     WHERE d.owner_id = ${scope.actor.userId} AND ${where}
     ORDER BY d.updated_at DESC, d.id`.execute(scope.trx);
  return result.rows.map(toDeckState);
}

/** Every deck the account has, most recently changed first. Deleted decks are left out. */
export function loadDecks(scope: ActorScope): Promise<DeckState[]> {
  return selectDecks(scope, sql`d.deleted_at IS NULL`);
}

/** One deck. A deleted deck is not found, like one that never existed. */
export async function loadDeck(scope: ActorScope, id: string): Promise<DeckState> {
  const [deck] = await selectDecks(scope, sql`d.id = ${id} AND d.deleted_at IS NULL`);
  if (!deck) throw notFound('Deck');
  return deck;
}

/**
 * Holds a deck still for the rest of the transaction and returns it as it is
 * now. Every read of a deck that takes more than one statement starts here:
 * the deck, its list and its revisions are read one after another, and an
 * edit landing in between would give an answer that was never true at any
 * one moment (a comparison of the list with itself that finds a difference,
 * counts that are not the counts of the rows beside them).
 *
 * The lock is shared: readers do not wait for each other. A change waits for
 * the readers that started before it, which is a few milliseconds.
 */
export async function holdDeck(scope: ActorScope, id: string): Promise<DeckState> {
  const held = await sql`
    SELECT 1 FROM deck d
     WHERE d.owner_id = ${scope.actor.userId} AND d.id = ${id} AND d.deleted_at IS NULL
       FOR SHARE`.execute(scope.trx);
  if (held.rows.length === 0) throw notFound('Deck');
  return loadDeck(scope, id);
}

/**
 * Locks a deck for the rest of the transaction and returns it as it is now.
 * Every change to a deck, its list or its revisions starts here.
 */
export async function lockDeck(scope: ActorScope, id: string): Promise<DeckState> {
  const locked = await sql`
    SELECT 1 FROM deck d
     WHERE d.owner_id = ${scope.actor.userId} AND d.id = ${id} AND d.deleted_at IS NULL
       FOR UPDATE`.execute(scope.trx);
  if (locked.rows.length === 0) throw notFound('Deck');
  return loadDeck(scope, id);
}

interface EntryRow {
  zone: DeckZone;
  oracle_id: string;
  printing_id: string | null;
  quantity: number;
}

const toEntry = (row: EntryRow): DeckEntry => ({
  zone: row.zone,
  oracleId: row.oracle_id,
  printingId: row.printing_id,
  quantity: row.quantity,
});

/** The working list. */
export async function loadEntries(scope: ActorScope, deckId: string): Promise<DeckEntry[]> {
  const rows = await scope.trx
    .selectFrom('deck_entry')
    .select(['zone', 'oracle_id', 'printing_id', 'quantity'])
    .where('owner_id', '=', scope.actor.userId)
    .where('deck_id', '=', deckId)
    .orderBy('id')
    .execute();
  return rows.map(toEntry);
}

/** The lists of several revisions, by revision id. */
export async function loadRevisionEntries(
  scope: ActorScope,
  revisionIds: readonly string[],
): Promise<Map<string, DeckEntry[]>> {
  const lists = new Map<string, DeckEntry[]>(revisionIds.map((id) => [id, []]));
  if (revisionIds.length === 0) return lists;
  const rows = await scope.trx
    .selectFrom('deck_revision_entry')
    .select(['revision_id', 'zone', 'oracle_id', 'printing_id', 'quantity'])
    .where('owner_id', '=', scope.actor.userId)
    .where('revision_id', 'in', [...new Set(revisionIds)])
    .orderBy('id')
    .execute();
  for (const row of rows) lists.get(row.revision_id)?.push(toEntry(row));
  return lists;
}

async function selectRevisions(
  scope: ActorScope,
  deckId: string,
  rest: RawBuilder<unknown>,
): Promise<RevisionState[]> {
  const result = await sql<RevisionRow>`
    SELECT ${REVISION_COLUMNS}
      FROM deck_revision r
     WHERE r.owner_id = ${scope.actor.userId} AND r.deck_id = ${deckId} ${rest}`.execute(scope.trx);
  return result.rows.map(toRevisionState);
}

/** A deck's revisions, newest first. */
export function loadRevisions(
  scope: ActorScope,
  deckId: string,
  page: { limit: number; offset: number },
): Promise<RevisionState[]> {
  return selectRevisions(
    scope,
    deckId,
    sql`ORDER BY r.number DESC LIMIT ${page.limit} OFFSET ${page.offset}`,
  );
}

/** Revisions of a deck by their numbers. Numbers the deck does not have are simply absent. */
export function loadRevisionsByNumber(
  scope: ActorScope,
  deckId: string,
  numbers: readonly number[],
): Promise<RevisionState[]> {
  if (numbers.length === 0) return Promise.resolve([]);
  return selectRevisions(scope, deckId, sql`AND r.number = ANY(${numbers}::int[])`);
}

export async function loadRevision(
  scope: ActorScope,
  deckId: string,
  number: number,
): Promise<RevisionState> {
  const [revision] = await loadRevisionsByNumber(scope, deckId, [number]);
  if (!revision) throw notFound('Revision');
  return revision;
}

/** The latest revision made at or before a moment. */
export async function loadRevisionAsOf(
  scope: ActorScope,
  deckId: string,
  at: Date,
): Promise<RevisionState | undefined> {
  const [revision] = await selectRevisions(
    scope,
    deckId,
    sql`AND r.created_at <= ${at} ORDER BY r.number DESC LIMIT 1`,
  );
  return revision;
}

/** Records that something about a deck changed, and that its list did when `list` says so. */
export async function touchDeck(scope: ActorScope, deckId: string, list: boolean): Promise<void> {
  await scope.trx
    .updateTable('deck')
    .set({
      updated_at: sql<Date>`now()`,
      // The moment of the change, not of the transaction's start, so that it
      // is always later than a revision made just before under the same lock.
      ...(list ? { list_changed_at: sql<Date>`clock_timestamp()` } : {}),
    })
    .where('owner_id', '=', scope.actor.userId)
    .where('id', '=', deckId)
    .execute();
}

/** Replaces the working list with these rows. The caller holds the deck's lock. */
export async function replaceEntries(
  scope: ActorScope,
  deckId: string,
  entries: readonly DeckEntry[],
): Promise<void> {
  await scope.trx
    .deleteFrom('deck_entry')
    .where('owner_id', '=', scope.actor.userId)
    .where('deck_id', '=', deckId)
    .execute();
  const rows = mergeEntries(entries).filter((entry) => entry.quantity > 0);
  if (rows.length > 0) {
    await scope.trx
      .insertInto('deck_entry')
      .values(
        rows.map((entry) => ({
          owner_id: scope.actor.userId,
          deck_id: deckId,
          zone: entry.zone,
          oracle_id: entry.oracleId,
          printing_id: entry.printingId,
          quantity: entry.quantity,
        })),
      )
      .execute();
  }
  await touchDeck(scope, deckId, true);
}

/** Replaces the working list with a revision's list. The caller holds the deck's lock. */
export async function copyRevisionToList(
  scope: ActorScope,
  deckId: string,
  revisionId: string,
): Promise<void> {
  const owner = scope.actor.userId;
  await scope.trx
    .deleteFrom('deck_entry')
    .where('owner_id', '=', owner)
    .where('deck_id', '=', deckId)
    .execute();
  await sql`
    INSERT INTO deck_entry (owner_id, deck_id, zone, oracle_id, printing_id, quantity)
    SELECT e.owner_id, ${deckId}::uuid, e.zone, e.oracle_id, e.printing_id, e.quantity
      FROM deck_revision_entry e
     WHERE e.owner_id = ${owner} AND e.revision_id = ${revisionId}
     ORDER BY e.id`.execute(scope.trx);
  await touchDeck(scope, deckId, true);
}

/**
 * Takes a revision: an immutable copy of the working list as it is now. The
 * caller holds the deck's lock.
 *
 * Returns undefined, and writes nothing, when the list is the one the latest
 * revision already holds: a revision is a point in the deck's history where
 * something changed, and saving twice does not make two of them.
 *
 * The copy is made by the database, row for row, in the statements below:
 * the revision first, then its whole list in one statement. The hash and
 * the counts are worked out by the database from the same rows, and the
 * database checks the revision against them when the list is written and
 * again when the transaction commits.
 */
export async function takeRevision(
  scope: ActorScope,
  deckId: string,
  input: {
    kind: RevisionKind;
    name?: string | null | undefined;
    note?: string | null | undefined;
    restoredFromId?: string | undefined;
    /**
     * Date the revision by when the list last changed, not by now. For a
     * revision taken of a list that has been left alone: the list has been
     * what the revision holds since its last edit, and "the deck as it was"
     * at any moment since should find it. Never earlier than the revision
     * before it.
     */
    datedByLastEdit?: boolean | undefined;
  },
): Promise<RevisionState | undefined> {
  const owner = scope.actor.userId;
  const deck = await loadDeck(scope, deckId);
  if (!deck.dirty) return undefined;

  const number = deck.revisionCount + 1;
  const inserted = await sql<{ id: string }>`
    INSERT INTO deck_revision
           (owner_id, deck_id, number, parent_id, kind, name, note, restored_from_id,
            content_hash, main_count, side_count, created_at)
    SELECT d.owner_id, d.id, ${number}::int, ${deck.head?.id ?? null}::uuid,
           ${input.kind}::text, ${input.name ?? null}::text, ${input.note ?? null}::text,
           ${input.restoredFromId ?? null}::uuid,
           deck_list_hash(d.id),
           (SELECT coalesce(sum(e.quantity) FILTER (WHERE e.zone = 'main'), 0)
              FROM deck_entry e WHERE e.owner_id = d.owner_id AND e.deck_id = d.id),
           (SELECT coalesce(sum(e.quantity) FILTER (WHERE e.zone = 'side'), 0)
              FROM deck_entry e WHERE e.owner_id = d.owner_id AND e.deck_id = d.id),
           CASE WHEN ${input.datedByLastEdit ?? false}::boolean
                THEN greatest(
                       date_trunc('milliseconds', d.list_changed_at),
                       (SELECT h.created_at FROM deck_revision h
                         WHERE h.id = d.head_revision_id AND h.owner_id = d.owner_id))
                ELSE date_trunc('milliseconds', clock_timestamp())
           END
      FROM deck d
     WHERE d.owner_id = ${owner} AND d.id = ${deckId}
    RETURNING id`.execute(scope.trx);
  const id = inserted.rows[0]?.id;
  if (id === undefined) throw new Error('a revision was not written');

  await sql`
    INSERT INTO deck_revision_entry (owner_id, revision_id, zone, oracle_id, printing_id, quantity)
    SELECT e.owner_id, ${id}::uuid, e.zone, e.oracle_id, e.printing_id, e.quantity
      FROM deck_entry e
     WHERE e.owner_id = ${owner} AND e.deck_id = ${deckId}
     ORDER BY e.id`.execute(scope.trx);

  await scope.trx
    .updateTable('deck')
    .set({ head_revision_id: id, revision_count: number, updated_at: sql<Date>`now()` })
    .where('owner_id', '=', owner)
    .where('id', '=', deckId)
    .execute();

  return loadRevision(scope, deckId, number);
}
