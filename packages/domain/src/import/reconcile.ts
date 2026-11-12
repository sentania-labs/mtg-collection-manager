/**
 * Reconciling an import with a collection: for every line of the file, what
 * committing it would do.
 *
 * Pure: the caller passes the lines as they were resolved and the lots the
 * account already holds in the place the import is going. The same function
 * produces the preview and, run again inside the commit, the numbers that are
 * applied, so the two cannot disagree.
 */
import type { Condition, LotAttributes } from '../inventory.js';
import { lotKey, MAX_LOT_QUANTITY } from '../inventory.js';
import type { Finish } from '../catalog.js';
import type { ImportIssue } from './resolve.js';

/** `add` adds the file's quantities to what is owned; `set` makes what is owned match the file. */
export const IMPORT_MODES = ['add', 'set'] as const;
export type ImportMode = (typeof IMPORT_MODES)[number];

/**
 * How every line of a preview is classified.
 *
 * - `new`: the cards go into a lot that does not exist yet.
 * - `merge`: the account already holds this card, in this printing, finish,
 *   condition and language, in this place; the quantity changes (or, in `set`
 *   mode with the same quantity, stays as it is).
 * - `needs_printing`: the card is known but the file does not identify one
 *   printing. Skipped unless a printing is chosen.
 * - `problem`: the line cannot be imported as it stands. Skipped unless fixed.
 */
export const IMPORT_ROW_STATUSES = ['new', 'merge', 'needs_printing', 'problem'] as const;
export type ImportRowStatus = (typeof IMPORT_ROW_STATUSES)[number];

/**
 * One string per place cards can go: a location's id, or a name the import
 * will create, or the empty string for nowhere in particular. The caller
 * chooses the strings; reconciliation only compares them.
 */
export type Place = string;

/** One string per kind of card per place. Equal exactly when the card and the place are. */
export function placedLotKey(place: Place, lot: LotAttributes): string {
  return `${place}\u0000${lotKey(lot)}`;
}

/** A line as reconciliation sees it. */
export interface ReconcileInput {
  readonly lineNo: number;
  /**
   * Where this line's cards go. The same card going to two places is two
   * lots, so two lines of it in different places are never combined. Absent:
   * nowhere in particular.
   */
  readonly place?: Place;
  /** What the line resolved to; null when it did not resolve. */
  readonly lot: (LotAttributes & { readonly quantity: number }) | null;
  /** Why it did not resolve. Ignored when `lot` is set. */
  readonly blocked: 'needs_printing' | 'problem' | null;
}

/** A lot the account holds in the place the import is going. Only lots with cards in them. */
export interface ExistingLot {
  readonly lotId: string;
  readonly quantity: number;
  /** How many of its cards are individually identified copies. */
  readonly copies: number;
}

export interface ReconciledLine {
  readonly lineNo: number;
  readonly status: ImportRowStatus;
  /** Set only for a problem found here, not in resolving the line. */
  readonly issue: ImportIssue | null;
  readonly message: string | null;
  /** The earlier line that names the same cards. This line's quantity is counted there. */
  readonly combinedInto: number | null;
  /** The lot the cards join, when the account already has one. */
  readonly lotId: string | null;
  /** What that lot holds now: 0 when there is none. Null for a line that is skipped. */
  readonly lotQuantityBefore: number | null;
  /** This line's quantity plus that of the lines combined into it. Null on a combined or skipped line. */
  readonly effectiveQuantity: number | null;
  /** The change to the lot's quantity. 0 on a combined or skipped line. */
  readonly delta: number;
}

/** A preview in numbers. Every line is counted in exactly one of the first six. */
export interface ImportSummary {
  readonly lines: number;
  readonly new: number;
  /** Lines that change the quantity of a lot the account already has. */
  readonly merge: number;
  /** `set` mode only: lines whose lot already holds exactly what the file says. */
  readonly unchanged: number;
  /** Lines that repeat an earlier line and are counted on it. */
  readonly combined: number;
  readonly needsPrinting: number;
  readonly problem: number;
  /** Cards the import adds, and cards it removes (`set` mode only). */
  readonly cardsAdded: number;
  readonly cardsRemoved: number;
  /** cardsAdded - cardsRemoved: the change to the size of the collection. */
  readonly delta: number;
  /** Lots whose quantity changes. Zero means committing would do nothing. */
  readonly lotsChanged: number;
}

interface Group {
  readonly first: ReconcileInput;
  readonly place: Place;
  readonly lot: LotAttributes & { readonly quantity: number };
  total: number;
}

export function reconcileImport(
  lines: readonly ReconcileInput[],
  mode: ImportMode,
  /** The lots the account holds in the places the lines go, by `placedLotKey`. */
  existing: ReadonlyMap<string, ExistingLot>,
): { lines: ReconciledLine[]; summary: ImportSummary } {
  // Lines that name the same cards are one change to one lot.
  const groups = new Map<string, Group>();
  for (const line of lines) {
    if (!line.lot) continue;
    const place = line.place ?? '';
    const key = placedLotKey(place, line.lot);
    const group = groups.get(key);
    if (group) group.total += line.lot.quantity;
    else groups.set(key, { first: line, place, lot: line.lot, total: line.lot.quantity });
  }

  const counts = {
    new: 0,
    merge: 0,
    unchanged: 0,
    combined: 0,
    needsPrinting: 0,
    problem: 0,
    cardsAdded: 0,
    cardsRemoved: 0,
    lotsChanged: 0,
  };

  const reconciled = lines.map((line): ReconciledLine => {
    const skipped = {
      lineNo: line.lineNo,
      issue: null,
      message: null,
      combinedInto: null,
      lotId: null,
      lotQuantityBefore: null,
      effectiveQuantity: null,
      delta: 0,
    };
    if (!line.lot) {
      if (line.blocked === 'needs_printing') {
        counts.needsPrinting += 1;
        return { ...skipped, status: 'needs_printing' };
      }
      counts.problem += 1;
      return { ...skipped, status: 'problem' };
    }

    const key = placedLotKey(line.place ?? '', line.lot);
    const group = groups.get(key);
    if (!group) throw new Error(`line ${line.lineNo} has no group`);
    const lot = existing.get(key);
    const before = lot?.quantity ?? 0;
    const after = mode === 'add' ? before + group.total : group.total;

    // Making the lot smaller than the number of its cards that are
    // individually identified would orphan a copy. The line is skipped.
    if (lot && after < lot.copies) {
      counts.problem += 1;
      return {
        ...skipped,
        status: 'problem',
        issue: 'identified_copies',
        message: `${lot.copies} of these are individually identified copies; the quantity cannot go below ${lot.copies}`,
        lotId: lot.lotId,
        lotQuantityBefore: before,
      };
    }

    // No lot holds more than the limit, however the cards arrive.
    if (after > MAX_LOT_QUANTITY) {
      counts.problem += 1;
      return {
        ...skipped,
        status: 'problem',
        issue: 'lot_full',
        message: `A lot holds at most ${MAX_LOT_QUANTITY} cards; this would make ${after}`,
        lotId: lot?.lotId ?? null,
        lotQuantityBefore: before,
      };
    }

    const status: ImportRowStatus = before > 0 ? 'merge' : 'new';
    const placed = { lineNo: line.lineNo, status, issue: null, message: null };
    if (group.first !== line) {
      counts.combined += 1;
      return {
        ...placed,
        combinedInto: group.first.lineNo,
        lotId: lot?.lotId ?? null,
        lotQuantityBefore: before,
        effectiveQuantity: null,
        delta: 0,
      };
    }

    const delta = after - before;
    if (delta > 0) counts.cardsAdded += delta;
    else counts.cardsRemoved -= delta;
    if (delta !== 0) counts.lotsChanged += 1;
    if (status === 'new') counts.new += 1;
    else if (delta === 0) counts.unchanged += 1;
    else counts.merge += 1;
    return {
      ...placed,
      combinedInto: null,
      lotId: lot?.lotId ?? null,
      lotQuantityBefore: before,
      effectiveQuantity: group.total,
      delta,
    };
  });

  return {
    lines: reconciled,
    summary: {
      lines: lines.length,
      ...counts,
      delta: counts.cardsAdded - counts.cardsRemoved,
    },
  };
}

/** The values a lot is made of, for callers that hold them as plain strings. */
export function lotAttributes(
  printingId: string,
  finish: Finish,
  condition: Condition,
  language: string,
): LotAttributes {
  return { printingId, finish, condition, language };
}
