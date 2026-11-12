/**
 * Deck lists as plain text: the form every deck tool reads and writes.
 *
 *   4 Force of Will (ALL) 28
 *   4 Brainstorm
 *
 *   Sideboard
 *   2 Null Rod
 *
 * A parser only reads. Which card a line names, and whether the printing it
 * gives exists, is decided against the catalog by the caller.
 */
import { readTextLine } from '../import/parse.js';
import { sameCollectorNumber } from '../import/resolve.js';
import { MAX_DECK_ENTRY_QUANTITY, type DeckZone } from './list.js';

/** One card line of a deck list. */
export interface DeckListLine {
  /** The line of the text it was read from, counted from 1. */
  readonly lineNo: number;
  /** The line itself, for showing back. */
  readonly text: string;
  readonly zone: DeckZone;
  readonly quantity: number;
  readonly name: string;
  /** The set code and collector number the line gives, as written. Empty when it gives none. */
  readonly setCode: string;
  readonly collectorNumber: string;
  /**
   * The whole of the line after its quantity, when part of it was read as a
   * printing. A few card names end in brackets ("Hazmat Suit (Used)"); when
   * `name` is no card, this may be one.
   */
  readonly wholeName: string | null;
}

export interface DeckListProblem {
  readonly lineNo: number;
  readonly text: string;
  /** What is wrong, in words, for people. No full stop. */
  readonly message: string;
}

export interface ParsedDeckList {
  readonly lines: readonly DeckListLine[];
  /** Lines that should have been cards and could not be read. */
  readonly problems: readonly DeckListProblem[];
  /** Card lines left out on purpose: a maybeboard, tokens, stickers. */
  readonly ignored: number;
}

type Section = DeckZone | 'ignore';

const SECTIONS: Readonly<Record<string, Section>> = {
  deck: 'main',
  main: 'main',
  maindeck: 'main',
  'main deck': 'main',
  mainboard: 'main',
  'main board': 'main',
  commander: 'main',
  sideboard: 'side',
  side: 'side',
  sb: 'side',
  companion: 'side',
  maybeboard: 'ignore',
  maybe: 'ignore',
  considering: 'ignore',
  stickers: 'ignore',
  attractions: 'ignore',
  tokens: 'ignore',
  // Arena opens an export with "About" and then "Name <the deck's name>".
  about: 'ignore',
};

/**
 * The section a line starts, if it is a heading: "Sideboard", "SIDEBOARD:",
 * "// Sideboard", "Sideboard (15)".
 */
function sectionOf(line: string): Section | undefined {
  const key = line
    .replace(/^(\/\/|#)\s*/, '')
    .replace(/\s*\(\d+\)$/, '')
    .replace(/\s*:$/, '')
    .toLowerCase();
  return Object.hasOwn(SECTIONS, key) ? SECTIONS[key] : undefined;
}

/** A line longer than this is not a card line. */
const LINE_MAX = 400;

/**
 * Reads a deck list. The main deck comes first. The sideboard starts at a
 * "Sideboard" heading, or at the first blank line after main-deck cards when
 * there is no heading; a line that begins "SB:" is a sideboard line wherever
 * it is. A line with no quantity is one copy.
 */
export function parseDeckList(input: string): ParsedDeckList {
  const lines: DeckListLine[] = [];
  const problems: DeckListProblem[] = [];
  let ignored = 0;
  let section: Section = 'main';
  let mainSeen = false;
  let sideAfterBlank = false;

  input
    .replace(/^\uFEFF/, '')
    .split(/\r\n|\n|\r/)
    .forEach((raw, position) => {
      const lineNo = position + 1;
      const whole = raw.trim();
      if (whole === '') {
        if (section === 'main' && mainSeen) sideAfterBlank = true;
        return;
      }
      const tooLong = whole.length > LINE_MAX;
      const text = tooLong ? whole.slice(0, LINE_MAX) : whole.replace(/\s+/g, ' ');
      if (!tooLong) {
        const heading = sectionOf(text);
        if (heading !== undefined) {
          section = heading;
          sideAfterBlank = false;
          return;
        }
        if (/^(\/\/|#)/.test(text)) return;
      }
      if (sideAfterBlank) {
        section = 'side';
        sideAfterBlank = false;
      }
      if (section === 'ignore') {
        ignored += 1;
        return;
      }

      const zone: DeckZone = /^sb:/i.test(text) ? 'side' : section;
      // A line with no quantity is read as one copy.
      const withQuantity = /^(?:sb:\s*)?\d/i.test(text)
        ? text
        : `1 ${text.replace(/^sb:\s*/i, '')}`;
      const parsed = tooLong ? undefined : readTextLine(withQuantity, lineNo);
      if (!parsed || parsed.unreadable) {
        problems.push({ lineNo, text, message: 'Could not read this line' });
        return;
      }
      const quantity = /^\d{1,6}$/.test(parsed.quantity) ? Number(parsed.quantity) : Number.NaN;
      if (!(quantity >= 1) || quantity > MAX_DECK_ENTRY_QUANTITY) {
        problems.push({
          lineNo,
          text,
          message: `Quantity “${parsed.quantity}” is not a whole number from 1 to ${MAX_DECK_ENTRY_QUANTITY}`,
        });
        return;
      }
      if (zone === 'main') mainSeen = true;
      lines.push({
        lineNo,
        text,
        zone,
        quantity,
        name: parsed.name,
        setCode: parsed.setCode,
        collectorNumber: parsed.collectorNumber,
        wholeName:
          parsed.setCode === ''
            ? null
            : `${parsed.name} (${parsed.setCode})${parsed.collectorNumber === '' ? '' : ` ${parsed.collectorNumber}`}`,
      });
    });

  return { lines, problems, ignored };
}

/** A printing a line might mean, in as much detail as choosing one needs. */
export interface DeckPrintingCandidate {
  readonly printingId: string;
  readonly setCode: string;
  readonly collectorNumber: string;
}

/**
 * The printing a line asks for, among the printings of its card, or null for
 * "any printing". A printing is never guessed: a set and collector number
 * must name exactly one printing, and a set alone only does when the card
 * has one printing in it. A deck does not need a printing, so a line that
 * names none, or names one that does not exist, is still a card.
 */
export function pickDeckPrinting(
  line: { readonly setCode: string; readonly collectorNumber: string },
  printings: readonly DeckPrintingCandidate[],
): string | null {
  const setCode = line.setCode.trim().toLowerCase();
  if (setCode === '') return null;
  const inSet = printings.filter((printing) => printing.setCode.toLowerCase() === setCode);
  const number = line.collectorNumber.trim();
  const matches =
    number === ''
      ? inSet
      : inSet.filter((printing) => sameCollectorNumber(printing.collectorNumber, number));
  return matches.length === 1 ? (matches[0]?.printingId ?? null) : null;
}

/** One row of a list to be written out. */
export interface DeckListCard {
  readonly zone: DeckZone;
  readonly quantity: number;
  readonly name: string;
  /** The chosen printing's set code and collector number, when one was chosen. */
  readonly setCode?: string | null | undefined;
  readonly collectorNumber?: string | null | undefined;
}

/**
 * Writes a list as text: the main deck by name, a blank line, "Sideboard",
 * and the sideboard by name. `parseDeckList` reads back exactly what this
 * writes.
 */
export function formatDeckList(cards: readonly DeckListCard[]): string {
  const zone = (which: DeckZone) =>
    cards
      .filter((card) => card.zone === which && card.quantity > 0)
      .sort(
        (a, b) =>
          a.name.localeCompare(b.name, 'en', { sensitivity: 'base' }) ||
          (a.setCode ?? '').localeCompare(b.setCode ?? '') ||
          (a.collectorNumber ?? '').localeCompare(b.collectorNumber ?? ''),
      )
      .map((card) => {
        const printing =
          card.setCode == null || card.setCode === ''
            ? ''
            : ` (${card.setCode.toUpperCase()})${
                card.collectorNumber == null || card.collectorNumber === ''
                  ? ''
                  : ` ${card.collectorNumber}`
              }`;
        return `${card.quantity} ${card.name}${printing}`;
      });
  const main = zone('main');
  const side = zone('side');
  return [...main, ...(side.length > 0 ? ['', 'Sideboard', ...side] : [])].join('\n');
}
