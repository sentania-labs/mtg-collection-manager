import {
  compareDeckCards,
  diffDeckLists,
  type DeckChangeKind,
  type DeckEntry,
  type DeckTypeGroup,
  type DeckZone,
  type DeckZoneSummary,
} from '@arcana/domain';
import type { ActorScope } from '../db/runtime.js';
import { AppError, conflict } from '../platform/errors.js';
import { printingRef, type PrintingRef } from './cards.js';
import { getDeck, type DeckView } from './decks.js';
import {
  copyRevisionToList,
  deckSummary,
  holdDeck,
  loadDeck,
  loadEntries,
  loadRevision,
  loadRevisionAsOf,
  loadRevisionEntries,
  loadRevisions,
  loadRevisionsByNumber,
  lockDeck,
  revisionSummary,
  takeRevision,
  type DeckState,
  type DeckSummary,
  type RevisionState,
  type RevisionSummary,
} from './store.js';
import {
  cardOf,
  changesBetween,
  checkLegality,
  lookupCards,
  zoneCards,
  type CardLookup,
  type ChangeSummary,
  type DeckCardView,
  type DeckLegality,
} from './view.js';

/**
 * A deck's history: revisions taken, listed, read, compared and restored.
 *
 * A revision is the whole list at one moment. Nothing here replays edits:
 * two revisions are compared by comparing their rows, and "the deck as it
 * was on a date" is the latest revision made at or before it.
 *
 * Nothing here changes a revision's list. Restoring one copies it into the
 * working list and takes a new revision on top; the old ones stay.
 */

/** A revision as a history lists it. */
export interface RevisionView extends RevisionSummary {
  /** True for the deck's latest revision. */
  isHead: boolean;
  /** True when the deck's list is, right now, exactly this revision's list. */
  matchesCurrent: boolean;
}

export interface RevisionListItem extends RevisionView {
  /** What changed from the revision this one was made on top of. Null for the first. */
  changes: ChangeSummary | null;
}

export interface RevisionList {
  deck: DeckSummary;
  /** The list being worked on, for the row above the revisions. */
  current: {
    dirty: boolean;
    mainCount: number;
    sideCount: number;
    listChangedAt: Date;
    /** What has changed since the latest revision. Null when the deck has none. */
    changes: ChangeSummary | null;
  };
  /** Newest first. */
  revisions: RevisionListItem[];
  hasMore: boolean;
}

export interface RevisionDetail {
  deck: DeckSummary;
  revision: RevisionView;
  /** The numbers of the revisions either side of this one. */
  older: number | null;
  newer: number | null;
  /** What changed from the revision this one was made on top of. Null for the first. */
  changes: ChangeSummary | null;
  main: DeckCardView[];
  side: DeckCardView[];
  /** What the deck's format, as it is set now, says about this list. */
  legality: DeckLegality;
}

/** One side of a comparison: a revision, or the list being worked on. */
export interface VersionView {
  /** A revision's number, or `current` for the list being worked on. */
  ref: number | 'current';
  /** The revision. Null for `current`. */
  revision: RevisionSummary | null;
  /** When it was saved; for `current`, when the list last changed. */
  at: Date;
  mainCount: number;
  sideCount: number;
}

export interface CompareRow {
  oracleId: string;
  name: string;
  typeLine: string;
  manaCost: string | null;
  typeGroup: DeckTypeGroup;
  /** Copies on each side. */
  from: number;
  to: number;
  delta: number;
  kind: DeckChangeKind;
  /** True when the card is on both sides with another printing chosen. */
  printingChanged: boolean;
  /** The printing chosen on each side. Null: any printing, or the card is not on that side. */
  fromPrinting: PrintingRef | null;
  toPrinting: PrintingRef | null;
  /** The printing to show a picture of. */
  displayPrinting: PrintingRef | null;
}

export interface Comparison {
  deck: DeckSummary;
  from: VersionView;
  to: VersionView;
  /**
   * `forward` reads from the older list to the newer one. `reversed` reads
   * the other way, so what was added shows as removed. `same` when both
   * sides are the same version.
   */
  direction: 'forward' | 'reversed' | 'same';
  /** True when the two lists hold the same cards, quantities and printings. */
  identical: boolean;
  summary: Record<DeckZone, DeckZoneSummary>;
  /** Every card on either side, unchanged ones included, by type and then by name. */
  main: CompareRow[];
  side: CompareRow[];
}

function revisionView(deck: DeckState, revision: RevisionState): RevisionView {
  return {
    ...revisionSummary(revision),
    isHead: deck.head?.id === revision.id,
    matchesCurrent: revision.contentHash === deck.listHash,
  };
}

async function entriesOfRevision(scope: ActorScope, revisionId: string): Promise<DeckEntry[]> {
  return (await loadRevisionEntries(scope, [revisionId])).get(revisionId) ?? [];
}

/**
 * Saves a revision of the list as it is now, with a name if one is given.
 * Refused when nothing has changed since the latest revision: the answer to
 * "what did this deck look like then" should not be two revisions of one list.
 */
export async function saveRevision(
  scope: ActorScope,
  deckId: string,
  input: { name?: string | null | undefined; note?: string | null | undefined },
): Promise<{ deck: DeckView; revision: RevisionSummary }> {
  const deck = await lockDeck(scope, deckId);
  const revision = await takeRevision(scope, deckId, { kind: 'saved', ...input });
  if (!revision) {
    throw new AppError(
      409,
      'no_changes',
      deck.head === null
        ? 'This deck is empty. Add a card, then save a revision.'
        : `Nothing has changed since r${deck.head.number}, so there is nothing to save.`,
      deck.head === null ? undefined : { head: deck.head.number },
    );
  }
  return { deck: await getDeck(scope, deckId), revision: revisionSummary(revision) };
}

/** A deck's revisions, newest first, each with what it changed. */
export async function listRevisions(
  scope: ActorScope,
  deckId: string,
  page: { limit: number; offset: number },
): Promise<RevisionList> {
  const deck = await holdDeck(scope, deckId);
  const found = await loadRevisions(scope, deckId, { limit: page.limit + 1, offset: page.offset });
  const revisions = found.slice(0, page.limit);

  // Each revision's list, and the list of the one it was made on top of.
  const ids = new Set<string>();
  for (const revision of revisions) {
    ids.add(revision.id);
    if (revision.parentId !== null) ids.add(revision.parentId);
  }
  if (deck.head) ids.add(deck.head.id);
  const lists = await loadRevisionEntries(scope, [...ids]);
  const working = await loadEntries(scope, deckId);
  const lookup = await lookupCards(scope, deck.format, [...lists.values(), working]);

  return {
    deck: deckSummary(deck),
    current: {
      dirty: deck.dirty,
      mainCount: deck.mainCount,
      sideCount: deck.sideCount,
      listChangedAt: deck.listChangedAt,
      changes: deck.head ? changesBetween(lookup, lists.get(deck.head.id) ?? [], working) : null,
    },
    revisions: revisions.map((revision) => ({
      ...revisionView(deck, revision),
      changes:
        revision.parentId === null
          ? null
          : changesBetween(
              lookup,
              lists.get(revision.parentId) ?? [],
              lists.get(revision.id) ?? [],
            ),
    })),
    hasMore: found.length > page.limit,
  };
}

async function revisionDetail(
  scope: ActorScope,
  deck: DeckState,
  revision: RevisionState,
): Promise<RevisionDetail> {
  const lists = await loadRevisionEntries(
    scope,
    revision.parentId === null ? [revision.id] : [revision.id, revision.parentId],
  );
  const entries = lists.get(revision.id) ?? [];
  const parent = revision.parentId === null ? null : (lists.get(revision.parentId) ?? []);
  const lookup = await lookupCards(scope, deck.format, [entries, parent ?? []]);
  return {
    deck: deckSummary(deck),
    revision: revisionView(deck, revision),
    older: revision.number > 1 ? revision.number - 1 : null,
    newer: revision.number < deck.revisionCount ? revision.number + 1 : null,
    changes: parent === null ? null : changesBetween(lookup, parent, entries),
    main: zoneCards(lookup, entries, 'main'),
    side: zoneCards(lookup, entries, 'side'),
    legality: checkLegality(lookup, deck.format, entries),
  };
}

/** One revision, with its whole list. */
export async function getRevision(
  scope: ActorScope,
  deckId: string,
  number: number,
): Promise<RevisionDetail> {
  const deck = await holdDeck(scope, deckId);
  return revisionDetail(scope, deck, await loadRevision(scope, deckId, number));
}

/**
 * The deck as it was at a moment: the latest revision made at or before it.
 * For "as it was on a date", the moment is the end of that day where the
 * person asking is.
 */
export async function getRevisionAsOf(
  scope: ActorScope,
  deckId: string,
  at: Date,
): Promise<RevisionDetail> {
  const deck = await holdDeck(scope, deckId);
  const revision = await loadRevisionAsOf(scope, deckId, at);
  if (!revision) {
    const [first] = await loadRevisionsByNumber(scope, deckId, [1]);
    throw new AppError(
      404,
      'no_revision_then',
      first ? 'This deck had no revision yet at that time.' : 'This deck has no revisions yet.',
      { firstRevisionAt: first?.createdAt ?? null, deckCreatedAt: deck.createdAt },
    );
  }
  return revisionDetail(scope, deck, revision);
}

/**
 * Names a revision, or changes its note. These two are the only things
 * about a revision that can change; null takes one away.
 */
export async function renameRevision(
  scope: ActorScope,
  deckId: string,
  number: number,
  change: { name?: string | null | undefined; note?: string | null | undefined },
): Promise<RevisionView> {
  await lockDeck(scope, deckId);
  const revision = await loadRevision(scope, deckId, number);
  if (change.name !== undefined || change.note !== undefined) {
    await scope.trx
      .updateTable('deck_revision')
      .set({
        ...(change.name === undefined ? {} : { name: change.name }),
        ...(change.note === undefined ? {} : { note: change.note }),
      })
      .where('owner_id', '=', scope.actor.userId)
      .where('id', '=', revision.id)
      .execute();
  }
  const deck = await loadDeck(scope, deckId);
  return revisionView(deck, await loadRevision(scope, deckId, number));
}

export interface RestoreResult {
  deck: DeckView;
  /** The new revision that holds the restored list. */
  revision: RevisionSummary;
  /** The revision that kept the unsaved changes the restore replaced, if there were any. */
  autoSaved: RevisionSummary | null;
}

/**
 * Brings a revision's list back as the deck's list, as a new revision on top
 * of the history. No existing revision is changed. Unsaved changes are saved
 * as an automatic revision first, so restoring never loses work.
 *
 * Refused when the deck's list is already that revision's list: there is
 * nothing to bring back.
 */
export async function restoreRevision(
  scope: ActorScope,
  deckId: string,
  number: number,
): Promise<RestoreResult> {
  const deck = await lockDeck(scope, deckId);
  const target = await loadRevision(scope, deckId, number);
  if (target.contentHash === deck.listHash) {
    throw new AppError(
      409,
      'already_current',
      `The deck already holds the list of r${target.number}.`,
    );
  }
  const autoSaved = await takeRevision(scope, deckId, { kind: 'auto' });
  await copyRevisionToList(scope, deckId, target.id);
  const revision = await takeRevision(scope, deckId, {
    kind: 'restore',
    name: `Restored r${target.number}`,
    restoredFromId: target.id,
  });
  // The list was not the target's before, so it differs from the head now.
  if (!revision) throw conflict(`r${target.number} could not be restored.`);
  return {
    deck: await getDeck(scope, deckId),
    revision: revisionSummary(revision),
    autoSaved: autoSaved ? revisionSummary(autoSaved) : null,
  };
}

interface Version {
  view: VersionView;
  entries: DeckEntry[];
  /** Where it sits in time: its number, or after every revision for unsaved changes. */
  order: number;
}

async function loadVersion(
  scope: ActorScope,
  deck: DeckState,
  ref: number | 'current',
): Promise<Version> {
  if (ref === 'current') {
    return {
      view: {
        ref,
        revision: null,
        at: deck.listChangedAt,
        mainCount: deck.mainCount,
        sideCount: deck.sideCount,
      },
      entries: await loadEntries(scope, deck.id),
      // A list with nothing unsaved is the latest revision's list.
      order: !deck.dirty && deck.head ? deck.head.number : Number.POSITIVE_INFINITY,
    };
  }
  const revision = await loadRevision(scope, deck.id, ref);
  return {
    view: {
      ref,
      revision: revisionSummary(revision),
      at: revision.createdAt,
      mainCount: revision.mainCount,
      sideCount: revision.sideCount,
    },
    entries: await entriesOfRevision(scope, revision.id),
    order: revision.number,
  };
}

function singlePrinting(
  lookup: CardLookup,
  printings: readonly { printingId: string | null }[],
): PrintingRef | null {
  const [only] = printings;
  if (printings.length !== 1 || !only || only.printingId === null) return null;
  return printingRef(lookup.printings.get(only.printingId));
}

/**
 * Compares any two versions of a deck: two revisions, or a revision and the
 * list being worked on. The same rows serve a side-by-side and a unified
 * reading.
 */
export async function compareVersions(
  scope: ActorScope,
  deckId: string,
  fromRef: number | 'current',
  toRef: number | 'current',
): Promise<Comparison> {
  const deck = await holdDeck(scope, deckId);
  const from = await loadVersion(scope, deck, fromRef);
  const to = await loadVersion(scope, deck, toRef);
  const lookup = await lookupCards(scope, deck.format, [from.entries, to.entries]);
  const diff = diffDeckLists(from.entries, to.entries);

  const rows = (zone: DeckZone): CompareRow[] =>
    diff.rows
      .filter((row) => row.zone === zone)
      .map((row) => {
        const card = cardOf(lookup, row.oracleId);
        const fromPrinting = singlePrinting(lookup, row.fromPrintings);
        const toPrinting = singlePrinting(lookup, row.toPrintings);
        return {
          oracleId: row.oracleId,
          name: card.name,
          typeLine: card.typeLine,
          manaCost: card.manaCost,
          typeGroup: card.typeGroup,
          from: row.from,
          to: row.to,
          delta: row.delta,
          kind: row.kind,
          printingChanged: row.printingChanged,
          fromPrinting,
          toPrinting,
          displayPrinting:
            toPrinting ?? fromPrinting ?? printingRef(lookup.defaults.get(row.oracleId)),
        };
      })
      .sort(compareDeckCards);

  return {
    deck: deckSummary(deck),
    from: from.view,
    to: to.view,
    direction: from.order === to.order ? 'same' : from.order < to.order ? 'forward' : 'reversed',
    identical: diff.identical,
    summary: diff.summary,
    main: rows('main'),
    side: rows('side'),
  };
}
