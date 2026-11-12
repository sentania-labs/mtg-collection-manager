import {
  changedRows,
  checkDeck,
  compareDeckCards,
  DECK_ZONES,
  diffDeckLists,
  hasDeckRules,
  type DeckChangeKind,
  type DeckDiff,
  type DeckEntry,
  type DeckProblem,
  type DeckTypeGroup,
  type DeckZone,
  type DeckZoneSummary,
  type LegalityStatus,
} from '@arcana/domain';
import type { ActorScope } from '../db/runtime.js';
import {
  loadCards,
  loadDefaultPrintings,
  loadOwned,
  loadPrintings,
  printingRef,
  type CardInfo,
  type Owned,
  type OwnedLot,
  type PrintingInfo,
  type PrintingRef,
} from './cards.js';

/**
 * Turning rows of a deck list into what a screen shows: each card with its
 * name and type, the printing chosen or one to show, what the format says
 * about it, and for the working list how many the account owns.
 */

/** One card of a list, in one zone. */
export interface DeckCardView {
  oracleId: string;
  name: string;
  typeLine: string;
  manaCost: string | null;
  cmc: number;
  colors: string[];
  layout: string;
  typeGroup: DeckTypeGroup;
  /** True when Scryfall no longer lists this card. */
  withdrawn: boolean;
  /** Copies in this zone. */
  quantity: number;
  /** The printing chosen for the card. Null: any printing. */
  printing: PrintingRef | null;
  /** The printing to show a picture of: the chosen one, else one the account owns, else the newest. */
  displayPrinting: PrintingRef | null;
  /** What the deck's format says about the card. Null when the catalog has no word on the format. */
  legality: LegalityStatus | null;
  /** Scryfall's daily estimate for one copy of the chosen printing, or of the newest. */
  unitPrice: string | null;
}

/** How a card of the working list differs from the latest revision, in its zone. */
export interface CardChange {
  /** `added`: not in the latest revision. `changed`: another quantity. `printing`: another printing. */
  kind: Exclude<DeckChangeKind, 'same' | 'removed'>;
  delta: number;
}

/** One card of the working list. */
export interface WorkingCardView extends DeckCardView {
  /** Every copy of the card the account owns, in any printing. Owning a card does not reserve it. */
  owned: number;
  /** Copies the deck asks for, main deck and sideboard together. */
  needed: number;
  /** How many more the deck asks for than the account owns. */
  missing: number;
  /** What is owned, by printing and finish. */
  ownedLots: OwnedLot[];
  /** How this differs from the latest revision. Null when it does not, or there is no revision. */
  change: CardChange | null;
}

/** One card that differs between two lists. */
export interface ChangeWord {
  zone: DeckZone;
  oracleId: string;
  name: string;
  kind: Exclude<DeckChangeKind, 'same'>;
  from: number;
  to: number;
  delta: number;
}

/** How one list differs from an earlier one, in brief. */
export interface ChangeSummary {
  identical: boolean;
  main: DeckZoneSummary;
  side: DeckZoneSummary;
  /** Every card that differs, main deck first, each zone by type and name. */
  changes: ChangeWord[];
}

export interface DeckLegality {
  format: string;
  /**
   * `deck`: cards and deck-level rules were checked. `cards`: only each
   * card's own status. `none`: the catalog has no legality for the format.
   */
  checked: 'deck' | 'cards' | 'none';
  /** Null when nothing could be checked. */
  legal: boolean | null;
  problems: DeckProblem[];
}

export interface DeckOwnership {
  /** Copies the deck asks for. */
  needed: number;
  /** How many of those the account owns: for each card, the smaller of owned and needed. */
  owned: number;
  /** The cards the account is short of, and by how many. */
  missing: { oracleId: string; name: string; quantity: number }[];
}

/** Everything the catalog and the collection say about the cards of some lists. */
export interface CardLookup {
  cards: Map<string, CardInfo>;
  printings: Map<string, PrintingInfo>;
  defaults: Map<string, PrintingInfo>;
  owned: Map<string, Owned>;
}

/** Looks up every card and printing some lists name. `owned` is left empty unless asked for. */
export async function lookupCards(
  scope: ActorScope,
  format: string,
  lists: readonly (readonly DeckEntry[])[],
  options: { owned?: boolean } = {},
): Promise<CardLookup> {
  const entries = lists.flat();
  const oracleIds = [...new Set(entries.map((entry) => entry.oracleId))];
  const cards = await loadCards(scope, oracleIds, format);
  const defaults = await loadDefaultPrintings(scope, oracleIds);
  const owned = options.owned ? await loadOwned(scope, oracleIds) : new Map<string, Owned>();
  // The printings the lists chose, and for each card the newest one owned.
  const printings = await loadPrintings(scope, [
    ...entries.flatMap((entry) => (entry.printingId === null ? [] : [entry.printingId])),
    ...[...owned.values()].flatMap((card) => card.lots.slice(0, 1).map((lot) => lot.printingId)),
  ]);
  return { cards, printings, defaults, owned };
}

/** A card the catalog no longer has at all. It cannot happen while the foreign keys hold. */
function unknownCard(oracleId: string): CardInfo {
  return {
    oracleId,
    name: 'Unknown card',
    typeLine: '',
    manaCost: null,
    cmc: 0,
    colors: [],
    layout: 'normal',
    oracleText: null,
    typeGroup: 'Other',
    extra: false,
    withdrawn: true,
    legality: null,
  };
}

export const cardOf = (lookup: CardLookup, oracleId: string): CardInfo =>
  lookup.cards.get(oracleId) ?? unknownCard(oracleId);

function cardView(lookup: CardLookup, entry: DeckEntry): DeckCardView {
  const card = cardOf(lookup, entry.oracleId);
  const chosen = entry.printingId === null ? undefined : lookup.printings.get(entry.printingId);
  const ownedLot = lookup.owned.get(entry.oracleId)?.lots[0];
  const owned = ownedLot === undefined ? undefined : lookup.printings.get(ownedLot.printingId);
  const newest = lookup.defaults.get(entry.oracleId);
  return {
    oracleId: card.oracleId,
    name: card.name,
    typeLine: card.typeLine,
    manaCost: card.manaCost,
    cmc: card.cmc,
    colors: card.colors,
    layout: card.layout,
    typeGroup: card.typeGroup,
    withdrawn: card.withdrawn,
    quantity: entry.quantity,
    printing: printingRef(chosen),
    displayPrinting: printingRef(chosen ?? owned ?? newest),
    legality: card.legality,
    unitPrice: (chosen ?? newest)?.unitPrice ?? null,
  };
}

/** The cards of one zone of a list, by type and then by name. */
export function zoneCards(
  lookup: CardLookup,
  entries: readonly DeckEntry[],
  zone: DeckZone,
): DeckCardView[] {
  return entries
    .filter((entry) => entry.zone === zone)
    .map((entry) => cardView(lookup, entry))
    .sort(compareDeckCards);
}

/** Copies of each card a list asks for, across its zones. */
export function neededByCard(entries: readonly DeckEntry[]): Map<string, number> {
  const needed = new Map<string, number>();
  for (const entry of entries) {
    needed.set(entry.oracleId, (needed.get(entry.oracleId) ?? 0) + entry.quantity);
  }
  return needed;
}

/** The cards of one zone of the working list, with what is owned and what changed. */
export function workingZoneCards(
  lookup: CardLookup,
  entries: readonly DeckEntry[],
  zone: DeckZone,
  diff: DeckDiff | null,
): WorkingCardView[] {
  const needed = neededByCard(entries);
  return zoneCards(lookup, entries, zone).map((card) => {
    const owned = lookup.owned.get(card.oracleId);
    const wanted = needed.get(card.oracleId) ?? 0;
    const row = diff?.rows.find(
      (candidate) => candidate.zone === zone && candidate.oracleId === card.oracleId,
    );
    return {
      ...card,
      owned: owned?.total ?? 0,
      needed: wanted,
      missing: Math.max(0, wanted - (owned?.total ?? 0)),
      ownedLots: owned?.lots ?? [],
      change:
        row && row.kind !== 'same' && row.kind !== 'removed'
          ? { kind: row.kind, delta: row.delta }
          : null,
    };
  });
}

/** How `to` differs from `from`, with the cards named. Both lists' cards must be in `lookup`. */
export function summariseChanges(lookup: CardLookup, diff: DeckDiff): ChangeSummary {
  const changes = DECK_ZONES.flatMap((zone) =>
    changedRows(diff)
      .filter((row) => row.zone === zone)
      .map((row) => ({ row, card: cardOf(lookup, row.oracleId) }))
      .sort((a, b) => compareDeckCards(a.card, b.card))
      .map(({ row, card }): ChangeWord => ({
        zone,
        oracleId: row.oracleId,
        name: card.name,
        // changedRows leaves out the rows that are the same.
        kind: row.kind as ChangeWord['kind'],
        from: row.from,
        to: row.to,
        delta: row.delta,
      })),
  );
  return { identical: diff.identical, main: diff.summary.main, side: diff.summary.side, changes };
}

/** A list compared with an earlier one, with the cards named. */
export function changesBetween(
  lookup: CardLookup,
  from: readonly DeckEntry[],
  to: readonly DeckEntry[],
): ChangeSummary {
  return summariseChanges(lookup, diffDeckLists(from, to));
}

/** What the format says about a list as a whole. */
export function checkLegality(
  lookup: CardLookup,
  format: string,
  entries: readonly DeckEntry[],
): DeckLegality {
  const byCard = new Map<string, { main: number; side: number }>();
  for (const entry of entries) {
    const counts = byCard.get(entry.oracleId) ?? { main: 0, side: 0 };
    counts[entry.zone] += entry.quantity;
    byCard.set(entry.oracleId, counts);
  }
  const cards = [...byCard].map(([oracleId, counts]) => ({
    card: cardOf(lookup, oracleId),
    counts,
  }));
  // One card answers for the format: the catalog either has it or does not.
  const formatKnown = cards.length === 0 || cards.some(({ card }) => card.legality !== null);
  if (!formatKnown) return { format, checked: 'none', legal: null, problems: [] };
  if (cards.length === 0 && !hasDeckRules(format)) {
    return { format, checked: 'cards', legal: true, problems: [] };
  }
  const check = checkDeck(
    format,
    cards.map(({ card, counts }) => ({
      oracleId: card.oracleId,
      name: card.name,
      typeLine: card.typeLine,
      oracleText: card.oracleText,
      status: card.legality ?? 'not_legal',
      main: counts.main,
      side: counts.side,
    })),
  );
  return {
    format,
    checked: check.checked,
    legal: check.legal,
    problems: [...check.problems],
  };
}

/** How much of what the working list asks for the account owns. */
export function ownershipOf(lookup: CardLookup, entries: readonly DeckEntry[]): DeckOwnership {
  const result: DeckOwnership = { needed: 0, owned: 0, missing: [] };
  for (const [oracleId, wanted] of neededByCard(entries)) {
    const have = lookup.owned.get(oracleId)?.total ?? 0;
    result.needed += wanted;
    result.owned += Math.min(have, wanted);
    if (have < wanted) {
      result.missing.push({
        oracleId,
        name: cardOf(lookup, oracleId).name,
        quantity: wanted - have,
      });
    }
  }
  result.missing.sort((a, b) => a.name.localeCompare(b.name, 'en', { sensitivity: 'base' }));
  return result;
}

/**
 * Scryfall's estimate for a whole list, as a decimal string: each card at
 * the price of its chosen printing, or of the newest. Cards with no price
 * count for nothing; null when no card has one.
 */
export function valueOf(lookup: CardLookup, entries: readonly DeckEntry[]): string | null {
  let cents = 0;
  let priced = false;
  for (const entry of entries) {
    const printing =
      (entry.printingId === null ? undefined : lookup.printings.get(entry.printingId)) ??
      lookup.defaults.get(entry.oracleId);
    if (printing?.unitPrice == null) continue;
    priced = true;
    cents += Math.round(Number(printing.unitPrice) * 100) * entry.quantity;
  }
  return priced ? (cents / 100).toFixed(2) : null;
}
