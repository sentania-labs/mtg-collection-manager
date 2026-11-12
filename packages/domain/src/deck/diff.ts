/**
 * Comparing two deck lists: any two revisions, or a revision and the list
 * being worked on. A list is a set of rows, so the comparison is a set
 * difference; nothing is replayed.
 *
 * Pure: the caller loads the two lists and passes them in.
 */
import { DECK_ZONES, type DeckEntry, type DeckZone } from './list.js';

/**
 * What happened to one card in one zone, going from the first list to the
 * second:
 *
 * - `added`: in the second list only
 * - `removed`: in the first list only
 * - `changed`: in both, in different quantities
 * - `printing`: in both, in the same quantity, with another printing chosen
 * - `same`: nothing changed
 */
export type DeckChangeKind = 'same' | 'added' | 'removed' | 'changed' | 'printing';

/** How many copies of a card are of one printing. A null printing is "any printing". */
export interface PrintingQuantity {
  readonly printingId: string | null;
  readonly quantity: number;
}

export interface DeckDiffRow {
  readonly zone: DeckZone;
  readonly oracleId: string;
  /** Copies in the first list. */
  readonly from: number;
  /** Copies in the second list. */
  readonly to: number;
  /** `to - from`. */
  readonly delta: number;
  readonly kind: DeckChangeKind;
  /** The printings chosen for the card in each list. Usually one; none where the card is absent. */
  readonly fromPrintings: readonly PrintingQuantity[];
  readonly toPrintings: readonly PrintingQuantity[];
  /**
   * True when the card is in both lists and its printing choice differs.
   * Always true for `printing`; may be true for `changed`, when the quantity
   * changed as well.
   */
  readonly printingChanged: boolean;
}

export interface DeckZoneSummary {
  /** Cards in the zone in each list, counting every copy. */
  readonly from: number;
  readonly to: number;
  /** Copies added and copies removed. A card moved between zones is removed from one and added to the other. */
  readonly added: number;
  readonly removed: number;
  /** Cards whose printing choice changed. */
  readonly printingChanges: number;
}

export interface DeckDiff {
  /** One row per card per zone that is in either list, unchanged cards included. */
  readonly rows: readonly DeckDiffRow[];
  readonly summary: Readonly<Record<DeckZone, DeckZoneSummary>>;
  /** True when the two lists hold the same cards, in the same quantities and printings. */
  readonly identical: boolean;
}

type Printings = Map<string | null, number>;

function byCard(entries: readonly DeckEntry[], zone: DeckZone): Map<string, Printings> {
  const cards = new Map<string, Printings>();
  for (const entry of entries) {
    if (entry.zone !== zone || entry.quantity <= 0) continue;
    const printings = cards.get(entry.oracleId) ?? new Map<string | null, number>();
    printings.set(entry.printingId, (printings.get(entry.printingId) ?? 0) + entry.quantity);
    cards.set(entry.oracleId, printings);
  }
  return cards;
}

const total = (printings: Printings | undefined): number =>
  printings ? [...printings.values()].reduce((sum, quantity) => sum + quantity, 0) : 0;

function listed(printings: Printings | undefined): PrintingQuantity[] {
  return [...(printings ?? [])]
    .map(([printingId, quantity]) => ({ printingId, quantity }))
    .sort((a, b) => (a.printingId ?? '').localeCompare(b.printingId ?? ''));
}

/**
 * Whether two printing choices for the same card differ. With the same
 * number of copies on each side, any difference counts. With different
 * numbers, only a difference in which printings are chosen does: four copies
 * of one printing becoming three of the same printing is a change of
 * quantity and nothing else.
 */
function printingsDiffer(from: Printings, to: Printings, sameTotal: boolean): boolean {
  if (from.size !== to.size) return true;
  for (const [printingId, quantity] of from) {
    const other = to.get(printingId);
    if (other === undefined) return true;
    if (sameTotal && other !== quantity) return true;
  }
  return false;
}

/** Compares two lists, reading the first as the earlier one. */
export function diffDeckLists(from: readonly DeckEntry[], to: readonly DeckEntry[]): DeckDiff {
  const rows: DeckDiffRow[] = [];
  const summary = {} as Record<DeckZone, DeckZoneSummary>;

  for (const zone of DECK_ZONES) {
    const before = byCard(from, zone);
    const after = byCard(to, zone);
    const zoneSummary = { from: 0, to: 0, added: 0, removed: 0, printingChanges: 0 };

    for (const oracleId of [...new Set([...before.keys(), ...after.keys()])].sort()) {
      const was = before.get(oracleId);
      const is = after.get(oracleId);
      const fromQuantity = total(was);
      const toQuantity = total(is);
      const delta = toQuantity - fromQuantity;
      const printingChanged =
        was !== undefined && is !== undefined && printingsDiffer(was, is, delta === 0);
      const kind: DeckChangeKind =
        was === undefined
          ? 'added'
          : is === undefined
            ? 'removed'
            : delta !== 0
              ? 'changed'
              : printingChanged
                ? 'printing'
                : 'same';

      zoneSummary.from += fromQuantity;
      zoneSummary.to += toQuantity;
      if (delta > 0) zoneSummary.added += delta;
      if (delta < 0) zoneSummary.removed -= delta;
      if (printingChanged) zoneSummary.printingChanges += 1;

      rows.push({
        zone,
        oracleId,
        from: fromQuantity,
        to: toQuantity,
        delta,
        kind,
        fromPrintings: listed(was),
        toPrintings: listed(is),
        printingChanged,
      });
    }
    summary[zone] = zoneSummary;
  }

  return { rows, summary, identical: rows.every((row) => row.kind === 'same') };
}

/** The rows of a comparison that say something changed. */
export function changedRows(diff: DeckDiff): DeckDiffRow[] {
  return diff.rows.filter((row) => row.kind !== 'same');
}
