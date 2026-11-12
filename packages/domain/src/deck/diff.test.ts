import { describe, expect, it } from 'vitest';
import { changedRows, diffDeckLists, type DeckDiffRow } from './diff.js';
import { countZone, mergeEntries, type DeckEntry, type DeckZone } from './list.js';

// Real cards and printings from the catalog sample.
const FORCE_OF_WILL = '956381ba-6d37-4a8a-846c-bad79222dbee';
const NULL_ROD = '2f83ca86-e23d-40f7-8085-6928d8cfef9b';
const STONY_SILENCE = '12c63a45-7eb2-4262-b571-3358182f5610';
const DELVER = 'edd531b9-f615-4399-8c8c-1c5e18c4acbf';
const ALLIANCES = 'aaaaaaaa-0000-4000-8000-000000000028';
const ETERNAL_MASTERS = 'bbbbbbbb-0000-4000-8000-000000000049';

const entry = (
  zone: DeckZone,
  oracleId: string,
  quantity: number,
  printingId: string | null = null,
): DeckEntry => ({ zone, oracleId, quantity, printingId });

const rowFor = (rows: readonly DeckDiffRow[], zone: DeckZone, oracleId: string) => {
  const row = rows.find((candidate) => candidate.zone === zone && candidate.oracleId === oracleId);
  if (!row) throw new Error(`no row for ${zone} ${oracleId}`);
  return row;
};

describe('diffDeckLists', () => {
  it('finds two lists with the same rows identical, whatever order they are in', () => {
    const a = [entry('main', FORCE_OF_WILL, 4, ALLIANCES), entry('side', NULL_ROD, 2)];
    const b = [entry('side', NULL_ROD, 2), entry('main', FORCE_OF_WILL, 4, ALLIANCES)];
    const diff = diffDeckLists(a, b);
    expect(diff.identical).toBe(true);
    expect(changedRows(diff)).toEqual([]);
    expect(diff.rows.map((row) => row.kind)).toEqual(['same', 'same']);
    expect(diff.summary).toEqual({
      main: { from: 4, to: 4, added: 0, removed: 0, printingChanges: 0 },
      side: { from: 2, to: 2, added: 0, removed: 0, printingChanges: 0 },
    });
  });

  it('finds two empty lists identical', () => {
    expect(diffDeckLists([], [])).toEqual({
      rows: [],
      summary: {
        main: { from: 0, to: 0, added: 0, removed: 0, printingChanges: 0 },
        side: { from: 0, to: 0, added: 0, removed: 0, printingChanges: 0 },
      },
      identical: true,
    });
  });

  it('reports a card added, a card removed and a quantity changed', () => {
    const from = [entry('main', FORCE_OF_WILL, 4), entry('main', DELVER, 3)];
    const to = [entry('main', FORCE_OF_WILL, 3), entry('main', NULL_ROD, 2)];
    const diff = diffDeckLists(from, to);
    expect(diff.identical).toBe(false);
    expect(rowFor(diff.rows, 'main', FORCE_OF_WILL)).toMatchObject({
      kind: 'changed',
      from: 4,
      to: 3,
      delta: -1,
      printingChanged: false,
    });
    expect(rowFor(diff.rows, 'main', DELVER)).toMatchObject({
      kind: 'removed',
      from: 3,
      to: 0,
      delta: -3,
      toPrintings: [],
    });
    expect(rowFor(diff.rows, 'main', NULL_ROD)).toMatchObject({
      kind: 'added',
      from: 0,
      to: 2,
      delta: 2,
      fromPrintings: [],
    });
    expect(diff.summary.main).toEqual({ from: 7, to: 5, added: 2, removed: 4, printingChanges: 0 });
  });

  it('reports a printing-only change, which changes no count', () => {
    const from = [entry('main', FORCE_OF_WILL, 4, ALLIANCES)];
    const to = [entry('main', FORCE_OF_WILL, 4, ETERNAL_MASTERS)];
    const diff = diffDeckLists(from, to);
    expect(diff.identical).toBe(false);
    expect(diff.rows).toEqual([
      {
        zone: 'main',
        oracleId: FORCE_OF_WILL,
        from: 4,
        to: 4,
        delta: 0,
        kind: 'printing',
        fromPrintings: [{ printingId: ALLIANCES, quantity: 4 }],
        toPrintings: [{ printingId: ETERNAL_MASTERS, quantity: 4 }],
        printingChanged: true,
      },
    ]);
    expect(diff.summary.main).toEqual({ from: 4, to: 4, added: 0, removed: 0, printingChanges: 1 });
  });

  it('treats choosing a printing, and going back to any printing, as printing changes', () => {
    const any = [entry('main', FORCE_OF_WILL, 4)];
    const chosen = [entry('main', FORCE_OF_WILL, 4, ALLIANCES)];
    expect(diffDeckLists(any, chosen).rows[0]).toMatchObject({
      kind: 'printing',
      fromPrintings: [{ printingId: null, quantity: 4 }],
      toPrintings: [{ printingId: ALLIANCES, quantity: 4 }],
    });
    expect(diffDeckLists(chosen, any).rows[0]).toMatchObject({ kind: 'printing' });
  });

  it('says so when a quantity and a printing change together', () => {
    const from = [entry('main', FORCE_OF_WILL, 4, ALLIANCES)];
    const to = [entry('main', FORCE_OF_WILL, 3, ETERNAL_MASTERS)];
    const diff = diffDeckLists(from, to);
    expect(diff.rows[0]).toMatchObject({ kind: 'changed', delta: -1, printingChanged: true });
    expect(diff.summary.main.printingChanges).toBe(1);
  });

  it('does not call fewer copies of the same printing a printing change', () => {
    const from = [entry('main', FORCE_OF_WILL, 4, ALLIANCES)];
    const to = [entry('main', FORCE_OF_WILL, 2, ALLIANCES)];
    expect(diffDeckLists(from, to).rows[0]).toMatchObject({
      kind: 'changed',
      printingChanged: false,
    });
  });

  it('keeps the main deck and the sideboard apart: a move is a removal and an addition', () => {
    const from = [entry('main', NULL_ROD, 2), entry('side', STONY_SILENCE, 2)];
    const to = [entry('side', NULL_ROD, 2), entry('side', STONY_SILENCE, 2)];
    const diff = diffDeckLists(from, to);
    expect(rowFor(diff.rows, 'main', NULL_ROD)).toMatchObject({ kind: 'removed', delta: -2 });
    expect(rowFor(diff.rows, 'side', NULL_ROD)).toMatchObject({ kind: 'added', delta: 2 });
    expect(rowFor(diff.rows, 'side', STONY_SILENCE)).toMatchObject({ kind: 'same' });
    expect(diff.summary).toEqual({
      main: { from: 2, to: 0, added: 0, removed: 2, printingChanges: 0 },
      side: { from: 2, to: 4, added: 2, removed: 0, printingChanges: 0 },
    });
  });

  it('is its own mirror image when the two lists are swapped', () => {
    const a = [
      entry('main', FORCE_OF_WILL, 4, ALLIANCES),
      entry('main', DELVER, 4),
      entry('side', NULL_ROD, 2),
    ];
    const b = [
      entry('main', FORCE_OF_WILL, 4, ETERNAL_MASTERS),
      entry('main', DELVER, 2),
      entry('side', STONY_SILENCE, 3),
    ];
    const forward = diffDeckLists(a, b);
    const backward = diffDeckLists(b, a);
    const mirrored = { added: 'removed', removed: 'added' } as Record<string, string>;
    expect(
      backward.rows.map((row) => ({
        zone: row.zone,
        oracleId: row.oracleId,
        from: row.to,
        to: row.from,
        delta: 0 - row.delta,
        kind: mirrored[row.kind] ?? row.kind,
        fromPrintings: row.toPrintings,
        toPrintings: row.fromPrintings,
        printingChanged: row.printingChanged,
      })),
    ).toEqual(forward.rows);
    for (const zone of ['main', 'side'] as const) {
      expect(backward.summary[zone]).toEqual({
        from: forward.summary[zone].to,
        to: forward.summary[zone].from,
        added: forward.summary[zone].removed,
        removed: forward.summary[zone].added,
        printingChanges: forward.summary[zone].printingChanges,
      });
    }
  });

  it('adds up one card held in two printings, and sees the split change', () => {
    const from = [
      entry('main', FORCE_OF_WILL, 2, ALLIANCES),
      entry('main', FORCE_OF_WILL, 2, ETERNAL_MASTERS),
    ];
    const to = [entry('main', FORCE_OF_WILL, 4, ALLIANCES)];
    const diff = diffDeckLists(from, to);
    expect(diff.rows).toHaveLength(1);
    expect(diff.rows[0]).toMatchObject({ from: 4, to: 4, kind: 'printing', printingChanged: true });
    // The same split on both sides is no change.
    expect(diffDeckLists(from, [...from].reverse()).identical).toBe(true);
    // Three and one is not two and two.
    const uneven = [
      entry('main', FORCE_OF_WILL, 3, ALLIANCES),
      entry('main', FORCE_OF_WILL, 1, ETERNAL_MASTERS),
    ];
    expect(diffDeckLists(from, uneven).rows[0]).toMatchObject({ kind: 'printing' });
  });

  it('accounts for every copy: each zone’s counts differ by what was added and removed', () => {
    const from = [
      entry('main', FORCE_OF_WILL, 4),
      entry('main', DELVER, 4),
      entry('side', NULL_ROD, 3),
    ];
    const to = [
      entry('main', FORCE_OF_WILL, 1),
      entry('main', STONY_SILENCE, 2),
      entry('side', NULL_ROD, 4),
      entry('side', DELVER, 1),
    ];
    const diff = diffDeckLists(from, to);
    for (const zone of ['main', 'side'] as const) {
      const summary = diff.summary[zone];
      expect(summary.from).toBe(countZone(from, zone));
      expect(summary.to).toBe(countZone(to, zone));
      expect(summary.to - summary.from).toBe(summary.added - summary.removed);
      const rows = diff.rows.filter((row) => row.zone === zone);
      expect(rows.reduce((sum, row) => sum + row.delta, 0)).toBe(summary.to - summary.from);
    }
  });
});

describe('mergeEntries', () => {
  it('adds together rows for the same card, zone and printing, and no others', () => {
    expect(
      mergeEntries([
        entry('main', FORCE_OF_WILL, 2, ALLIANCES),
        entry('main', FORCE_OF_WILL, 1, ALLIANCES),
        entry('main', FORCE_OF_WILL, 1),
        entry('side', FORCE_OF_WILL, 1, ALLIANCES),
      ]),
    ).toEqual([
      entry('main', FORCE_OF_WILL, 3, ALLIANCES),
      entry('main', FORCE_OF_WILL, 1),
      entry('side', FORCE_OF_WILL, 1, ALLIANCES),
    ]);
  });
});
