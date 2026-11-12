/**
 * Checking a deck against a format.
 *
 * Two levels. Every format the catalog has legality for gets the card-level
 * check: is each card banned, not legal, or restricted. Sixty-card
 * constructed formats also get the deck-level rules: main deck of at least
 * sixty, sideboard of at most fifteen, at most four copies of a card.
 *
 * Pure: the caller reads each card's status from the catalog and passes it in.
 */
import type { LegalityStatus } from '../catalog.js';
import { formatName, hasDeckRules } from './list.js';

export const MIN_MAIN_DECK = 60;
export const MAX_SIDEBOARD = 15;
export const MAX_COPIES = 4;

/** One card of a deck, as far as the check needs it. */
export interface DeckCheckCard {
  readonly oracleId: string;
  readonly name: string;
  readonly typeLine: string;
  readonly oracleText: string | null;
  /** What the format says about the card. */
  readonly status: LegalityStatus;
  readonly main: number;
  readonly side: number;
}

export type DeckProblemCode =
  'main_too_small' | 'side_too_large' | 'too_many_copies' | 'banned' | 'not_legal' | 'restricted';

export interface DeckProblem {
  readonly code: DeckProblemCode;
  /** The problem in words, for people. No full stop. */
  readonly message: string;
  /** The card it is about, for the problems that are about one card. */
  readonly oracleId: string | null;
}

export interface DeckCheck {
  readonly format: string;
  /**
   * `deck`: the cards and the deck-level rules were checked. `cards`: only
   * each card's own status was, because the format's deck rules are not
   * checked here.
   */
  readonly checked: 'deck' | 'cards';
  readonly legal: boolean;
  readonly problems: readonly DeckProblem[];
}

const NUMBER_WORDS: Readonly<Record<string, number>> = {
  one: 1,
  two: 2,
  three: 3,
  four: 4,
  five: 5,
  six: 6,
  seven: 7,
  eight: 8,
  nine: 9,
  ten: 10,
  eleven: 11,
  twelve: 12,
  thirteen: 13,
  fourteen: 14,
  fifteen: 15,
};

/**
 * How many copies of a card a deck may hold, or null for any number. Four,
 * except for basic lands and for cards whose own text says otherwise:
 * "A deck can have any number of cards named Relentless Rats", "A deck can
 * have up to seven cards named Seven Dwarves".
 */
export function deckCopyLimit(card: {
  readonly typeLine: string;
  readonly oracleText: string | null;
}): number | null {
  const front = card.typeLine.split(' // ')[0] ?? '';
  const types = front.split(' — ')[0] ?? '';
  if (/\bBasic\b/.test(types) && /\bLand\b/.test(types)) return null;
  const text = card.oracleText ?? '';
  if (/A deck can have any number of cards named/i.test(text)) return null;
  const upTo = /A deck can have up to (\w+) cards named/i.exec(text);
  if (upTo) {
    const word = (upTo[1] ?? '').toLowerCase();
    const limit = Object.hasOwn(NUMBER_WORDS, word) ? NUMBER_WORDS[word] : Number(word);
    if (limit !== undefined && Number.isInteger(limit) && limit > 0) return limit;
  }
  return MAX_COPIES;
}

/** Checks a deck's cards, and for a constructed format the deck as a whole. */
export function checkDeck(format: string, cards: readonly DeckCheckCard[]): DeckCheck {
  const problems: DeckProblem[] = [];
  const name = formatName(format);
  const deckRules = hasDeckRules(format);

  if (deckRules) {
    const main = cards.reduce((sum, card) => sum + card.main, 0);
    const side = cards.reduce((sum, card) => sum + card.side, 0);
    if (main < MIN_MAIN_DECK) {
      problems.push({
        code: 'main_too_small',
        message: `main deck has ${main} card${main === 1 ? '' : 's'} (${MIN_MAIN_DECK} minimum)`,
        oracleId: null,
      });
    }
    if (side > MAX_SIDEBOARD) {
      problems.push({
        code: 'side_too_large',
        message: `sideboard has ${side} cards (${MAX_SIDEBOARD} maximum)`,
        oracleId: null,
      });
    }
  }

  const byName = [...cards].sort((a, b) => a.name.localeCompare(b.name, 'en'));
  for (const card of byName) {
    const copies = card.main + card.side;
    if (copies <= 0) continue;
    if (card.status === 'banned') {
      problems.push({
        code: 'banned',
        message: `${card.name} is banned in ${name}`,
        oracleId: card.oracleId,
      });
      continue;
    }
    if (card.status === 'not_legal') {
      problems.push({
        code: 'not_legal',
        message: `${card.name} is not legal in ${name}`,
        oracleId: card.oracleId,
      });
      continue;
    }
    if (card.status === 'restricted' && copies > 1) {
      problems.push({
        code: 'restricted',
        message: `${copies} copies of ${card.name}, which is restricted in ${name} (1 maximum)`,
        oracleId: card.oracleId,
      });
      continue;
    }
    if (deckRules) {
      const limit = deckCopyLimit(card);
      if (limit !== null && copies > limit) {
        problems.push({
          code: 'too_many_copies',
          message: `${copies} copies of ${card.name} (${limit} maximum)`,
          oracleId: card.oracleId,
        });
      }
    }
  }

  return { format, checked: deckRules ? 'deck' : 'cards', legal: problems.length === 0, problems };
}
