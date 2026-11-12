import { describe, expect, it } from 'vitest';
import type { ParsedLine } from './parse.js';
import {
  describeSuggestion,
  foundInReconciling,
  needsPrinting,
  resolveLine,
  type CandidateCard,
  type CandidatePrinting,
} from './resolve.js';

const FOW = 'oracle-fow';

function printing(
  id: string,
  setCode: string,
  collectorNumber: string,
  finishes: string[],
  more: Partial<CandidatePrinting> = {},
): CandidatePrinting {
  return {
    printingId: id,
    oracleId: FOW,
    setCode,
    collectorNumber,
    lang: 'en',
    finishes,
    digital: false,
    ...more,
  };
}

/** Force of Will as the catalog has it, cut down: several printings, one set with two. */
const forceOfWill: CandidateCard = {
  oracleId: FOW,
  name: 'Force of Will',
  printings: [
    printing('all-28', 'all', '28', ['nonfoil']),
    printing('ema-49', 'ema', '49', ['nonfoil', 'foil']),
    printing('2xm-51', '2xm', '51', ['nonfoil', 'foil']),
    printing('2xm-340', '2xm', '340', ['nonfoil', 'foil']),
    printing('j14-4', 'j14', '4', ['foil']),
    printing('soa-84', 'soa', '84', ['nonfoil'], { lang: 'ja' }),
    printing('vma-69', 'vma', '69', ['nonfoil', 'foil'], { digital: true }),
  ],
};

/** One paper printing and one digital one. */
const nullRod: CandidateCard = {
  oracleId: 'oracle-rod',
  name: 'Null Rod',
  printings: [
    printing('wth-154', 'wth', '154', ['nonfoil'], { oracleId: 'oracle-rod' }),
    printing('vma-278', 'vma', '278', ['nonfoil', 'foil'], {
      oracleId: 'oracle-rod',
      digital: true,
    }),
  ],
};

function line(fields: Partial<ParsedLine>): ParsedLine {
  return {
    lineNo: 2,
    text: '',
    name: 'Force of Will',
    setCode: '',
    collectorNumber: '',
    scryfallId: '',
    quantity: '1',
    finish: '',
    condition: '',
    language: '',
    location: '',
    locationType: '',
    unreadable: false,
    proxy: false,
    extra: {},
    ...fields,
  };
}

const fow = { cards: [forceOfWill] };

describe('resolveLine: which printing', () => {
  it('takes the printing with the line’s set and collector number', () => {
    expect(resolveLine(line({ setCode: 'ALL', collectorNumber: '28' }), fow)).toMatchObject({
      outcome: 'resolved',
      oracleId: FOW,
      printingId: 'all-28',
      finish: 'nonfoil',
      condition: 'NM',
      language: 'en',
      quantity: 1,
      issue: null,
    });
  });

  it('compares set codes without case and numbers without leading zeros', () => {
    expect(resolveLine(line({ setCode: 'ema', collectorNumber: '049' }), fow).printingId).toBe(
      'ema-49',
    );
  });

  it('takes the only printing in a set when the line gives no number', () => {
    expect(resolveLine(line({ setCode: 'EMA' }), fow).printingId).toBe('ema-49');
  });

  it('asks for a printing when the set has several and the line gives no number', () => {
    expect(resolveLine(line({ setCode: '2XM' }), fow)).toMatchObject({
      outcome: 'needs_printing',
      issue: 'set_has_several',
      message: '2XM has more than one Force of Will',
      oracleId: FOW,
      printingId: null,
      quantity: 1,
    });
  });

  it('asks for a printing when the number is not in the set, and never picks a neighbour', () => {
    expect(resolveLine(line({ setCode: 'ALL', collectorNumber: '29' }), fow)).toMatchObject({
      outcome: 'needs_printing',
      issue: 'number_not_in_set',
      message: 'No Force of Will numbered 29 in ALL',
    });
  });

  it('asks for a printing when the card is not in the set', () => {
    expect(resolveLine(line({ setCode: 'XYZ', collectorNumber: '12' }), fow)).toMatchObject({
      outcome: 'needs_printing',
      issue: 'not_in_set',
      message: 'No Force of Will in set “XYZ”',
    });
  });

  it('asks for a printing when the line names none and the card has several', () => {
    expect(resolveLine(line({}), fow)).toMatchObject({
      outcome: 'needs_printing',
      issue: 'no_printing_given',
      message: 'The file does not say which printing',
      candidates: [FOW],
    });
  });

  it('needs no choice for a card printed once on paper, whatever exists digitally', () => {
    expect(resolveLine(line({ name: 'Null Rod' }), { cards: [nullRod] })).toMatchObject({
      outcome: 'resolved',
      printingId: 'wth-154',
    });
  });

  it('believes a Scryfall id over the set and number beside it', () => {
    expect(
      resolveLine(line({ setCode: 'ALL', collectorNumber: '28' }), {
        cards: [forceOfWill],
        idPrintingId: 'ema-49',
      }).printingId,
    ).toBe('ema-49');
  });

  it('uses the printing the account chose, over everything the file says', () => {
    expect(
      resolveLine(
        line({ setCode: 'ALL', collectorNumber: '28' }),
        { cards: [forceOfWill], idPrintingId: 'ema-49' },
        { printingId: '2xm-340' },
      ).printingId,
    ).toBe('2xm-340');
  });

  it('ignores a chosen printing that is not one of the card’s', () => {
    expect(resolveLine(line({}), fow, { printingId: 'wth-154' })).toMatchObject({
      outcome: 'needs_printing',
    });
  });

  it('asks for a printing when two cards share the name', () => {
    const other: CandidateCard = {
      oracleId: 'oracle-token',
      name: 'Force of Will',
      printings: [printing('tok-1', 'tok', '1', ['nonfoil'], { oracleId: 'oracle-token' })],
    };
    expect(resolveLine(line({}), { cards: [forceOfWill, other] })).toMatchObject({
      outcome: 'needs_printing',
      oracleId: null,
      candidates: [FOW, 'oracle-token'],
    });
    // A set and number still settle it.
    expect(
      resolveLine(line({ setCode: 'tok', collectorNumber: '1' }), { cards: [forceOfWill, other] }),
    ).toMatchObject({ outcome: 'resolved', oracleId: 'oracle-token', printingId: 'tok-1' });
  });
});

describe('resolveLine: problems', () => {
  it('reports a line that could not be read', () => {
    expect(resolveLine(line({ unreadable: true }), { cards: [] })).toMatchObject({
      outcome: 'problem',
      issue: 'unreadable',
    });
  });

  it('reports a proxy, which is not a card to count', () => {
    expect(resolveLine(line({ proxy: true }), fow)).toMatchObject({
      outcome: 'problem',
      issue: 'proxy',
    });
  });

  it.each(['0', '-1', 'x', '', '1.5', '2e3'])('reports the quantity “%s”', (quantity) => {
    expect(resolveLine(line({ quantity }), fow)).toMatchObject({
      outcome: 'problem',
      issue: 'bad_quantity',
      quantity: null,
    });
  });

  it('reports a quantity no lot could hold', () => {
    expect(resolveLine(line({ quantity: '100001' }), fow).issue).toBe('bad_quantity');
  });

  it('reports a card it does not know, and offers the nearest name', () => {
    const resolution = resolveLine(line({ name: 'Force of Wil' }), {
      cards: [],
      nearest: { oracleId: FOW, name: 'Force of Will' },
    });
    expect(resolution).toMatchObject({
      outcome: 'problem',
      issue: 'unknown_card',
      message: 'No card named “Force of Wil”',
      suggestion: { kind: 'card', oracleId: FOW, name: 'Force of Will' },
    });
    expect(resolveLine(line({ name: 'Zzz' }), { cards: [] }).suggestion).toBeNull();
  });

  it('reports a finish the printing was never made in, and offers one it was', () => {
    const resolution = resolveLine(
      line({ setCode: 'ALL', collectorNumber: '28', finish: 'foil' }),
      fow,
    );
    expect(resolution).toMatchObject({
      outcome: 'problem',
      issue: 'finish_unavailable',
      message: 'ALL #28 was not printed in foil',
      suggestion: { kind: 'finish', finish: 'nonfoil' },
      printingId: 'all-28',
    });
  });

  it('reports a finish, condition or language it cannot read, each with something to use', () => {
    const at = { setCode: 'EMA', collectorNumber: '49' };
    expect(resolveLine(line({ ...at, finish: 'shiny' }), fow)).toMatchObject({
      issue: 'unknown_finish',
      suggestion: { kind: 'finish', finish: 'nonfoil' },
    });
    expect(resolveLine(line({ ...at, condition: 'pristine' }), fow)).toMatchObject({
      issue: 'unknown_condition',
      suggestion: { kind: 'condition', condition: 'NM' },
    });
    expect(resolveLine(line({ ...at, language: 'Klingon' }), fow)).toMatchObject({
      issue: 'unknown_language',
      suggestion: { kind: 'language', language: 'en' },
    });
  });
});

describe('resolveLine: finish, condition and language', () => {
  const at = { setCode: 'EMA', collectorNumber: '49' };

  it('reads them as the file wrote them', () => {
    expect(
      resolveLine(
        line({ ...at, finish: 'foil', condition: 'light_played', language: 'ja', quantity: '3' }),
        fow,
      ),
    ).toMatchObject({
      outcome: 'resolved',
      finish: 'foil',
      condition: 'LP',
      language: 'ja',
      quantity: 3,
    });
  });

  it('takes nothing said about the finish as nonfoil', () => {
    expect(resolveLine(line(at), fow).finish).toBe('nonfoil');
  });

  it('takes the only finish there is when the file says nothing', () => {
    expect(resolveLine(line({ setCode: 'J14', collectorNumber: '4' }), fow)).toMatchObject({
      outcome: 'resolved',
      finish: 'foil',
    });
  });

  it('does not overrule a file that says nonfoil for a printing only made in foil', () => {
    expect(
      resolveLine(line({ setCode: 'J14', collectorNumber: '4', finish: 'normal' }), fow),
    ).toMatchObject({
      issue: 'finish_unavailable',
      suggestion: { kind: 'finish', finish: 'foil' },
    });
  });

  it('takes nothing said about the language as the language the printing is in', () => {
    expect(resolveLine(line({ setCode: 'SOA', collectorNumber: '84' }), fow).language).toBe('ja');
    expect(resolveLine(line(at), fow).language).toBe('en');
  });

  it('uses what the account chose over what the file says', () => {
    expect(
      resolveLine(
        line({ ...at, finish: 'etched', condition: 'pristine', language: 'Klingon' }),
        fow,
        { finish: 'foil', condition: 'HP', language: 'de' },
      ),
    ).toMatchObject({ outcome: 'resolved', finish: 'foil', condition: 'HP', language: 'de' });
  });

  it('still refuses a chosen finish the printing was never made in', () => {
    expect(
      resolveLine(line({ setCode: 'ALL', collectorNumber: '28' }), fow, { finish: 'etched' }),
    ).toMatchObject({ outcome: 'problem', issue: 'finish_unavailable' });
  });
});

describe('issues and suggestions', () => {
  it('tells the issues that choosing a printing settles from the ones it does not', () => {
    expect(needsPrinting('no_printing_given')).toBe(true);
    expect(needsPrinting('set_has_several')).toBe(true);
    expect(needsPrinting('unknown_card')).toBe(false);
    expect(needsPrinting('finish_unavailable')).toBe(false);
  });

  it('tells the issues that are about the collection from the ones about the line', () => {
    expect(foundInReconciling('identified_copies')).toBe(true);
    expect(foundInReconciling('lot_full')).toBe(true);
    expect(foundInReconciling('unknown_card')).toBe(false);
    expect(foundInReconciling('no_printing_given')).toBe(false);
  });

  it('puts a suggestion in words', () => {
    expect(describeSuggestion({ kind: 'card', oracleId: FOW, name: 'Force of Will' })).toBe(
      'Use “Force of Will”',
    );
    expect(describeSuggestion({ kind: 'finish', finish: 'foil' })).toBe('Import as foil');
    expect(describeSuggestion({ kind: 'condition', condition: 'NM' })).toBe('Import as near mint');
    expect(describeSuggestion({ kind: 'language', language: 'ja' })).toBe('Import as Japanese');
  });
});
