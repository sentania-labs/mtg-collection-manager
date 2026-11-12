/**
 * Deciding what one line of an import means: which card, which printing, in
 * which finish, condition and language, and how many.
 *
 * Pure: the caller looks the line up in the catalog and passes what it found.
 * A line either resolves completely, or needs a printing chosen, or has a
 * problem. Nothing is guessed: a line that does not say which printing it is,
 * of a card with several, is never given one silently.
 */
import type { Finish } from '../catalog.js';
import { FINISHES } from '../catalog.js';
import {
  CONDITION_NAMES,
  DEFAULT_CONDITION,
  DEFAULT_FINISH,
  DEFAULT_LANGUAGE,
  isLanguageCode,
  LANGUAGES,
  MAX_LOT_QUANTITY,
  parseCondition,
  parseFinish,
  parseLanguage,
  type Condition,
} from '../inventory.js';
import type { ParsedLine } from './parse.js';

/** A printing a line might mean, in as much detail as choosing one needs. */
export interface CandidatePrinting {
  readonly printingId: string;
  readonly oracleId: string;
  /** Lower case, as Scryfall writes set codes. */
  readonly setCode: string;
  readonly collectorNumber: string;
  readonly lang: string;
  readonly finishes: readonly string[];
  /** True for a printing that exists only in a digital game. */
  readonly digital: boolean;
}

export interface CandidateCard {
  readonly oracleId: string;
  readonly name: string;
  readonly printings: readonly CandidatePrinting[];
}

/** What the catalog holds for one line. */
export interface LineLookup {
  /**
   * The cards the line may mean: the cards with its name; or the one card a
   * fix chose; or the card of the printing its Scryfall id names. Usually one.
   */
  readonly cards: readonly CandidateCard[];
  /** The printing the file's Scryfall id names, when the catalog has it. One of `cards`' printings. */
  readonly idPrintingId?: string | undefined;
  /** The nearest card name, when no card has the line's name. */
  readonly nearest?: { readonly oracleId: string; readonly name: string } | undefined;
}

/** What the account chose for a line in the preview. */
export interface LineFix {
  readonly oracleId?: string | undefined;
  readonly printingId?: string | undefined;
  readonly finish?: Finish | undefined;
  readonly condition?: Condition | undefined;
  readonly language?: string | undefined;
}

export const IMPORT_ISSUES = [
  // Problems: the line is skipped unless it is fixed.
  'unreadable',
  'proxy',
  'bad_quantity',
  'unknown_card',
  'unknown_finish',
  'finish_unavailable',
  'unknown_condition',
  'unknown_language',
  // Problems found in reconciling: about the collection, not the line.
  'identified_copies',
  'lot_full',
  // Reasons a printing has to be chosen.
  'no_printing_given',
  'several_cards',
  'not_in_set',
  'number_not_in_set',
  'set_has_several',
] as const;
export type ImportIssue = (typeof IMPORT_ISSUES)[number];

const NEEDS_PRINTING: readonly ImportIssue[] = [
  'no_printing_given',
  'several_cards',
  'not_in_set',
  'number_not_in_set',
  'set_has_several',
];

/** Whether an issue is the kind that choosing a printing settles. */
export function needsPrinting(issue: ImportIssue): boolean {
  return NEEDS_PRINTING.includes(issue);
}

const FOUND_IN_RECONCILING: readonly ImportIssue[] = ['identified_copies', 'lot_full'];

/**
 * Whether an issue is one reconciliation finds. Such an issue says something
 * about the collection as it is now, and is worked out afresh every time.
 */
export function foundInReconciling(issue: ImportIssue): boolean {
  return FOUND_IN_RECONCILING.includes(issue);
}

/** A fix the preview can offer for a problem. Accepting it sets the same field of the line's fix. */
export type ImportSuggestion =
  | { readonly kind: 'card'; readonly oracleId: string; readonly name: string }
  | { readonly kind: 'finish'; readonly finish: Finish }
  | { readonly kind: 'condition'; readonly condition: Condition }
  | { readonly kind: 'language'; readonly language: string };

export interface Resolution {
  readonly outcome: 'resolved' | 'needs_printing' | 'problem';
  /** The card, once it is known which. */
  readonly oracleId: string | null;
  /** Every card the line may mean. More than one only for cards that share a name. */
  readonly candidates: readonly string[];
  readonly printingId: string | null;
  readonly finish: Finish | null;
  readonly condition: Condition | null;
  readonly language: string | null;
  readonly quantity: number | null;
  readonly issue: ImportIssue | null;
  /** The issue in words, for people. No full stop. */
  readonly message: string | null;
  readonly suggestion: ImportSuggestion | null;
}

/** Collector numbers as compared: "028" and "28" are the same number, "28a" and "28A" too. */
export function sameCollectorNumber(a: string, b: string): boolean {
  const normal = (value: string) =>
    value
      .trim()
      .toLowerCase()
      .replace(/^0+(?=.)/, '');
  return normal(a) === normal(b);
}

function isFinish(value: string): value is Finish {
  return (FINISHES as readonly string[]).includes(value);
}

function printingLabel(printing: CandidatePrinting): string {
  return `${printing.setCode.toUpperCase()} #${printing.collectorNumber}`;
}

export function resolveLine(line: ParsedLine, lookup: LineLookup, fix: LineFix = {}): Resolution {
  const candidates = lookup.cards.map((card) => card.oracleId);
  const base: Resolution = {
    outcome: 'problem',
    oracleId: candidates.length === 1 ? (candidates[0] ?? null) : null,
    candidates,
    printingId: null,
    finish: null,
    condition: null,
    language: null,
    quantity: null,
    issue: null,
    message: null,
    suggestion: null,
  };
  const problem = (
    known: Partial<Resolution>,
    issue: ImportIssue,
    message: string,
    suggestion: ImportSuggestion | null = null,
  ): Resolution => ({ ...base, ...known, outcome: 'problem', issue, message, suggestion });

  if (line.unreadable) return problem({}, 'unreadable', 'Could not read this line');
  if (line.proxy) return problem({}, 'proxy', 'The file marks this card as a proxy');

  const quantityText = line.quantity.trim();
  const quantity = /^\d{1,7}$/.test(quantityText) ? Number(quantityText) : Number.NaN;
  if (!(quantity >= 1)) {
    return problem(
      {},
      'bad_quantity',
      `Quantity “${line.quantity}” is not a whole number of 1 or more`,
    );
  }
  if (quantity > MAX_LOT_QUANTITY) {
    return problem({}, 'bad_quantity', `Quantity ${quantity} is more than ${MAX_LOT_QUANTITY}`);
  }

  if (lookup.cards.length === 0) {
    return problem(
      { quantity },
      'unknown_card',
      `No card named “${line.name}”`,
      lookup.nearest ? { kind: 'card', ...lookup.nearest } : null,
    );
  }

  // Which printing.
  const pool = lookup.cards.flatMap((card) => card.printings);
  const name = lookup.cards[0]?.name ?? line.name;
  const needsPrinting = (issue: ImportIssue, message: string): Resolution => ({
    ...base,
    outcome: 'needs_printing',
    quantity,
    issue,
    message,
  });

  let printing: CandidatePrinting | undefined;
  if (fix.printingId !== undefined) {
    printing = pool.find((candidate) => candidate.printingId === fix.printingId);
  }
  if (!printing && lookup.idPrintingId !== undefined) {
    printing = pool.find((candidate) => candidate.printingId === lookup.idPrintingId);
  }
  if (!printing) {
    const set = line.setCode.trim().toLowerCase();
    if (set !== '') {
      const inSet = pool.filter((candidate) => candidate.setCode === set);
      const setName = set.toUpperCase();
      if (inSet.length === 0) {
        return needsPrinting('not_in_set', `No ${name} in set “${line.setCode.trim()}”`);
      }
      const number = line.collectorNumber.trim();
      if (number !== '') {
        const numbered = inSet.filter((candidate) =>
          sameCollectorNumber(candidate.collectorNumber, number),
        );
        if (numbered.length !== 1) {
          return needsPrinting(
            'number_not_in_set',
            numbered.length === 0
              ? `No ${name} numbered ${number} in ${setName}`
              : `${setName} has more than one ${name} numbered ${number}`,
          );
        }
        printing = numbered[0];
      } else if (inSet.length === 1) {
        printing = inSet[0];
      } else {
        return needsPrinting('set_has_several', `${setName} has more than one ${name}`);
      }
    } else {
      // No set at all. A card that was only ever printed once on paper needs
      // no choosing; anything else does.
      const paper = pool.filter((candidate) => !candidate.digital);
      if (paper.length === 1) printing = paper[0];
      else if (pool.length === 1) printing = pool[0];
      else if (lookup.cards.length > 1) {
        return needsPrinting('several_cards', `More than one card is named “${line.name}”`);
      } else {
        return needsPrinting('no_printing_given', 'The file does not say which printing');
      }
    }
  }
  if (!printing) return needsPrinting('no_printing_given', 'The file does not say which printing');

  const known: Partial<Resolution> = {
    oracleId: printing.oracleId,
    printingId: printing.printingId,
    quantity,
  };
  const available = printing.finishes.filter(isFinish);
  const firstFinish = available[0];

  // Which finish. A file that says nothing means nonfoil, unless the printing
  // exists in only one finish, in which case there is nothing to say.
  const finishText = line.finish.trim();
  let finish: Finish | undefined = fix.finish;
  if (finish === undefined) {
    if (finishText === '') {
      finish = available.length === 1 ? firstFinish : DEFAULT_FINISH;
    } else {
      finish = parseFinish(finishText);
      if (finish === undefined) {
        return problem(
          known,
          'unknown_finish',
          `“${finishText}” is not a finish`,
          firstFinish ? { kind: 'finish', finish: firstFinish } : null,
        );
      }
    }
  }
  if (finish === undefined || !available.includes(finish)) {
    return problem(
      known,
      'finish_unavailable',
      `${printingLabel(printing)} was not printed in ${finish ?? DEFAULT_FINISH}`,
      firstFinish ? { kind: 'finish', finish: firstFinish } : null,
    );
  }

  const conditionText = line.condition.trim();
  const condition =
    fix.condition ?? (conditionText === '' ? DEFAULT_CONDITION : parseCondition(conditionText));
  if (condition === undefined) {
    return problem(
      { ...known, finish },
      'unknown_condition',
      `“${conditionText}” is not a condition known here`,
      { kind: 'condition', condition: DEFAULT_CONDITION },
    );
  }

  // Which language. A file that says nothing means the language the printing
  // is in, which is English for nearly all of them.
  const printedIn = isLanguageCode(printing.lang) ? printing.lang : DEFAULT_LANGUAGE;
  const languageText = line.language.trim();
  const language = fix.language ?? (languageText === '' ? printedIn : parseLanguage(languageText));
  if (language === undefined || !isLanguageCode(language)) {
    return problem(
      { ...known, finish, condition },
      'unknown_language',
      `“${languageText}” is not a language known here`,
      { kind: 'language', language: printedIn },
    );
  }

  return {
    ...base,
    outcome: 'resolved',
    oracleId: printing.oracleId,
    printingId: printing.printingId,
    finish,
    condition,
    language,
    quantity,
  };
}

/** A suggestion in words, as the label of the control that accepts it. */
export function describeSuggestion(suggestion: ImportSuggestion): string {
  switch (suggestion.kind) {
    case 'card':
      return `Use “${suggestion.name}”`;
    case 'finish':
      return `Import as ${suggestion.finish}`;
    case 'condition':
      return `Import as ${CONDITION_NAMES[suggestion.condition].toLowerCase()}`;
    case 'language':
      return `Import as ${isLanguageCode(suggestion.language) ? LANGUAGES[suggestion.language] : suggestion.language}`;
  }
}
