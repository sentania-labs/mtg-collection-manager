import { describe, expect, it } from 'vitest';
import { foldCardName, isPlayable } from './catalog.js';

describe('foldCardName', () => {
  it.each([
    ['Force of Will', 'force of will'],
    ['  force   of w', 'force of w'],
    ["Lim-Dûl's Vault", 'lim duls vault'],
    ['Lim-Dul’s Vault', 'lim duls vault'],
    ['Jötun Grunt', 'jotun grunt'],
    ['Séance', 'seance'],
    ['Æther Vial', 'aether vial'],
    ['Fire // Ice', 'fire ice'],
    ['Oko, Thief of Crowns', 'oko thief of crowns'],
    ['Borrowing 100,000 Arrows', 'borrowing 100 000 arrows'],
    ['+2 Mace', '2 mace'],
    ['B.F.M. (Big Furry Monster)', 'b f m big furry monster'],
    ['Ｆｏｒｃｅ', 'force'],
  ])('folds %j to %j', (input, expected) => {
    expect(foldCardName(input)).toBe(expected);
  });

  it('gives the same result for a name and for that name typed plainly', () => {
    expect(foldCardName('Dandân')).toBe(foldCardName('dandan'));
    expect(foldCardName("Urza's Saga")).toBe(foldCardName('urzas saga'));
  });

  it('is empty for a name with nothing to match on', () => {
    expect(foldCardName('_____')).toBe('');
    expect(foldCardName('')).toBe('');
  });

  it('only ever produces characters that are safe in a LIKE pattern', () => {
    expect(foldCardName('100%_\\ [draw]')).toMatch(/^[a-z0-9 ]*$/);
  });
});

describe('isPlayable', () => {
  it('allows legal and restricted cards, and nothing else', () => {
    expect(isPlayable('legal')).toBe(true);
    expect(isPlayable('restricted')).toBe(true);
    expect(isPlayable('banned')).toBe(false);
    expect(isPlayable('not_legal')).toBe(false);
  });
});
