/**
 * Card catalog vocabulary shared by the server and, later, the browser.
 * The catalog itself (card data from Scryfall) lives in the server; these are
 * the rules both sides have to agree on.
 */

/** The ways a printing can be finished. A printing lists the ones it exists in. */
export const FINISHES = ['nonfoil', 'foil', 'etched'] as const;
export type Finish = (typeof FINISHES)[number];

/** What a format says about a card. */
export const LEGALITY_STATUSES = ['legal', 'not_legal', 'restricted', 'banned'] as const;
export type LegalityStatus = (typeof LEGALITY_STATUSES)[number];

/** Statuses under which a card may be put in a deck for a format. */
export function isPlayable(status: LegalityStatus): boolean {
  return status === 'legal' || status === 'restricted';
}

/** Image sizes the catalog serves. Each is the whole card, never a crop. */
export const IMAGE_SIZES = ['small', 'normal', 'large'] as const;
export type ImageSize = (typeof IMAGE_SIZES)[number];

/** Letters that Unicode decomposition leaves alone but people type as plain ASCII. */
const LETTERS: Record<string, string> = {
  æ: 'ae',
  œ: 'oe',
  ø: 'o',
  ß: 'ss',
  đ: 'd',
  ð: 'd',
  ł: 'l',
  þ: 'th',
};

/**
 * Folds a card name, or what someone typed while looking for one, into the
 * form names are compared in: lower case, no accents, no apostrophes, and
 * every other run of punctuation or spacing reduced to a single space.
 *
 *   "Lim-Dûl's Vault"      -> "lim duls vault"
 *   "Fire // Ice"          -> "fire ice"
 *   "Æther Vial"           -> "aether vial"
 *   "  force   of w"       -> "force of w"
 *
 * The catalog stores every card name folded this way, and a search folds its
 * input the same way, so the two can be compared with plain string matching.
 * The result contains only a-z, 0-9 and single spaces, which also makes it
 * safe to use inside a LIKE pattern.
 */
export function foldCardName(value: string): string {
  return value
    .normalize('NFKD')
    .replace(/\p{M}+/gu, '')
    .toLowerCase()
    .replace(/[æœøßđðłþ]/g, (letter) => LETTERS[letter] ?? letter)
    .replace(/['’‘ʼ`´]/g, '')
    .replace(/[^a-z0-9]+/g, ' ')
    .trim();
}
