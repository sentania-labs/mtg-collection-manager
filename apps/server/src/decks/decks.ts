import {
  DECK_ZONES,
  diffDeckLists,
  foldCardName,
  formatDeckList,
  formatName,
  hasDeckRules,
  KNOWN_FORMATS,
  MAX_DECK_ENTRIES,
  MAX_DECK_ENTRY_QUANTITY,
  parseDeckList,
  pickDeckPrinting,
  type DeckEntry,
  type DeckZone,
  type LegalityStatus,
} from '@arcana/domain';
import { sql, type Kysely } from 'kysely';
import { pricesAsOf, searchCards } from '../catalog/queries.js';
import type { ActorScope } from '../db/runtime.js';
import type { GlobalTables } from '../db/schema.js';
import { cardsByName, loadCards as loadCandidates } from '../inventory/imports.js';
import { AppError, conflict, invalid, notFound } from '../platform/errors.js';
import { catalogFormats, loadCards, loadOwned, loadPrintings } from './cards.js';
import {
  copyRevisionToList,
  deckSummary,
  holdDeck,
  loadDeck,
  loadDecks,
  loadEntries,
  loadRevision,
  loadRevisionEntries,
  lockDeck,
  replaceEntries,
  revisionSummary,
  takeRevision,
  touchDeck,
  type DeckState,
  type DeckSummary,
  type RevisionSummary,
} from './store.js';
import {
  checkLegality,
  lookupCards,
  ownershipOf,
  summariseChanges,
  valueOf,
  workingZoneCards,
  type ChangeSummary,
  type DeckLegality,
  type DeckOwnership,
  type WorkingCardView,
} from './view.js';

/**
 * Decks and the list each one is working on.
 *
 * Every edit to a list is kept the moment it is made. An edit is not a
 * revision: revisions are taken when the account saves one, when the list
 * has been left alone with unsaved changes, and before a restore or a
 * replace would overwrite unsaved changes (revisions.ts, auto-revisions.ts).
 *
 * One printing is chosen per card per deck (decision D6): choosing a
 * printing for a card applies to its copies in both zones.
 */

/** A deck with everything the editor shows. */
export interface DeckView extends DeckSummary {
  /** How the list differs from the latest revision. Null when the deck has none. */
  changes: ChangeSummary | null;
  main: WorkingCardView[];
  side: WorkingCardView[];
  legality: DeckLegality;
  ownership: DeckOwnership;
  /** Scryfall's estimate for the whole list, as a decimal string. Not a quote. */
  value: string | null;
  /** When Scryfall took the prices. */
  pricesAsOf: Date | null;
}

/** The catalog's tables, read through the actor's transaction. */
const catalogOf = (scope: ActorScope) => scope.trx as unknown as Kysely<GlobalTables>;

async function deckView(scope: ActorScope, deck: DeckState): Promise<DeckView> {
  const entries = await loadEntries(scope, deck.id);
  const headEntries =
    deck.head === null
      ? null
      : ((await loadRevisionEntries(scope, [deck.head.id])).get(deck.head.id) ?? []);
  const lookup = await lookupCards(scope, deck.format, [entries, headEntries ?? []], {
    owned: true,
  });
  const diff = headEntries === null ? null : diffDeckLists(headEntries, entries);
  return {
    ...deckSummary(deck),
    changes: diff === null ? null : summariseChanges(lookup, diff),
    main: workingZoneCards(lookup, entries, 'main', diff),
    side: workingZoneCards(lookup, entries, 'side', diff),
    legality: checkLegality(lookup, deck.format, entries),
    ownership: ownershipOf(lookup, entries),
    value: valueOf(lookup, entries),
    pricesAsOf: await pricesAsOf(catalogOf(scope)),
  };
}

export async function listDecks(scope: ActorScope): Promise<DeckSummary[]> {
  return (await loadDecks(scope)).map(deckSummary);
}

export async function getDeck(scope: ActorScope, id: string): Promise<DeckView> {
  return deckView(scope, await holdDeck(scope, id));
}

// ---------------------------------------------------------------------------
// Formats
// ---------------------------------------------------------------------------

export interface FormatView {
  format: string;
  name: string;
  /** Whether a whole deck is checked for this format, or only its cards one by one. */
  deckRules: boolean;
  /** Whether the catalog has legality for it. False before the first card data sync. */
  inCatalog: boolean;
}

/** The formats a deck can be built for: the ones known here, then any others the catalog has. */
export async function listDeckFormats(scope: ActorScope): Promise<FormatView[]> {
  const inCatalog = new Set(await catalogFormats(scope));
  const others = [...inCatalog].filter((format) => !KNOWN_FORMATS.includes(format));
  return [...KNOWN_FORMATS, ...others].map((format) => ({
    format,
    name: formatName(format),
    deckRules: hasDeckRules(format),
    inCatalog: inCatalog.has(format),
  }));
}

async function checkFormat(scope: ActorScope, format: string): Promise<void> {
  if (KNOWN_FORMATS.includes(format)) return;
  if ((await catalogFormats(scope)).includes(format)) return;
  throw invalid(`“${format}” is not a format Arcana knows.`);
}

// ---------------------------------------------------------------------------
// Decks
// ---------------------------------------------------------------------------

export async function createDeck(
  scope: ActorScope,
  input: { name: string; format: string },
): Promise<DeckView> {
  await checkFormat(scope, input.format);
  const row = await scope.trx
    .insertInto('deck')
    .values({ owner_id: scope.actor.userId, name: input.name, format: input.format })
    .returning('id')
    .executeTakeFirstOrThrow();
  return getDeck(scope, row.id);
}

export async function updateDeck(
  scope: ActorScope,
  id: string,
  change: { name?: string | undefined; format?: string | undefined },
): Promise<DeckView> {
  await lockDeck(scope, id);
  if (change.format !== undefined) await checkFormat(scope, change.format);
  await scope.trx
    .updateTable('deck')
    .set({
      ...(change.name === undefined ? {} : { name: change.name }),
      ...(change.format === undefined ? {} : { format: change.format }),
      updated_at: sql<Date>`now()`,
    })
    .where('owner_id', '=', scope.actor.userId)
    .where('id', '=', id)
    .execute();
  return getDeck(scope, id);
}

/**
 * Deletes a deck. Its list and its revisions stay where they are, so that
 * `undeleteDeck` can bring it back exactly as it was; a deleted deck is
 * simply not found by anything else.
 */
export async function deleteDeck(scope: ActorScope, id: string): Promise<void> {
  await lockDeck(scope, id);
  await scope.trx
    .updateTable('deck')
    .set({ deleted_at: sql<Date>`now()`, updated_at: sql<Date>`now()` })
    .where('owner_id', '=', scope.actor.userId)
    .where('id', '=', id)
    .execute();
}

/** Brings a deleted deck back, with its list and every revision. */
export async function undeleteDeck(scope: ActorScope, id: string): Promise<DeckView> {
  const restored = await scope.trx
    .updateTable('deck')
    .set({ deleted_at: null, updated_at: sql<Date>`now()` })
    .where('owner_id', '=', scope.actor.userId)
    .where('id', '=', id)
    .where('deleted_at', 'is not', null)
    .returning('id')
    .executeTakeFirst();
  // Not deleted is not an error: asking twice gives the same deck.
  if (!restored) await loadDeck(scope, id);
  return getDeck(scope, id);
}

// ---------------------------------------------------------------------------
// The working list
// ---------------------------------------------------------------------------

/**
 * Checks that every row names a card that can be in a deck, and that a
 * printing named with it is a printing of that card.
 */
async function checkEntries(scope: ActorScope, entries: readonly DeckEntry[]): Promise<void> {
  const cards = await loadCards(
    scope,
    entries.map((entry) => entry.oracleId),
    'legacy',
  );
  const printings = await loadPrintings(
    scope,
    entries.flatMap((entry) => (entry.printingId === null ? [] : [entry.printingId])),
  );
  for (const entry of entries) {
    const card = cards.get(entry.oracleId);
    if (!card || card.withdrawn) throw notFound('Card');
    if (card.extra) {
      throw invalid(`${card.name} is a token, emblem or art card, and cannot be put in a deck.`);
    }
    if (entry.printingId !== null) {
      const printing = printings.get(entry.printingId);
      if (!printing) throw notFound('Printing');
      if (printing.oracleId !== entry.oracleId) {
        throw invalid(`That printing is not a printing of ${card.name}.`);
      }
    }
  }
}

/** Refuses a list that is too large to be a deck. */
function checkSize(entries: readonly DeckEntry[]): void {
  if (entries.length > MAX_DECK_ENTRIES) {
    throw invalid(`A deck holds at most ${MAX_DECK_ENTRIES} different cards.`);
  }
  if (entries.some((entry) => entry.quantity > MAX_DECK_ENTRY_QUANTITY)) {
    throw invalid(`A deck holds at most ${MAX_DECK_ENTRY_QUANTITY} copies of a card in one zone.`);
  }
}

/** One card's place in a list: its copies in each zone, and the printing chosen for it. */
interface CardPlace {
  main: number;
  side: number;
  printingId: string | null;
}

/**
 * A list as one place per card. Rows that disagree about a card's printing
 * (which only a list written some other way could hold) settle on the first
 * printing named.
 */
function placesOf(entries: readonly DeckEntry[]): Map<string, CardPlace> {
  const places = new Map<string, CardPlace>();
  for (const entry of entries) {
    const place = places.get(entry.oracleId) ?? { main: 0, side: 0, printingId: null };
    place[entry.zone] += entry.quantity;
    place.printingId ??= entry.printingId;
    places.set(entry.oracleId, place);
  }
  return places;
}

function entriesOf(places: ReadonlyMap<string, CardPlace>): DeckEntry[] {
  return [...places].flatMap(([oracleId, place]) =>
    DECK_ZONES.filter((zone) => place[zone] > 0).map((zone) => ({
      zone,
      oracleId,
      printingId: place.printingId,
      quantity: place[zone],
    })),
  );
}

/** Writes one card's place: its rows are replaced by at most one per zone, all of one printing. */
async function writeCard(
  scope: ActorScope,
  deckId: string,
  oracleId: string,
  before: CardPlace,
  place: CardPlace,
): Promise<void> {
  const unchanged =
    before.main === place.main &&
    before.side === place.side &&
    (place.main + place.side === 0 || before.printingId === place.printingId);
  if (unchanged) return;
  const owner = scope.actor.userId;
  await scope.trx
    .deleteFrom('deck_entry')
    .where('owner_id', '=', owner)
    .where('deck_id', '=', deckId)
    .where('oracle_id', '=', oracleId)
    .execute();
  const rows = DECK_ZONES.filter((zone) => place[zone] > 0).map((zone) => ({
    owner_id: owner,
    deck_id: deckId,
    zone,
    oracle_id: oracleId,
    printing_id: place.printingId,
    quantity: place[zone],
  }));
  if (rows.length > 0) await scope.trx.insertInto('deck_entry').values(rows).execute();
  await touchDeck(scope, deckId, true);
}

async function placeOf(scope: ActorScope, deckId: string, oracleId: string): Promise<CardPlace> {
  const entries = (await loadEntries(scope, deckId)).filter((entry) => entry.oracleId === oracleId);
  return placesOf(entries).get(oracleId) ?? { main: 0, side: 0, printingId: null };
}

async function checkRoom(scope: ActorScope, deckId: string, adding: number): Promise<void> {
  const row = await scope.trx
    .selectFrom('deck_entry')
    .select((eb) => eb.fn.countAll<string>().as('count'))
    .where('owner_id', '=', scope.actor.userId)
    .where('deck_id', '=', deckId)
    .executeTakeFirstOrThrow();
  if (Number(row.count) + adding > MAX_DECK_ENTRIES) {
    throw invalid(`A deck holds at most ${MAX_DECK_ENTRIES} different cards.`);
  }
}

/**
 * Adds copies of a card to one zone. A printing given here becomes the
 * card's printing in the whole deck; left out, the card keeps the printing
 * it has, or none.
 */
export async function addDeckCard(
  scope: ActorScope,
  deckId: string,
  input: {
    oracleId: string;
    zone: DeckZone;
    quantity: number;
    printingId?: string | null | undefined;
  },
): Promise<DeckView> {
  await lockDeck(scope, deckId);
  const place = await placeOf(scope, deckId, input.oracleId);
  const next: CardPlace = {
    ...place,
    [input.zone]: place[input.zone] + input.quantity,
    printingId: input.printingId === undefined ? place.printingId : input.printingId,
  };
  if (next[input.zone] > MAX_DECK_ENTRY_QUANTITY) {
    throw invalid(`A deck holds at most ${MAX_DECK_ENTRY_QUANTITY} copies of a card in one zone.`);
  }
  await checkEntries(scope, [
    { zone: input.zone, oracleId: input.oracleId, printingId: next.printingId, quantity: 1 },
  ]);
  if (place[input.zone] === 0) await checkRoom(scope, deckId, 1);
  await writeCard(scope, deckId, input.oracleId, place, next);
  return getDeck(scope, deckId);
}

/**
 * Sets how many copies of a card each zone holds, and the printing chosen
 * for it. What is left out stays as it is. Zero in both zones takes the card
 * out of the deck. Saying the same thing twice changes nothing the second
 * time, so a request that may not have arrived can be sent again.
 */
export async function setDeckCard(
  scope: ActorScope,
  deckId: string,
  oracleId: string,
  change: {
    main?: number | undefined;
    side?: number | undefined;
    printingId?: string | null | undefined;
  },
): Promise<DeckView> {
  await lockDeck(scope, deckId);
  const place = await placeOf(scope, deckId, oracleId);
  const next: CardPlace = {
    main: change.main ?? place.main,
    side: change.side ?? place.side,
    printingId: change.printingId === undefined ? place.printingId : change.printingId,
  };
  if (next.main + next.side > 0) {
    await checkEntries(scope, [
      { zone: 'main', oracleId, printingId: next.printingId, quantity: 1 },
    ]);
    const before = Number(place.main > 0) + Number(place.side > 0);
    const after = Number(next.main > 0) + Number(next.side > 0);
    if (after > before) await checkRoom(scope, deckId, after - before);
  }
  await writeCard(scope, deckId, oracleId, place, next);
  return getDeck(scope, deckId);
}

/** Takes a card out of the deck, both zones. A card that is not in the deck is no error. */
export async function removeDeckCard(
  scope: ActorScope,
  deckId: string,
  oracleId: string,
): Promise<DeckView> {
  await lockDeck(scope, deckId);
  const place = await placeOf(scope, deckId, oracleId);
  await writeCard(scope, deckId, oracleId, place, { main: 0, side: 0, printingId: null });
  return getDeck(scope, deckId);
}

/**
 * Replaces the whole working list. Unsaved changes are saved as an automatic
 * revision first, so that replacing a list never loses work.
 */
export async function replaceDeckList(
  scope: ActorScope,
  deckId: string,
  input: { cards: readonly DeckEntry[] },
): Promise<{ deck: DeckView; autoSaved: RevisionSummary | null }> {
  await lockDeck(scope, deckId);
  const places = placesOf(input.cards);
  for (const entry of input.cards) {
    if (entry.printingId !== null && places.get(entry.oracleId)?.printingId !== entry.printingId) {
      throw invalid('A deck holds one printing of a card. Choose one printing for each card.');
    }
  }
  const entries = entriesOf(places);
  checkSize(entries);
  await checkEntries(scope, entries);
  const autoSaved = await takeRevision(scope, deckId, { kind: 'auto' });
  await replaceEntries(scope, deckId, entries);
  return {
    deck: await getDeck(scope, deckId),
    autoSaved: autoSaved ? revisionSummary(autoSaved) : null,
  };
}

/** Throws away the changes made since the latest revision: the list goes back to it. */
export async function discardDeckChanges(scope: ActorScope, deckId: string): Promise<DeckView> {
  const deck = await lockDeck(scope, deckId);
  if (deck.head === null) {
    throw conflict('This deck has no revision to go back to.');
  }
  if (deck.dirty) await copyRevisionToList(scope, deckId, deck.head.id);
  return getDeck(scope, deckId);
}

// ---------------------------------------------------------------------------
// Text
// ---------------------------------------------------------------------------

export interface UnrecognisedLine {
  line: number;
  text: string;
  /** Why, in words, for people. No full stop. */
  message: string;
}

export interface DeckImportResult {
  deck: DeckView;
  /** Copies added to the list, and the lines they came from. */
  imported: { cards: number; lines: number };
  /** Lines that were not added, and why. */
  unrecognised: UnrecognisedLine[];
  /** Lines left out on purpose: a maybeboard, tokens. */
  ignored: number;
  /** The revision that kept unsaved changes before a replace. */
  autoSaved: RevisionSummary | null;
}

/**
 * Reads a pasted list into a deck. `add` adds its cards to the list; `replace`
 * makes the list exactly what was pasted, after saving any unsaved changes
 * as an automatic revision.
 *
 * Lines that name no card Arcana knows are reported and the rest are
 * applied. A line's printing is used when it names exactly one printing of
 * its card, and ignored otherwise: a deck does not need one.
 */
export async function importDeckText(
  scope: ActorScope,
  deckId: string,
  input: { text: string; mode: 'add' | 'replace' },
): Promise<DeckImportResult> {
  await lockDeck(scope, deckId);
  const parsed = parseDeckList(input.text);
  const unrecognised: UnrecognisedLine[] = parsed.problems.map((problem) => ({
    line: problem.lineNo,
    text: problem.text,
    message: problem.message,
  }));

  const folded = (name: string) => foldCardName(name);
  const names = new Set<string>();
  for (const line of parsed.lines) {
    names.add(folded(line.name));
    if (line.wholeName !== null) names.add(folded(line.wholeName));
  }
  const byName = await cardsByName(
    scope,
    [...names].filter((name) => name !== ''),
  );

  // Which card each line names. A name that is no card is tried once more as
  // the whole line, for the few cards whose names end in brackets.
  const named = parsed.lines.map((line) => {
    const byShort = byName.get(folded(line.name)) ?? [];
    const byWhole = line.wholeName === null ? [] : (byName.get(folded(line.wholeName)) ?? []);
    return byShort.length > 0
      ? { line, ids: byShort, printing: true }
      : { line, ids: byWhole, printing: false };
  });
  const candidateIds = named.flatMap(({ ids }) => (ids.length === 1 ? ids : []));
  const candidates = await loadCandidates(scope, candidateIds);
  const cards = await loadCards(scope, candidateIds, 'legacy');

  const imported: DeckEntry[] = [];
  let lines = 0;
  for (const { line, ids, printing } of named) {
    const refuse = (message: string) => {
      unrecognised.push({ line: line.lineNo, text: line.text, message });
    };
    const [oracleId] = ids;
    if (oracleId === undefined) {
      refuse(`No card named “${line.name}”`);
      continue;
    }
    if (ids.length > 1) {
      refuse(`More than one card is named “${line.name}”`);
      continue;
    }
    const card = cards.get(oracleId);
    if (!card || card.extra) {
      refuse(`“${line.name}” is a token, emblem or art card, not a card for a deck`);
      continue;
    }
    imported.push({
      zone: line.zone,
      oracleId,
      printingId: printing
        ? pickDeckPrinting(line, candidates.get(oracleId)?.printings ?? [])
        : null,
      quantity: line.quantity,
    });
    lines += 1;
  }
  unrecognised.sort((a, b) => a.line - b.line);

  if (imported.length === 0) {
    throw new AppError(
      400,
      'no_cards',
      unrecognised.length > 0
        ? 'None of those lines names a card Arcana knows.'
        : 'There is no list to read yet. Each line needs a card name, for example “4 Brainstorm”.',
      { unrecognised: unrecognised.slice(0, 100), ignored: parsed.ignored },
    );
  }

  // One printing per card: the last one the pasted list names for the card;
  // failing that, when adding, the one the deck already has.
  const existing = input.mode === 'add' ? await loadEntries(scope, deckId) : [];
  const places = placesOf(existing);
  for (const entry of imported) {
    const place = places.get(entry.oracleId) ?? { main: 0, side: 0, printingId: null };
    place[entry.zone] += entry.quantity;
    if (entry.printingId !== null) place.printingId = entry.printingId;
    places.set(entry.oracleId, place);
  }
  const entries = entriesOf(places);
  checkSize(entries);

  const autoSaved =
    input.mode === 'replace' ? await takeRevision(scope, deckId, { kind: 'auto' }) : undefined;
  await replaceEntries(scope, deckId, entries);

  return {
    deck: await getDeck(scope, deckId),
    imported: { cards: imported.reduce((sum, entry) => sum + entry.quantity, 0), lines },
    unrecognised,
    ignored: parsed.ignored,
    autoSaved: autoSaved ? revisionSummary(autoSaved) : null,
  };
}

/** A list as text: the working list, or one revision's. */
export async function exportDeckText(
  scope: ActorScope,
  deckId: string,
  revisionNumber: number | undefined,
): Promise<{ name: string; revision: number | null; text: string }> {
  const deck = await holdDeck(scope, deckId);
  let entries: DeckEntry[];
  if (revisionNumber === undefined) {
    entries = await loadEntries(scope, deckId);
  } else {
    const revision = await loadRevision(scope, deckId, revisionNumber);
    entries = (await loadRevisionEntries(scope, [revision.id])).get(revision.id) ?? [];
  }
  const lookup = await lookupCards(scope, deck.format, [entries]);
  const text = formatDeckList(
    entries.map((entry) => {
      const printing =
        entry.printingId === null ? undefined : lookup.printings.get(entry.printingId);
      return {
        zone: entry.zone,
        quantity: entry.quantity,
        name: lookup.cards.get(entry.oracleId)?.name ?? entry.oracleId,
        setCode: printing?.set.code ?? null,
        collectorNumber: printing?.collectorNumber ?? null,
      };
    }),
  );
  return { name: deck.name, revision: revisionNumber ?? null, text };
}

// ---------------------------------------------------------------------------
// Finding cards for a deck, and decks for a card
// ---------------------------------------------------------------------------

export interface DeckSearchCard {
  oracleId: string;
  name: string;
  typeLine: string;
  manaCost: string | null;
  cmc: number;
  colors: string[];
  /** What the deck's format says about the card. Null when the catalog has no word on the format. */
  legality: LegalityStatus | null;
  /** Every copy the account owns, in any printing. */
  owned: number;
  /** Copies already in the deck. */
  main: number;
  side: number;
}

/**
 * Cards to add to a deck, by part of a name: each with what the deck's
 * format says about it, how many the account owns and how many the deck
 * already holds. Tokens, emblems and art cards are left out.
 */
export async function searchDeckCards(
  scope: ActorScope,
  deckId: string,
  query: { q: string; limit: number },
): Promise<{ cards: DeckSearchCard[]; hasMore: boolean; fuzzy: boolean }> {
  const deck = await holdDeck(scope, deckId);
  const found = await searchCards(catalogOf(scope), {
    q: query.q,
    extras: false,
    includePrintings: false,
    limit: query.limit,
    offset: 0,
  });
  const ids = found.cards.map((card) => card.oracleId);
  const cards = await loadCards(scope, ids, deck.format);
  const owned = await loadOwned(scope, ids);
  const places = placesOf(await loadEntries(scope, deckId));
  return {
    cards: found.cards.map((card) => ({
      oracleId: card.oracleId,
      name: card.name,
      typeLine: card.typeLine,
      manaCost: card.manaCost,
      cmc: card.cmc,
      colors: card.colors,
      legality: cards.get(card.oracleId)?.legality ?? null,
      owned: owned.get(card.oracleId)?.total ?? 0,
      main: places.get(card.oracleId)?.main ?? 0,
      side: places.get(card.oracleId)?.side ?? 0,
    })),
    hasMore: found.hasMore,
    fuzzy: found.fuzzy,
  };
}

export interface CardUsage {
  oracleId: string;
  /** The account's decks whose lists hold the card, by name. */
  decks: { id: string; name: string; main: number; side: number }[];
}

/**
 * Which of the account's decks use each of some cards, and how many copies:
 * the collection's "In decks". From the working lists, and so not a
 * reservation: the same four cards can be in two decks.
 */
export async function deckUsage(
  scope: ActorScope,
  oracleIds: readonly string[],
): Promise<CardUsage[]> {
  const ids = [...new Set(oracleIds)];
  const usage = new Map<string, CardUsage>(
    ids.map((oracleId) => [oracleId, { oracleId, decks: [] }]),
  );
  if (ids.length === 0) return [];
  const result = await sql<{
    oracle_id: string;
    id: string;
    name: string;
    main: number;
    side: number;
  }>`
    SELECT e.oracle_id, d.id, d.name,
           coalesce(sum(e.quantity) FILTER (WHERE e.zone = 'main'), 0)::int AS main,
           coalesce(sum(e.quantity) FILTER (WHERE e.zone = 'side'), 0)::int AS side
      FROM deck_entry e
      JOIN deck d ON d.id = e.deck_id AND d.owner_id = e.owner_id
     WHERE e.owner_id = ${scope.actor.userId} AND d.deleted_at IS NULL
       AND e.oracle_id = ANY(${ids}::uuid[])
     GROUP BY e.oracle_id, d.id
     ORDER BY lower(d.name), d.id`.execute(scope.trx);
  for (const row of result.rows) {
    usage
      .get(row.oracle_id)
      ?.decks.push({ id: row.id, name: row.name, main: row.main, side: row.side });
  }
  return [...usage.values()];
}
