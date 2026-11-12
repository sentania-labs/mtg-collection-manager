/**
 * Reading a collection export into lines. Three formats: ManaBox's CSV,
 * Moxfield's collection CSV, and the plain card list ("4 Brainstorm (MMQ) 61")
 * that most tools write and accept.
 *
 * The formats were taken from real exports published by the tools' users,
 * not from memory: neither tool documents its columns or the words it writes
 * in them. docs/adr/0004-inventory-and-import.md says what was and was not
 * confirmed.
 *
 * A parser only reads. It does not decide which card a line means or whether
 * its quantity makes sense: every value is kept as the file wrote it, and
 * `resolveLine` does the deciding, against the catalog.
 */
import { parseCsv, type CsvRecord } from './csv.js';

export const IMPORT_FORMATS = ['manabox', 'moxfield', 'text'] as const;
export type ImportFormat = (typeof IMPORT_FORMATS)[number];

export const IMPORT_FORMAT_NAMES: Record<ImportFormat, string> = {
  manabox: 'ManaBox CSV',
  moxfield: 'Moxfield CSV',
  text: 'Card list',
};

/** The most lines one import may hold. */
export const MAX_IMPORT_LINES = 25_000;

/** One line of an export, as the file wrote it. Empty strings where the file gave nothing. */
export interface ParsedLine {
  /** The line of the file it was read from, counted from 1. */
  readonly lineNo: number;
  /** The line itself, for showing and for copying out again. */
  readonly text: string;
  readonly name: string;
  readonly setCode: string;
  readonly collectorNumber: string;
  /** Scryfall's id for the printing, when the file carries one. Lower case. */
  readonly scryfallId: string;
  readonly quantity: string;
  readonly finish: string;
  readonly condition: string;
  readonly language: string;
  /**
   * The place the file says the cards are kept: ManaBox's binder name. Empty
   * when the file has no such column or the line leaves it blank. Trimmed and
   * cut to the longest name a location may have.
   */
  readonly location: string;
  /** What the file calls that place ("binder", "deck", "list"), as it writes it. */
  readonly locationType: string;
  /** True for a line of a card list that is not "quantity, name". */
  readonly unreadable: boolean;
  /** True when the file marks the card as a proxy, which is not a card to count. */
  readonly proxy: boolean;
  /**
   * The file's other columns that say something, by their heading: altered,
   * misprint, purchase price. Kept for later; nothing reads them yet.
   */
  readonly extra: Readonly<Record<string, string>>;
}

export type ParseFailure =
  /** Nothing but white space. */
  | 'empty'
  /** No line that could be a card. */
  | 'no_cards'
  /** A CSV whose headings are not those of a format known here. */
  | 'unrecognised_columns'
  | 'too_many_lines';

export type ParseOutcome =
  | { readonly ok: true; readonly format: ImportFormat; readonly lines: readonly ParsedLine[] }
  | {
      readonly ok: false;
      readonly reason: ParseFailure;
      readonly message: string;
      /** The headings found, for `unrecognised_columns`. */
      readonly headers?: readonly string[];
    };

const TEXT_MAX = 1000;
const FIELD_MAX = 200;
/** A line of a card list longer than this is not a card line, and is not looked at any closer. */
const LINE_MAX = 400;
/** The most of a file's other columns kept with one line. */
const EXTRA_MAX = 40;
/** The longest name a location may have. */
export const LOCATION_NAME_MAX = 80;

const clip = (value: string, max = FIELD_MAX) => (value.length > max ? value.slice(0, max) : value);

/** A heading in the form headings are compared in: "Set code" and "set_code" are the same. */
function heading(value: string): string {
  return value
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, ' ')
    .trim();
}

interface CsvFormat {
  readonly format: ImportFormat;
  /** Headings that must be there for a file to be this format at all. */
  readonly required: readonly string[];
  /** With `required`, headings that tell this format from the others. */
  readonly telltale: readonly string[];
  readonly columns: {
    readonly name: string;
    readonly quantity: string;
    readonly setCode: string;
    readonly collectorNumber: string;
    readonly scryfallId?: string;
    readonly finish: string;
    readonly condition: string;
    readonly language: string;
    readonly proxy?: string;
    /** The column that names where the card is kept, when the format has one. */
    readonly location?: string;
    readonly locationType?: string;
  };
}

/**
 * ManaBox, Collection > Export. The columns have grown over time, so they are
 * found by heading and never by position. The fullest export seen:
 * `Binder Name,Binder Type,Name,Set code,Set name,Collector number,Foil,
 * Rarity,Quantity,ManaBox ID,Scryfall ID,Purchase price,Misprint,Altered,
 * Signed,Condition,Language,Proxy,Purchase price currency,Added`. Older and
 * single-binder exports lack the binder columns, Signed, Proxy or Added.
 * Fields are quoted only where they hold a comma.
 */
const MANABOX: CsvFormat = {
  format: 'manabox',
  required: ['name', 'quantity'],
  telltale: ['set code', 'scryfall id', 'manabox id'],
  columns: {
    name: 'name',
    quantity: 'quantity',
    setCode: 'set code',
    collectorNumber: 'collector number',
    scryfallId: 'scryfall id',
    finish: 'foil',
    condition: 'condition',
    language: 'language',
    proxy: 'proxy',
    location: 'binder name',
    locationType: 'binder type',
  },
};

/**
 * Moxfield, Collection > Export CSV: `Count,Tradelist Count,Name,Edition,
 * Condition,Language,Foil,Tags,Last Modified,Collector Number,Alter,Proxy,
 * Purchase Price`, every field quoted. It names no place the cards are kept
 * (its Tags are labels, not locations), so a Moxfield import has none.
 */
const MOXFIELD: CsvFormat = {
  format: 'moxfield',
  required: ['name', 'count'],
  telltale: ['edition'],
  columns: {
    name: 'name',
    quantity: 'count',
    setCode: 'edition',
    collectorNumber: 'collector number',
    finish: 'foil',
    condition: 'condition',
    language: 'language',
    proxy: 'proxy',
  },
};

const CSV_FORMATS: readonly CsvFormat[] = [MANABOX, MOXFIELD];

function matchesFormat(headings: readonly string[], format: CsvFormat): boolean {
  return (
    format.required.every((name) => headings.includes(name)) &&
    format.telltale.some((name) => headings.includes(name))
  );
}

/** A location's name as a file gives it: without the white space around it, and no longer than a name may be. */
export function locationName(value: string): string {
  return clip(value.trim(), LOCATION_NAME_MAX).trim();
}

/** A location's name in the form names are matched in: case and the white space around it do not count. */
export function foldLocationName(value: string): string {
  return value.trim().toLowerCase();
}

function isTrue(value: string): boolean {
  return /^(true|yes|1)$/i.test(value.trim());
}

function readCsv(records: readonly CsvRecord[], format: CsvFormat): ParseOutcome {
  const [header, ...rows] = records;
  const headings = (header?.fields ?? []).map(heading);
  const missing = format.required.filter((name) => !headings.includes(name));
  if (header === undefined || missing.length > 0) {
    return {
      ok: false,
      reason: 'unrecognised_columns',
      message: `This does not look like a ${IMPORT_FORMAT_NAMES[format.format]} export: its first line has no ${missing
        .map((name) => `“${name}”`)
        .join(' or ')} column.`,
      headers: header?.fields ?? [],
    };
  }

  const index = (name: string | undefined) => (name === undefined ? -1 : headings.indexOf(name));
  const at = {
    name: index(format.columns.name),
    quantity: index(format.columns.quantity),
    setCode: index(format.columns.setCode),
    collectorNumber: index(format.columns.collectorNumber),
    scryfallId: index(format.columns.scryfallId),
    finish: index(format.columns.finish),
    condition: index(format.columns.condition),
    language: index(format.columns.language),
    proxy: index(format.columns.proxy),
    location: index(format.columns.location),
    locationType: index(format.columns.locationType),
  };
  const used = new Set(Object.values(at).filter((position) => position >= 0));

  const lines = rows.map((record): ParsedLine => {
    const field = (position: number) =>
      position < 0 || record.malformed ? '' : (record.fields[position] ?? '');
    const extra: Record<string, string> = {};
    let kept = 0;
    header.fields.forEach((title, position) => {
      const value = record.fields[position] ?? '';
      if (record.malformed || used.has(position) || title === '' || value === '') return;
      if (kept < EXTRA_MAX) extra[clip(title)] = clip(value);
      kept += 1;
    });
    if (record.malformed) {
      // A quote that is never closed. The line is kept, to be shown as it is.
      return {
        lineNo: record.line,
        text: clip(record.text, TEXT_MAX),
        name: clip(record.text.trim()),
        setCode: '',
        collectorNumber: '',
        scryfallId: '',
        quantity: '',
        finish: '',
        condition: '',
        language: '',
        location: '',
        locationType: '',
        unreadable: true,
        proxy: false,
        extra,
      };
    }
    return {
      lineNo: record.line,
      text: clip(record.text, TEXT_MAX),
      name: clip(field(at.name)),
      setCode: clip(field(at.setCode)),
      collectorNumber: clip(field(at.collectorNumber)),
      scryfallId: clip(field(at.scryfallId).toLowerCase()),
      quantity: clip(field(at.quantity)),
      finish: clip(field(at.finish)),
      condition: clip(field(at.condition)),
      language: clip(field(at.language)),
      location: locationName(field(at.location)),
      locationType: clip(field(at.locationType)),
      unreadable: false,
      proxy: isTrue(field(at.proxy)),
      extra,
    };
  });
  return { ok: true, format: format.format, lines };
}

/**
 * Words on a line of their own that head a section of a list and are not
 * cards: Moxfield writes `SIDEBOARD:`, Arena `Deck` and `Sideboard`.
 */
const SECTION =
  /^(deck|main|maindeck|main deck|sideboard|commander|companion|maybeboard|stickers|about)\s*:?$/i;

/** Arena's export opens with `About` and then `Name <the deck's name>`. */
const ABOUT = /^about\s*:?$/i;
const DECK_NAME = /^name\s/i;

/** "4 Brainstorm", "4x Brainstorm", "SB: 2 Null Rod". */
const TEXT_LINE = /^(?:SB:\s*)?(\d+)\s*x?\s+(\S.*)$/i;

/** A finish marker at the end of a line, as Moxfield writes it: `*F*` foil, `*E*` etched. */
const FINISH_MARK = /\s+\*(F|E)\*$/i;

/** Moxfield's tags come after everything else on the line: `#Lands`, `#!Ramp`. */
const TAGS_START = ' #';

/** "(MMQ) 61" or "(MMQ)" at the end of a line: a set code and maybe a collector number. */
const PRINTING = /^(.*\S)\s+\(([A-Za-z0-9]{2,8})\)(?:\s+(\S+))?$/;

/**
 * Reads one line of a card list. `undefined` for a line that is not a card
 * and is not meant to be: blank, a section heading, a comment. A line that
 * should have been a card and is not comes back `unreadable`. Deck lists are
 * read with this too (deck/text.ts), which tracks the sections itself.
 */
export function readTextLine(text: string, lineNo: number): ParsedLine | undefined {
  const whole = text.trim();
  if (whole === '') return undefined;
  // A line too long to be a card line is not matched against anything: the
  // file can be megabytes, all of it one line, and none of the patterns below
  // is meant for that. On what is left, every run of white space becomes one
  // space, so that no pattern has a run to try every split of.
  const tooLong = whole.length > LINE_MAX;
  const trimmed = tooLong ? whole.slice(0, LINE_MAX) : whole.replace(/\s+/g, ' ');
  if (!tooLong && (SECTION.test(trimmed) || /^(\/\/|#)/.test(trimmed))) return undefined;
  const blank = {
    lineNo,
    text: clip(trimmed, TEXT_MAX),
    setCode: '',
    collectorNumber: '',
    scryfallId: '',
    finish: '',
    condition: '',
    language: '',
    location: '',
    locationType: '',
    proxy: false,
    extra: {},
  };
  const match = tooLong ? null : TEXT_LINE.exec(trimmed);
  if (!match) return { ...blank, name: clip(trimmed), quantity: '', unreadable: true };

  let rest = match[2] ?? '';
  const tags = rest.indexOf(TAGS_START);
  if (tags >= 0) rest = rest.slice(0, tags);
  let finish = '';
  const mark = FINISH_MARK.exec(rest);
  if (mark) {
    finish = mark[1]?.toUpperCase() === 'E' ? 'etched' : 'foil';
    rest = rest.slice(0, mark.index);
  }
  const printing = PRINTING.exec(rest);
  return {
    ...blank,
    name: clip(printing ? (printing[1] ?? '') : rest.trim()),
    setCode: printing?.[2] ?? '',
    collectorNumber: clip(printing?.[3] ?? ''),
    quantity: match[1] ?? '',
    finish,
    unreadable: false,
  };
}

function readText(text: string): ParseOutcome {
  const lines: ParsedLine[] = [];
  let afterAbout = false;
  text.split(/\r\n|\n|\r/).forEach((line, position) => {
    const deckName = afterAbout && DECK_NAME.test(line.trim());
    if (line.trim() !== '') afterAbout = ABOUT.test(line.trim());
    if (deckName) return;
    const parsed = readTextLine(line, position + 1);
    if (parsed) lines.push(parsed);
  });
  if (!lines.some((line) => !line.unreadable)) {
    return {
      ok: false,
      reason: 'no_cards',
      message:
        'No card lines were found in that text. Each line needs a quantity and a card name, for example “4 Brainstorm”.',
    };
  }
  return { ok: true, format: 'text', lines };
}

/**
 * Reads an export. With `auto`, the first line decides: the headings of a
 * ManaBox or Moxfield CSV, or else a card list. A CSV with headings of neither
 * is reported as such rather than read as a card list, where every line of it
 * would come out unreadable.
 */
export function parseImport(input: string, format: ImportFormat | 'auto' = 'auto'): ParseOutcome {
  const text = input.replace(/^\uFEFF/, '');
  if (text.trim() === '') {
    return { ok: false, reason: 'empty', message: 'There is nothing to import yet.' };
  }

  let outcome: ParseOutcome;
  if (format === 'text') {
    outcome = readText(text);
  } else {
    const records = parseCsv(text);
    const headings = (records[0]?.fields ?? []).map(heading);
    const csv =
      format === 'auto'
        ? CSV_FORMATS.find((candidate) => matchesFormat(headings, candidate))
        : CSV_FORMATS.find((candidate) => candidate.format === format);
    if (csv) {
      outcome = readCsv(records, csv);
    } else if (headings.length > 1 && headings.some((name) => name === 'name' || name === 'card')) {
      outcome = {
        ok: false,
        reason: 'unrecognised_columns',
        message:
          'This looks like a CSV file, but its columns are not those of a ManaBox or Moxfield export.',
        headers: records[0]?.fields ?? [],
      };
    } else {
      outcome = readText(text);
    }
  }

  if (!outcome.ok) return outcome;
  if (outcome.lines.length === 0) {
    return { ok: false, reason: 'no_cards', message: 'The file has headings but no cards.' };
  }
  if (outcome.lines.length > MAX_IMPORT_LINES) {
    return {
      ok: false,
      reason: 'too_many_lines',
      message: `The file has ${outcome.lines.length} lines. One import holds at most ${MAX_IMPORT_LINES}; split the file and import the parts.`,
    };
  }
  return outcome;
}
