import { describe, expect, it } from 'vitest';
import {
  CONDITIONS,
  isLanguageCode,
  lotKey,
  parseCondition,
  parseFinish,
  parseLanguage,
} from './inventory.js';

describe('parseFinish', () => {
  it('reads the words ManaBox and Moxfield write', () => {
    expect(parseFinish('normal')).toBe('nonfoil');
    expect(parseFinish('foil')).toBe('foil');
    expect(parseFinish('etched')).toBe('etched');
    expect(parseFinish('Foil')).toBe('foil');
    expect(parseFinish(' Etched Foil ')).toBe('etched');
    expect(parseFinish('non-foil')).toBe('nonfoil');
  });

  it('does not guess at anything else, or at nothing', () => {
    expect(parseFinish('')).toBeUndefined();
    expect(parseFinish('shiny')).toBeUndefined();
  });
});

describe('parseCondition', () => {
  it('folds ManaBox’s seven words onto the five conditions', () => {
    expect(
      ['mint', 'near_mint', 'excellent', 'good', 'light_played', 'played', 'poor'].map(
        parseCondition,
      ),
    ).toEqual(['NM', 'NM', 'LP', 'MP', 'LP', 'MP', 'DMG']);
  });

  it('folds Moxfield’s six', () => {
    expect(
      ['Mint', 'Near Mint', 'Good (Lightly Played)', 'Played', 'Heavily Played', 'Damaged'].map(
        parseCondition,
      ),
    ).toEqual(['NM', 'NM', 'LP', 'MP', 'HP', 'DMG']);
  });

  it('reads the conditions’ own abbreviations', () => {
    expect(CONDITIONS.map((condition) => parseCondition(condition))).toEqual([...CONDITIONS]);
    expect(parseCondition('nm')).toBe('NM');
  });

  it('does not guess at anything else', () => {
    expect(parseCondition('')).toBeUndefined();
    expect(parseCondition('pristine')).toBeUndefined();
  });
});

describe('parseLanguage', () => {
  it('reads Scryfall’s codes, as ManaBox writes them', () => {
    expect(parseLanguage('en')).toBe('en');
    expect(parseLanguage('JA')).toBe('ja');
    expect(parseLanguage('zhs')).toBe('zhs');
  });

  it('reads names, as Moxfield writes them', () => {
    expect(parseLanguage('English')).toBe('en');
    expect(parseLanguage('Japanese')).toBe('ja');
    expect(parseLanguage('Traditional Chinese')).toBe('zht');
    expect(parseLanguage('Chinese')).toBe('zhs');
  });

  it('does not guess at anything else', () => {
    expect(parseLanguage('')).toBeUndefined();
    expect(parseLanguage('Klingon')).toBeUndefined();
    expect(isLanguageCode('xx')).toBe(false);
  });
});

describe('lotKey', () => {
  const lot = { printingId: 'p1', finish: 'foil', condition: 'NM', language: 'en' } as const;

  it('is equal for the same cards and different for any difference', () => {
    expect(lotKey(lot)).toBe(lotKey({ ...lot }));
    expect(lotKey({ ...lot, finish: 'nonfoil' })).not.toBe(lotKey(lot));
    expect(lotKey({ ...lot, condition: 'LP' })).not.toBe(lotKey(lot));
    expect(lotKey({ ...lot, language: 'ja' })).not.toBe(lotKey(lot));
    expect(lotKey({ ...lot, printingId: 'p2' })).not.toBe(lotKey(lot));
  });
});
