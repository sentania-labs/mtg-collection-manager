import { describe, expect, it } from 'vitest';
import {
  placedLotKey,
  reconcileImport,
  type ExistingLot,
  type ReconcileInput,
} from './reconcile.js';

const attrs = (printingId: string, finish: 'nonfoil' | 'foil' = 'nonfoil') =>
  ({ printingId, finish, condition: 'NM', language: 'en' }) as const;

function card(
  lineNo: number,
  printingId: string,
  quantity: number,
  finish?: 'foil',
  place?: string,
): ReconcileInput {
  return {
    lineNo,
    lot: { ...attrs(printingId, finish), quantity },
    blocked: null,
    ...(place === undefined ? {} : { place }),
  };
}

function owned(
  entries: [printingId: string, quantity: number, copies?: number][],
  place = '',
): Map<string, ExistingLot> {
  return new Map(
    entries.map(([printingId, quantity, copies = 0]) => [
      placedLotKey(place, attrs(printingId)),
      { lotId: `lot-${printingId}`, quantity, copies },
    ]),
  );
}

describe('reconcileImport, adding', () => {
  it('classifies a card not owned here as new', () => {
    const { lines, summary } = reconcileImport([card(2, 'a', 3)], 'add', owned([]));
    expect(lines).toEqual([
      {
        lineNo: 2,
        status: 'new',
        issue: null,
        message: null,
        combinedInto: null,
        lotId: null,
        lotQuantityBefore: 0,
        effectiveQuantity: 3,
        delta: 3,
      },
    ]);
    expect(summary).toMatchObject({ lines: 1, new: 1, cardsAdded: 3, delta: 3, lotsChanged: 1 });
  });

  it('classifies a card owned here as a merge, and adds to it', () => {
    const { lines, summary } = reconcileImport([card(2, 'a', 2)], 'add', owned([['a', 4]]));
    expect(lines[0]).toMatchObject({
      status: 'merge',
      lotId: 'lot-a',
      lotQuantityBefore: 4,
      effectiveQuantity: 2,
      delta: 2,
    });
    expect(summary).toMatchObject({ new: 0, merge: 1, unchanged: 0, cardsAdded: 2 });
  });

  it('tells a foil from a nonfoil of the same printing', () => {
    const { lines } = reconcileImport(
      [card(2, 'a', 1), card(3, 'a', 1, 'foil')],
      'add',
      owned([['a', 4]]),
    );
    expect(lines.map((line) => line.status)).toEqual(['merge', 'new']);
  });

  it('counts a line that repeats an earlier one on the earlier one', () => {
    const { lines, summary } = reconcileImport(
      [card(2, 'a', 2), card(3, 'b', 1), card(4, 'a', 3), card(5, 'a', 1)],
      'add',
      owned([['a', 1]]),
    );
    expect(lines[0]).toMatchObject({ status: 'merge', effectiveQuantity: 6, delta: 6 });
    expect(lines[2]).toMatchObject({
      status: 'merge',
      combinedInto: 2,
      effectiveQuantity: null,
      delta: 0,
      lotId: 'lot-a',
    });
    expect(lines[3]).toMatchObject({ combinedInto: 2, delta: 0 });
    expect(summary).toMatchObject({
      lines: 4,
      new: 1,
      merge: 1,
      combined: 2,
      cardsAdded: 7,
      lotsChanged: 2,
    });
  });

  it('skips lines that did not resolve, and counts why', () => {
    const { lines, summary } = reconcileImport(
      [
        { lineNo: 2, lot: null, blocked: 'needs_printing' },
        { lineNo: 3, lot: null, blocked: 'problem' },
        card(4, 'a', 1),
      ],
      'add',
      owned([]),
    );
    expect(lines.map((line) => [line.status, line.delta, line.lotQuantityBefore])).toEqual([
      ['needs_printing', 0, null],
      ['problem', 0, null],
      ['new', 1, 0],
    ]);
    expect(summary).toMatchObject({ needsPrinting: 1, problem: 1, new: 1, delta: 1 });
  });

  it('will not take a lot past the most a lot holds, by one line or by several', () => {
    const full = reconcileImport([card(2, 'a', 1)], 'add', owned([['a', 100_000]]));
    expect(full.lines[0]).toMatchObject({
      status: 'problem',
      issue: 'lot_full',
      delta: 0,
      lotQuantityBefore: 100_000,
    });
    expect(full.lines[0]?.message).toBe('A lot holds at most 100000 cards; this would make 100001');
    expect(full.summary).toMatchObject({ problem: 1, delta: 0, lotsChanged: 0 });

    const together = reconcileImport(
      [card(2, 'b', 60_000), card(3, 'b', 60_000)],
      'add',
      owned([]),
    );
    expect(together.lines.map((line) => [line.status, line.issue])).toEqual([
      ['problem', 'lot_full'],
      ['problem', 'lot_full'],
    ]);
    // Exactly the most is allowed.
    expect(reconcileImport([card(2, 'c', 100_000)], 'add', owned([])).lines[0]).toMatchObject({
      status: 'new',
      delta: 100_000,
    });
  });

  it('counts every line in exactly one class', () => {
    const { summary } = reconcileImport(
      [
        card(2, 'a', 1),
        card(3, 'a', 1),
        card(4, 'b', 1),
        { lineNo: 5, lot: null, blocked: 'needs_printing' },
        { lineNo: 6, lot: null, blocked: 'problem' },
      ],
      'add',
      owned([['b', 2]]),
    );
    const { lines, new: fresh, merge, unchanged, combined, needsPrinting, problem } = summary;
    expect(fresh + merge + unchanged + combined + needsPrinting + problem).toBe(lines);
  });
});

describe('reconcileImport, setting quantities to match the file', () => {
  it('changes nothing for a card already owned in the file’s quantity', () => {
    const { lines, summary } = reconcileImport([card(2, 'a', 4)], 'set', owned([['a', 4]]));
    expect(lines[0]).toMatchObject({ status: 'merge', delta: 0, effectiveQuantity: 4 });
    expect(summary).toMatchObject({ merge: 0, unchanged: 1, delta: 0, lotsChanged: 0 });
  });

  it('adds what is missing and takes away what is over', () => {
    const { lines, summary } = reconcileImport(
      [card(2, 'a', 4), card(3, 'b', 1), card(4, 'c', 2)],
      'set',
      owned([
        ['a', 1],
        ['b', 3],
      ]),
    );
    expect(lines.map((line) => [line.status, line.delta])).toEqual([
      ['merge', 3],
      ['merge', -2],
      ['new', 2],
    ]);
    expect(summary).toMatchObject({
      merge: 2,
      new: 1,
      cardsAdded: 5,
      cardsRemoved: 2,
      delta: 3,
      lotsChanged: 3,
    });
  });

  it('sets to the total of the lines that name the same cards', () => {
    const { lines } = reconcileImport([card(2, 'a', 2), card(3, 'a', 2)], 'set', owned([['a', 1]]));
    expect(lines[0]).toMatchObject({ effectiveQuantity: 4, delta: 3 });
    expect(lines[1]).toMatchObject({ combinedInto: 2, delta: 0 });
  });

  it('is a no-op the second time: importing what was just imported changes nothing', () => {
    const file = [card(2, 'a', 2), card(3, 'b', 1), card(4, 'a', 1)];
    const first = reconcileImport(file, 'set', owned([]));
    expect(first.summary.delta).toBe(4);
    const after = owned([
      ['a', 3],
      ['b', 1],
    ]);
    const second = reconcileImport(file, 'set', after);
    expect(second.summary).toMatchObject({
      new: 0,
      merge: 0,
      unchanged: 2,
      combined: 1,
      delta: 0,
      lotsChanged: 0,
    });
  });

  it('will not take a lot below the cards in it that are individually identified', () => {
    const { lines, summary } = reconcileImport(
      [card(2, 'a', 1), card(3, 'a', 1)],
      'set',
      owned([['a', 4, 3]]),
    );
    expect(lines[0]).toMatchObject({
      status: 'problem',
      issue: 'identified_copies',
      delta: 0,
      lotId: 'lot-a',
      lotQuantityBefore: 4,
    });
    expect(lines[0]?.message).toContain('3 of these are individually identified');
    expect(lines[1]?.status).toBe('problem');
    expect(summary).toMatchObject({ problem: 2, delta: 0, lotsChanged: 0 });
    // Down to exactly the identified copies is allowed.
    expect(reconcileImport([card(2, 'a', 3)], 'set', owned([['a', 4, 3]])).lines[0]).toMatchObject({
      status: 'merge',
      delta: -1,
    });
  });
});

describe('reconcileImport, with a place for each line', () => {
  it('keeps two lines of the same card in different places apart', () => {
    const { lines, summary } = reconcileImport(
      [card(2, 'a', 2, undefined, 'binder'), card(3, 'a', 1, undefined, 'box')],
      'add',
      owned([]),
    );
    expect(lines.map((line) => [line.status, line.combinedInto, line.delta])).toEqual([
      ['new', null, 2],
      ['new', null, 1],
    ]);
    expect(summary).toMatchObject({ new: 2, combined: 0, cardsAdded: 3, lotsChanged: 2 });
  });

  it('still combines lines of the same card in the same place', () => {
    const { lines, summary } = reconcileImport(
      [card(2, 'a', 2, undefined, 'binder'), card(3, 'a', 1, undefined, 'binder')],
      'add',
      owned([]),
    );
    expect(lines.map((line) => [line.combinedInto, line.delta])).toEqual([
      [null, 3],
      [2, 0],
    ]);
    expect(summary).toMatchObject({ new: 1, combined: 1, cardsAdded: 3 });
  });

  it('does not combine a line with a place and one with none', () => {
    const { summary } = reconcileImport(
      [card(2, 'a', 1, undefined, 'binder'), card(3, 'a', 1)],
      'add',
      owned([]),
    );
    expect(summary).toMatchObject({ new: 2, combined: 0 });
  });

  it('finds what is owned in the line’s own place, and nowhere else', () => {
    const { lines } = reconcileImport(
      [card(2, 'a', 2, undefined, 'binder'), card(3, 'a', 2, undefined, 'box')],
      'add',
      owned([['a', 5]], 'binder'),
    );
    expect(lines[0]).toMatchObject({ status: 'merge', lotId: 'lot-a', lotQuantityBefore: 5 });
    expect(lines[1]).toMatchObject({ status: 'new', lotId: null, lotQuantityBefore: 0 });
  });

  it('sets each place to what the file says of it', () => {
    const existing = new Map([...owned([['a', 4]], 'binder'), ...owned([['a', 1]], 'box')]);
    const { lines, summary } = reconcileImport(
      [card(2, 'a', 4, undefined, 'binder'), card(3, 'a', 3, undefined, 'box')],
      'set',
      existing,
    );
    expect(lines.map((line) => [line.status, line.delta])).toEqual([
      ['merge', 0],
      ['merge', 2],
    ]);
    expect(summary).toMatchObject({ unchanged: 1, merge: 1, cardsAdded: 2, lotsChanged: 1 });
  });
});
