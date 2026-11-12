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

/** Sections that hold a card or two and end at the next blank line. */
const SHORT_SECTIONS: ReadonlySet<string> = new Set(['commander', 'companion']);

/**
 * The section a line starts, if it is a heading: "Sideboard", "SIDEBOARD:",
 * "// Sideboard", "Sideboard (15)".
 */
function sectionOf(line: string): { section: Section; short: boolean } | undefined {
  const key = line
    .replace(/^(\/\/|#)\s*/, '')
    .replace(/\s*\(\d+\)$/, '')
    .replace(/\s*:$/, '')
    .toLowerCase();
  const section = Object.hasOwn(SECTIONS, key) ? SECTIONS[key] : undefined;
  return section === undefined ? undefined : { section, short: SHORT_SECTIONS.has(key) };
}

/** A line longer than this is not a card line. */
const LINE_MAX = 400;

type Line =
  | { kind: 'blank' }
  | { kind: 'heading'; section: Section; short: boolean }
  | { kind: 'comment' }
  | { kind: 'card'; lineNo: number; text: string; tooLong: boolean };

function classify(raw: string, lineNo: number): Line {
  const whole = raw.trim();
  if (whole === '') return { kind: 'blank' };
  const tooLong = whole.length > LINE_MAX;
  // A line too long to be a card is not matched against anything. On what
  // is left, every run of white space becomes one space.
  const text = tooLong ? whole.slice(0, LINE_MAX) : whole.replace(/\s+/g, ' ');
  if (!tooLong) {
    const heading = sectionOf(text);
    if (heading !== undefined) return { kind: 'heading', ...heading };
    if (/^(\/\/|#)/.test(text)) return { kind: 'comment' };
  }
  return { kind: 'card', lineNo, text, tooLong };
}

/**
 * Whether a blank line is where the sideboard starts. Only in a list that
 * says nothing else about its sections (no heading, no "SB:" line) and has
 * exactly one blank-line break between its cards: main deck, a blank line,
 * sideboard, which is how MTGO writes a list. A list with headings says
 * where its sideboard is, and its blank lines only separate groups. A list
 * with no heading and several breaks is groups of the main deck: guessing
 * which of them is the sideboard would put cards in the wrong place without
 * a word.
 */
function blankStartsSideboard(lines: readonly Line[]): boolean {
  let breaks = 0;
  let cardSeen = false;
  let blankSinceCard = false;
  for (const line of lines) {
    if (line.kind === 'heading') return false;
    if (line.kind === 'blank') {
      blankSinceCard = cardSeen;
    } else if (line.kind === 'card') {
      if (/^sb:/i.test(line.text)) return false;
      if (blankSinceCard) breaks += 1;
      blankSinceCard = false;
      cardSeen = true;
    }
  }
  return breaks === 1;
}

/**
 * Reads a deck list. The main deck comes first. The sideboard starts at a
 * "Sideboard" heading; in a list with no headings, at the blank line between
 * its two groups of cards (see `blankStartsSideboard`). A line that begins
 * "SB:" is a sideboard line wherever it is. A commander goes in the main
 * deck and a companion in the sideboard, each until the next blank line. A
 * line with no quantity is one copy.
 */
export function parseDeckList(input: string): ParsedDeckList {
  const lines: DeckListLine[] = [];
  const problems: DeckListProblem[] = [];
  let ignored = 0;
  let section: Section = 'main';
  // Set while in a section that ends at the next blank line after its cards.
  let endsAtBlank = false;
  let cardsInSection = 0;

  const classified = input
    .replace(/^\uFEFF/, '')
    .split(/\r\n|\n|\r/)
    .map((raw, position) => classify(raw, position + 1));
  const sideAtBlank = blankStartsSideboard(classified);

  for (const line of classified) {
    if (line.kind === 'comment') continue;
    if (line.kind === 'blank') {
      if (cardsInSection === 0) continue;
      if (endsAtBlank) {
        section = 'main';
        endsAtBlank = false;
        cardsInSection = 0;
      } else if (sideAtBlank && section === 'main') {
        section = 'side';
        cardsInSection = 0;
      }
      continue;
    }
    if (line.kind === 'heading') {
      section = line.section;
      endsAtBlank = line.short;
      cardsInSection = 0;
      continue;
    }

    const { lineNo, text, tooLong } = line;
    cardsInSection += 1;
    if (section === 'ignore') {
      ignored += 1;
      continue;
    }
    const zone: DeckZone = /^sb:/i.test(text) ? 'side' : section;
    // A line with no quantity is read as one copy.
    const withQuantity = /^(?:sb:\s*)?\d/i.test(text) ? text : `1 ${text.replace(/^sb:\s*/i, '')}`;
    const parsed = tooLong ? undefined : readTextLine(withQuantity, lineNo);
    if (!parsed || parsed.unreadable) {
      problems.push({ lineNo, text, message: 'Could not read this line' });
      continue;
    }
    const quantity = /^\d{1,6}$/.test(parsed.quantity) ? Number(parsed.quantity) : Number.NaN;
    if (!(quantity >= 1) || quantity > MAX_DECK_ENTRY_QUANTITY) {
      problems.push({
        lineNo,
        text,
        message: `Quantity “${parsed.quantity}” is not a whole number from 1 to ${MAX_DECK_ENTRY_QUANTITY}`,
      });
      continue;
    }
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
  }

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
