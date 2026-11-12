import { describe, expect, it } from 'vitest';
import type { LegalityStatus } from '../catalog.js';
import { checkDeck, deckCopyLimit, type DeckCheckCard } from './legality.js';
import {
  compareDeckCards,
  deckTypeGroup,
  formatName,
  hasDeckRules,
  KNOWN_FORMATS,
} from './list.js';

let next = 0;
function card(
  name: string,
  main: number,
  side = 0,
  more: Partial<Pick<DeckCheckCard, 'typeLine' | 'oracleText'>> & { status?: LegalityStatus } = {},
): DeckCheckCard {
  next += 1;
  return {
    oracleId: `00000000-0000-4000-8000-${String(next).padStart(12, '0')}`,
    name,
    typeLine: more.typeLine ?? 'Instant',
    oracleText: more.oracleText ?? null,
    status: more.status ?? 'legal',
    main,
    side,
  };
}

/** Fifteen different cards, four of each: a legal sixty. */
const sixty = () => Array.from({ length: 15 }, (_, index) => card(`Card ${index + 1}`, 4));

describe('checkDeck', () => {
  it('passes sixty legal cards with a fifteen-card sideboard', () => {
    const check = checkDeck('legacy', [
      ...sixty(),
      card('Null Rod', 0, 4),
      card('Stony Silence', 0, 4),
      card('Force of Vigor', 0, 4),
      card('Séance', 0, 3),
    ]);
    expect(check).toEqual({ format: 'legacy', checked: 'deck', legal: true, problems: [] });
  });

  it('wants sixty cards in the main deck and no more than fifteen in the sideboard', () => {
    const check = checkDeck('legacy', [card('Force of Will', 4), card('Null Rod', 0, 4)]);
    expect(check.legal).toBe(false);
    expect(check.problems).toEqual([
      { code: 'main_too_small', message: 'main deck has 4 cards (60 minimum)', oracleId: null },
    ]);

    const big = checkDeck('legacy', [
      ...sixty(),
      ...['A', 'B', 'C', 'D'].map((name) => card(`Side ${name}`, 0, 4)),
    ]);
    expect(big.problems).toEqual([
      { code: 'side_too_large', message: 'sideboard has 16 cards (15 maximum)', oracleId: null },
    ]);
  });

  it('says an empty deck is short of sixty', () => {
    expect(checkDeck('modern', []).problems.map((problem) => problem.message)).toEqual([
      'main deck has 0 cards (60 minimum)',
    ]);
  });

  it('counts copies across the main deck and the sideboard', () => {
    const force = card('Force of Will', 3, 2);
    const check = checkDeck('legacy', [...sixty(), force]);
    expect(check.problems).toEqual([
      {
        code: 'too_many_copies',
        message: '5 copies of Force of Will (4 maximum)',
        oracleId: force.oracleId,
      },
    ]);
  });

  it('names banned and not-legal cards, once each, and says nothing more about them', () => {
    const oko = card('Oko, Thief of Crowns', 5, 0, { status: 'banned' });
    const outfitter = card('Kemba’s Outfitter', 1, 0, { status: 'not_legal' });
    const check = checkDeck('legacy', [...sixty(), oko, outfitter]);
    expect(check.problems).toEqual([
      {
        code: 'not_legal',
        message: 'Kemba’s Outfitter is not legal in Legacy',
        oracleId: outfitter.oracleId,
      },
      {
        code: 'banned',
        message: 'Oko, Thief of Crowns is banned in Legacy',
        oracleId: oko.oracleId,
      },
    ]);
  });

  it('allows one copy of a restricted card and no more', () => {
    const one = checkDeck('vintage', [
      ...sixty(),
      card('Black Lotus', 1, 0, { status: 'restricted' }),
    ]);
    expect(one.legal).toBe(true);
    const lotus = card('Black Lotus', 1, 1, { status: 'restricted' });
    expect(checkDeck('vintage', [...sixty(), lotus]).problems).toEqual([
      {
        code: 'restricted',
        message: '2 copies of Black Lotus, which is restricted in Vintage (1 maximum)',
        oracleId: lotus.oracleId,
      },
    ]);
  });

  it('lets a deck hold any number of basic lands, and of cards that say so', () => {
    const check = checkDeck('legacy', [
      ...sixty().slice(0, 5),
      card('Island', 20, 0, { typeLine: 'Basic Land — Island' }),
      card('Snow-Covered Island', 10, 0, { typeLine: 'Basic Snow Land — Island' }),
      card('Relentless Rats', 10, 0, {
        typeLine: 'Creature — Rat',
        oracleText:
          'Relentless Rats gets +1/+1 for each other creature on the battlefield named Relentless Rats.\nA deck can have any number of cards named Relentless Rats.',
      }),
    ]);
    expect(check.problems).toEqual([]);
  });

  it('checks only the cards, not the deck, for a format with other deck rules', () => {
    const oko = card('Oko, Thief of Crowns', 1, 0, { status: 'banned' });
    const check = checkDeck('commander', [card('Force of Will', 7), oko]);
    expect(check.checked).toBe('cards');
    expect(check.problems).toEqual([
      {
        code: 'banned',
        message: 'Oko, Thief of Crowns is banned in Commander',
        oracleId: oko.oracleId,
      },
    ]);
  });

  it('ignores a card with no copies', () => {
    const check = checkDeck('legacy', [...sixty(), card('Oko', 0, 0, { status: 'banned' })]);
    expect(check.legal).toBe(true);
  });
});

describe('deckCopyLimit', () => {
  it('is four for an ordinary card, a nonbasic land and a land creature', () => {
    expect(deckCopyLimit({ typeLine: 'Instant', oracleText: null })).toBe(4);
    expect(
      deckCopyLimit({ typeLine: 'Enchantment Land — Urza’s Saga', oracleText: '(As this Saga…)' }),
    ).toBe(4);
    expect(deckCopyLimit({ typeLine: 'Land Creature — Forest Dryad', oracleText: null })).toBe(4);
  });

  it('reads the limit a card states for itself', () => {
    expect(
      deckCopyLimit({
        typeLine: 'Creature — Dwarf',
        oracleText: 'A deck can have up to seven cards named Seven Dwarves.',
      }),
    ).toBe(7);
    expect(
      deckCopyLimit({
        typeLine: 'Creature — Wraith Knight',
        oracleText: 'Deathtouch\nA deck can have up to nine cards named Nazgûl.',
      }),
    ).toBe(9);
  });

  it('goes by the front face of a two-faced card', () => {
    expect(
      deckCopyLimit({ typeLine: 'Creature — Human // Basic Land — Island', oracleText: null }),
    ).toBe(4);
  });
});

describe('formats', () => {
  it('names the formats it knows and leaves the others as they are', () => {
    expect(formatName('legacy')).toBe('Legacy');
    expect(formatName('oldschool')).toBe('Old School');
    expect(formatName('tlr')).toBe('tlr');
    expect(formatName('constructor')).toBe('constructor');
    expect(KNOWN_FORMATS.slice(0, 3)).toEqual(['legacy', 'vintage', 'modern']);
  });

  it('checks whole decks for sixty-card constructed formats only', () => {
    expect(hasDeckRules('legacy')).toBe(true);
    expect(hasDeckRules('pauper')).toBe(true);
    expect(hasDeckRules('commander')).toBe(false);
    expect(hasDeckRules('gladiator')).toBe(false);
    expect(hasDeckRules('tlr')).toBe(false);
  });
});

describe('grouping', () => {
  it('puts a card under the first of its types that matters, lands first', () => {
    expect(deckTypeGroup('Instant')).toBe('Instant');
    expect(deckTypeGroup('Legendary Planeswalker — Oko')).toBe('Planeswalker');
    expect(deckTypeGroup('Enchantment Land — Urza’s Saga')).toBe('Land');
    expect(deckTypeGroup('Artifact Creature — Golem')).toBe('Creature');
    expect(deckTypeGroup('Creature — Human Wizard // Creature — Human Insect')).toBe('Creature');
    expect(deckTypeGroup('Creature — Giant // Instant — Adventure')).toBe('Creature');
    expect(deckTypeGroup('Battle — Siege // Creature — Angel')).toBe('Battle');
    expect(deckTypeGroup('Card // Card')).toBe('Other');
  });

  it('orders cards by group, then by name', () => {
    const cards = [
      { name: 'Urza’s Saga', typeLine: 'Enchantment Land — Urza’s Saga' },
      { name: 'Force of Will', typeLine: 'Instant' },
      { name: 'Dandân', typeLine: 'Creature — Fish' },
      { name: 'Null Rod', typeLine: 'Artifact' },
      { name: 'Fire // Ice', typeLine: 'Instant // Instant' },
      { name: 'Delver of Secrets // Insectile Aberration', typeLine: 'Creature — Human Wizard' },
    ];
    expect([...cards].sort(compareDeckCards).map((entry) => entry.name)).toEqual([
      'Dandân',
      'Delver of Secrets // Insectile Aberration',
      'Fire // Ice',
      'Force of Will',
      'Null Rod',
      'Urza’s Saga',
    ]);
  });
});
