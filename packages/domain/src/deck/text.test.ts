import { describe, expect, it } from 'vitest';
import { formatDeckList, parseDeckList, pickDeckPrinting, type DeckListLine } from './text.js';

const brief = (lines: readonly DeckListLine[]) =>
  lines.map((line) => `${line.zone} ${line.quantity} ${line.name}`);

describe('parseDeckList', () => {
  it('reads quantities and names, with the sideboard under its heading', () => {
    const parsed = parseDeckList(
      '4 Force of Will\n4x Delver of Secrets\n\nSideboard\n2 Null Rod\n1 Stony Silence',
    );
    expect(brief(parsed.lines)).toEqual([
      'main 4 Force of Will',
      'main 4 Delver of Secrets',
      'side 2 Null Rod',
      'side 1 Stony Silence',
    ]);
    expect(parsed.problems).toEqual([]);
    expect(parsed.ignored).toBe(0);
  });

  it('starts the sideboard at the blank line of a list with no headings and two groups', () => {
    const parsed = parseDeckList('4 Force of Will\n4 Dandân\n\n\n2 Null Rod\n1 Stony Silence\n');
    expect(brief(parsed.lines)).toEqual([
      'main 4 Force of Will',
      'main 4 Dandân',
      'side 2 Null Rod',
      'side 1 Stony Silence',
    ]);
  });

  it('takes blank lines as breaks between groups in a list that has a Sideboard heading', () => {
    const grouped = parseDeckList(
      '4 Dandân\n\n4 Force of Will\n\n4 Fire // Ice\n\nSideboard\n2 Null Rod\n\n1 Stony Silence',
    );
    expect(brief(grouped.lines)).toEqual([
      'main 4 Dandân',
      'main 4 Force of Will',
      'main 4 Fire // Ice',
      'side 2 Null Rod',
      'side 1 Stony Silence',
    ]);
    const commented = parseDeckList(
      '// Creatures\n4 Dandân\n\n// Spells\n4 Force of Will\n\nSideboard\n2 Null Rod',
    );
    expect(brief(commented.lines)).toEqual([
      'main 4 Dandân',
      'main 4 Force of Will',
      'side 2 Null Rod',
    ]);
  });

  it('takes blank lines as breaks between groups when sideboard lines are marked SB:', () => {
    const parsed = parseDeckList('4 Dandân\n\n4 Force of Will\n\nSB: 2 Null Rod');
    expect(brief(parsed.lines)).toEqual([
      'main 4 Dandân',
      'main 4 Force of Will',
      'side 2 Null Rod',
    ]);
  });

  it('does not guess a sideboard in a list of several groups with no heading', () => {
    const parsed = parseDeckList('4 Dandân\n\n4 Force of Will\n\n4 Fire // Ice');
    expect(parsed.lines.map((line) => line.zone)).toEqual(['main', 'main', 'main']);
    const commented = parseDeckList(
      '// Creatures\n4 Dandân\n\n// Spells\n4 Force of Will\n\n// Lands\n4 Fire // Ice',
    );
    expect(commented.lines.map((line) => line.zone)).toEqual(['main', 'main', 'main']);
  });

  it('does not start the sideboard at a blank line before any main-deck card', () => {
    expect(brief(parseDeckList('\n\n4 Force of Will').lines)).toEqual(['main 4 Force of Will']);
  });

  it('reads the headings the tools write: with a colon, as a comment, with a count', () => {
    for (const heading of ['SIDEBOARD:', '// Sideboard', 'Sideboard (15)', 'sb', 'Side:']) {
      expect(
        brief(parseDeckList(`4 Force of Will\n${heading}\n2 Null Rod`).lines),
        heading,
      ).toEqual(['main 4 Force of Will', 'side 2 Null Rod']);
    }
  });

  it('reads an Arena export: About, the deck’s name, Deck, Sideboard', () => {
    const parsed = parseDeckList(
      'About\nName Izzet Delver\n\nDeck\n4 Delver of Secrets (ISD) 51\n4 Fire // Ice\n\nSideboard\n2 Null Rod (WTH) 154',
    );
    expect(brief(parsed.lines)).toEqual([
      'main 4 Delver of Secrets',
      'main 4 Fire // Ice',
      'side 2 Null Rod',
    ]);
    expect(parsed.lines[0]).toMatchObject({ setCode: 'ISD', collectorNumber: '51', lineNo: 5 });
    expect(parsed.ignored).toBe(1);
    expect(parsed.problems).toEqual([]);
  });

  it('goes back to the main deck at a main-deck heading', () => {
    const parsed = parseDeckList('Sideboard\n2 Null Rod\nDeck\n4 Force of Will');
    expect(brief(parsed.lines)).toEqual(['side 2 Null Rod', 'main 4 Force of Will']);
  });

  it('puts a line that begins SB: in the sideboard, wherever it is', () => {
    const parsed = parseDeckList('4 Force of Will\nSB: 2 Null Rod\nsb: Stony Silence\n4 Dandân');
    expect(brief(parsed.lines)).toEqual([
      'main 4 Force of Will',
      'side 2 Null Rod',
      'side 1 Stony Silence',
      'main 4 Dandân',
    ]);
  });

  it('puts a commander in the main deck and a companion in the sideboard', () => {
    const parsed = parseDeckList(
      'Commander\n1 Oko, Thief of Crowns\n\nDeck\n4 Dandân\nCompanion\n1 Séance',
    );
    expect(brief(parsed.lines)).toEqual([
      'main 1 Oko, Thief of Crowns',
      'main 4 Dandân',
      'side 1 Séance',
    ]);
  });

  it('ends a companion or commander section at the next blank line', () => {
    const companion = parseDeckList('Companion\n1 Séance\n\n4 Dandân\n4 Force of Will');
    expect(brief(companion.lines)).toEqual([
      'side 1 Séance',
      'main 4 Dandân',
      'main 4 Force of Will',
    ]);
    // A blank line straight after the heading does not end it.
    const spaced = parseDeckList(
      'Companion\n\n1 Séance\n\nDeck\n4 Dandân\n\nSideboard\n2 Null Rod',
    );
    expect(brief(spaced.lines)).toEqual(['side 1 Séance', 'main 4 Dandân', 'side 2 Null Rod']);
  });

  it('leaves out a maybeboard, and says how many lines that was', () => {
    const parsed = parseDeckList('4 Force of Will\nMaybeboard\n2 Null Rod\n1 Stony Silence');
    expect(brief(parsed.lines)).toEqual(['main 4 Force of Will']);
    expect(parsed.ignored).toBe(2);
  });

  it('reads a line with no quantity as one copy', () => {
    expect(brief(parseDeckList('Force of Will\n3 Null Rod').lines)).toEqual([
      'main 1 Force of Will',
      'main 3 Null Rod',
    ]);
  });

  it('reads the printing, a finish mark and tags off the end of a line', () => {
    const [line] = parseDeckList('4 Force of Will (ALL) 28 *F* #Counters #!Free').lines;
    expect(line).toMatchObject({
      quantity: 4,
      name: 'Force of Will',
      setCode: 'ALL',
      collectorNumber: '28',
      wholeName: 'Force of Will (ALL) 28',
    });
    expect(parseDeckList('4 Force of Will').lines[0]?.wholeName).toBeNull();
  });

  it('skips comments and reports what it cannot read', () => {
    const parsed = parseDeckList('// my list\n# notes\n4 Force of Will\n0 Null Rod\n1000 Dandân');
    expect(brief(parsed.lines)).toEqual(['main 4 Force of Will']);
    expect(parsed.problems.map((problem) => [problem.lineNo, problem.text])).toEqual([
      [4, '0 Null Rod'],
      [5, '1000 Dandân'],
    ]);
  });

  it('reads CRLF line ends, a byte-order mark and runs of white space', () => {
    const parsed = parseDeckList('\uFEFF4   Force  of Will\r\n\r\nSideboard\r\n2\tNull Rod\r\n');
    expect(brief(parsed.lines)).toEqual(['main 4 Force of Will', 'side 2 Null Rod']);
  });

  it('does not try to read a line too long to be a card', () => {
    const parsed = parseDeckList(`4 ${'x'.repeat(5000)}\n4 Force of Will`);
    expect(brief(parsed.lines)).toEqual(['main 4 Force of Will']);
    expect(parsed.problems).toHaveLength(1);
    expect(parsed.problems[0]?.text.length).toBe(400);
  });

  it('finds nothing in nothing', () => {
    expect(parseDeckList('')).toEqual({ lines: [], problems: [], ignored: 0 });
    expect(parseDeckList(' \n\n ')).toEqual({ lines: [], problems: [], ignored: 0 });
  });
});

describe('pickDeckPrinting', () => {
  const printings = [
    { printingId: 'all-28', setCode: 'all', collectorNumber: '28' },
    { printingId: 'ema-49', setCode: 'ema', collectorNumber: '49' },
    { printingId: '2xm-51', setCode: '2xm', collectorNumber: '51' },
    { printingId: '2xm-344', setCode: '2xm', collectorNumber: '344' },
  ];
  const pick = (setCode: string, collectorNumber = '') =>
    pickDeckPrinting({ setCode, collectorNumber }, printings);

  it('finds a printing by set and collector number, whatever the case or leading zeros', () => {
    expect(pick('ALL', '28')).toBe('all-28');
    expect(pick('all', '028')).toBe('all-28');
    expect(pick('2XM', '344')).toBe('2xm-344');
  });

  it('finds a printing by set alone only when the card has one printing in it', () => {
    expect(pick('EMA')).toBe('ema-49');
    expect(pick('2XM')).toBeNull();
  });

  it('never guesses: no set, an unknown set or an unknown number is any printing', () => {
    expect(pick('')).toBeNull();
    expect(pick('MMQ', '61')).toBeNull();
    expect(pick('ALL', '29')).toBeNull();
  });
});

describe('formatDeckList', () => {
  it('writes the main deck by name, then the sideboard under its heading', () => {
    expect(
      formatDeckList([
        { zone: 'side', quantity: 2, name: 'Null Rod', setCode: 'wth', collectorNumber: '154' },
        { zone: 'main', quantity: 4, name: 'Force of Will', setCode: 'all', collectorNumber: '28' },
        { zone: 'main', quantity: 4, name: 'Dandân' },
        { zone: 'main', quantity: 3, name: 'Fire // Ice', setCode: null },
      ]),
    ).toBe('4 Dandân\n3 Fire // Ice\n4 Force of Will (ALL) 28\n\nSideboard\n2 Null Rod (WTH) 154');
  });

  it('writes no sideboard heading for a deck without one, and nothing for an empty deck', () => {
    expect(formatDeckList([{ zone: 'main', quantity: 1, name: 'Black Lotus' }])).toBe(
      '1 Black Lotus',
    );
    expect(formatDeckList([])).toBe('');
  });

  it('writes what parseDeckList reads back as the same list', () => {
    const cards = [
      {
        zone: 'main' as const,
        quantity: 4,
        name: 'Force of Will',
        setCode: 'all',
        collectorNumber: '28',
      },
      { zone: 'main' as const, quantity: 4, name: 'Delver of Secrets // Insectile Aberration' },
      {
        zone: 'main' as const,
        quantity: 2,
        name: 'Liliana, Dreadhorde General',
        setCode: 'war',
        collectorNumber: '97★',
      },
      {
        zone: 'main' as const,
        quantity: 1,
        name: 'Force of Vigor',
        setCode: 'plst',
        collectorNumber: 'MH1-164',
      },
      { zone: 'side' as const, quantity: 3, name: 'Lim-Dûl’s Vault' },
      {
        zone: 'side' as const,
        quantity: 1,
        name: 'Null Rod',
        setCode: 'wth',
        collectorNumber: '154',
      },
    ];
    const parsed = parseDeckList(formatDeckList(cards));
    expect(parsed.problems).toEqual([]);
    const key = (card: { zone: string; quantity: number; name: string }) =>
      `${card.zone}|${card.quantity}|${card.name}`;
    expect(parsed.lines.map(key).sort()).toEqual(cards.map(key).sort());
    expect(
      parsed.lines.map((line) => [line.setCode.toLowerCase(), line.collectorNumber]).sort(),
    ).toEqual(cards.map((card) => [card.setCode ?? '', card.collectorNumber ?? '']).sort());
  });

  it('writes a sideboard-only list that reads back as a sideboard', () => {
    const text = formatDeckList([{ zone: 'side', quantity: 2, name: 'Null Rod' }]);
    expect(parseDeckList(text).lines.map((line) => line.zone)).toEqual(['side']);
  });
});
