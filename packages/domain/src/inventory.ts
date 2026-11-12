/**
 * Inventory vocabulary shared by the server and, later, the browser: the
 * words a physical card is described in, and how the many ways other tools
 * write them are read. Pure functions, no I/O.
 */
import { FINISHES, type Finish } from './catalog.js';

/** How worn a card is, best first. The database check constraint mirrors this list. */
export const CONDITIONS = ['NM', 'LP', 'MP', 'HP', 'DMG'] as const;
export type Condition = (typeof CONDITIONS)[number];

export const CONDITION_NAMES: Record<Condition, string> = {
  NM: 'Near mint',
  LP: 'Lightly played',
  MP: 'Moderately played',
  HP: 'Heavily played',
  DMG: 'Damaged',
};

/** What a card is taken to be when nothing says otherwise. */
export const DEFAULT_CONDITION: Condition = 'NM';
export const DEFAULT_FINISH: Finish = 'nonfoil';
export const DEFAULT_LANGUAGE = 'en';

/** The languages Magic cards are printed in, by Scryfall's code for each. */
export const LANGUAGES = {
  en: 'English',
  es: 'Spanish',
  fr: 'French',
  de: 'German',
  it: 'Italian',
  pt: 'Portuguese',
  ja: 'Japanese',
  ko: 'Korean',
  ru: 'Russian',
  zhs: 'Simplified Chinese',
  zht: 'Traditional Chinese',
  he: 'Hebrew',
  la: 'Latin',
  grc: 'Ancient Greek',
  ar: 'Arabic',
  sa: 'Sanskrit',
  ph: 'Phyrexian',
  qya: 'Quenya',
} as const;
export type LanguageCode = keyof typeof LANGUAGES;
export const LANGUAGE_CODES = Object.keys(LANGUAGES) as LanguageCode[];

export function isLanguageCode(value: string): value is LanguageCode {
  return Object.hasOwn(LANGUAGES, value);
}

/** What kind of thing a storage location is. The database check constraint mirrors this list. */
export const LOCATION_KINDS = ['binder', 'box', 'deck_box', 'other'] as const;
export type LocationKind = (typeof LOCATION_KINDS)[number];

export const LOCATION_NAME_MAX_LENGTH = 80;
export const COPY_LABEL_MAX_LENGTH = 80;
export const COPY_NOTE_MAX_LENGTH = 2000;

/** The most cards one lot, or one line of an import, may hold. */
export const MAX_LOT_QUANTITY = 100_000;

/** Why a lot's quantity changed. The database check constraint mirrors this list. */
export const LEDGER_REASONS = ['add', 'adjust', 'move', 'import', 'import_undo'] as const;
export type LedgerReason = (typeof LEDGER_REASONS)[number];

/** Lower case, with every run of anything but letters and digits as one underscore. */
function word(value: string): string {
  return value
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '_')
    .replace(/^_+|_+$/g, '');
}

const FINISH_WORDS: Record<string, Finish> = {
  nonfoil: 'nonfoil',
  non_foil: 'nonfoil',
  normal: 'nonfoil',
  regular: 'nonfoil',
  no: 'nonfoil',
  false: 'nonfoil',
  '0': 'nonfoil',
  foil: 'foil',
  f: 'foil',
  yes: 'foil',
  true: 'foil',
  '1': 'foil',
  etched: 'etched',
  etched_foil: 'etched',
  foil_etched: 'etched',
  e: 'etched',
};

/**
 * Reads a finish as an export file writes it. Nothing at all means the file
 * did not say, which is `undefined` too: the caller decides what that means.
 */
export function parseFinish(raw: string): Finish | undefined {
  const key = word(raw);
  if ((FINISHES as readonly string[]).includes(key)) return key as Finish;
  return Object.hasOwn(FINISH_WORDS, key) ? FINISH_WORDS[key] : undefined;
}

/**
 * The words other tools write for a condition, folded onto the five steps
 * kept here. ManaBox writes seven (mint, near_mint, excellent, good,
 * light_played, played, poor); Moxfield six (Mint, Near Mint, Good (Lightly
 * Played), Played, Heavily Played, Damaged). A word is matched to the step
 * with the same name where there is one. The file's own word is kept on the
 * import row, so nothing is lost by the folding.
 */
const CONDITION_WORDS: Record<string, Condition> = {
  m: 'NM',
  mint: 'NM',
  nm: 'NM',
  near_mint: 'NM',
  nm_m: 'NM',
  near_mint_mint: 'NM',
  ex: 'LP',
  excellent: 'LP',
  lp: 'LP',
  sp: 'LP',
  light_played: 'LP',
  lightly_played: 'LP',
  slightly_played: 'LP',
  good_lightly_played: 'LP',
  gd: 'MP',
  good: 'MP',
  mp: 'MP',
  pl: 'MP',
  played: 'MP',
  moderately_played: 'MP',
  hp: 'HP',
  heavily_played: 'HP',
  po: 'DMG',
  poor: 'DMG',
  d: 'DMG',
  dmg: 'DMG',
  damaged: 'DMG',
};

/** Reads a condition as an export file writes it. `undefined` when it is not one known here. */
export function parseCondition(raw: string): Condition | undefined {
  const key = word(raw);
  return Object.hasOwn(CONDITION_WORDS, key) ? CONDITION_WORDS[key] : undefined;
}

const LANGUAGE_WORDS: Record<string, LanguageCode> = {
  english: 'en',
  spanish: 'es',
  french: 'fr',
  german: 'de',
  italian: 'it',
  portuguese: 'pt',
  japanese: 'ja',
  korean: 'ko',
  russian: 'ru',
  chinese: 'zhs',
  chinese_simplified: 'zhs',
  simplified_chinese: 'zhs',
  chinese_traditional: 'zht',
  traditional_chinese: 'zht',
  hebrew: 'he',
  latin: 'la',
  ancient_greek: 'grc',
  arabic: 'ar',
  sanskrit: 'sa',
  phyrexian: 'ph',
  quenya: 'qya',
  // Codes other tools use for the same languages.
  jp: 'ja',
  sp: 'es',
  kr: 'ko',
  cs: 'zhs',
  ct: 'zht',
  zh: 'zhs',
  zh_cn: 'zhs',
  zh_tw: 'zht',
};

/** Reads a language, as a code or as a name. `undefined` when it is not one known here. */
export function parseLanguage(raw: string): LanguageCode | undefined {
  const key = word(raw);
  if (isLanguageCode(key)) return key;
  return Object.hasOwn(LANGUAGE_WORDS, key) ? LANGUAGE_WORDS[key] : undefined;
}

/** What makes two cards the same for inventory, wherever they are kept. */
export interface LotAttributes {
  readonly printingId: string;
  readonly finish: Finish;
  readonly condition: Condition;
  readonly language: string;
}

/** One string per kind of card: equal exactly when the four attributes are. */
export function lotKey(lot: LotAttributes): string {
  return `${lot.printingId}|${lot.finish}|${lot.condition}|${lot.language}`;
}
