import { describe, expect, it } from 'vitest';
import { parseCsv } from './csv.js';
import {
  foldLocationName,
  LOCATION_NAME_MAX,
  MAX_IMPORT_LINES,
  parseImport,
  type ParsedLine,
} from './parse.js';

const MANABOX_HEADER =
  'Binder Name,Binder Type,Name,Set code,Set name,Collector number,Foil,Rarity,Quantity,ManaBox ID,Scryfall ID,Purchase price,Misprint,Altered,Signed,Condition,Language,Proxy,Purchase price currency,Added';
const MOXFIELD_HEADER =
  '"Count","Tradelist Count","Name","Edition","Condition","Language","Foil","Tags","Last Modified","Collector Number","Alter","Proxy","Purchase Price"';

function lines(text: string, format: Parameters<typeof parseImport>[1] = 'auto'): ParsedLine[] {
  const outcome = parseImport(text, format);
  if (!outcome.ok) throw new Error(`did not parse: ${outcome.reason}`);
  return [...outcome.lines];
}

describe('parseCsv', () => {
  it('splits records and fields', () => {
    expect(parseCsv('a,b,c\n1,2,3\n').map((record) => record.fields)).toEqual([
      ['a', 'b', 'c'],
      ['1', '2', '3'],
    ]);
  });

  it('keeps commas and doubled quotes that are inside quotes', () => {
    const records = parseCsv('name,note\n"Oko, Thief of Crowns","said ""hi"", then left"\nx,y');
    expect(records.map((record) => record.fields)).toEqual([
      ['name', 'note'],
      ['Oko, Thief of Crowns', 'said "hi", then left'],
      ['x', 'y'],
    ]);
  });

  it('numbers each record by its line, blank lines counted, and keeps its text', () => {
    const records = parseCsv('h\n"a, b",c\n\nlast');
    expect(records.map((record) => record.line)).toEqual([1, 2, 4]);
    expect(records[1]?.text).toBe('"a, b",c');
  });

  it('reads LF, CRLF and CR line ends, and a file with no final line end', () => {
    for (const end of ['\n', '\r\n', '\r']) {
      expect(parseCsv(`a,b${end}1,2`).map((record) => record.fields)).toEqual([
        ['a', 'b'],
        ['1', '2'],
      ]);
    }
  });

  it('leaves out lines with nothing on them, and keeps empty fields', () => {
    expect(parseCsv('a,,c\n\n  \n,,\n').map((record) => record.fields)).toEqual([
      ['a', '', 'c'],
      ['', '', ''],
    ]);
  });

  it('does not let a quote that is never closed swallow the lines after it', () => {
    const records = parseCsv('h1,h2\n"Sol Ring,C21\nNull Rod,WTH\n"Oko, Thief",ELD\n');
    expect(records.map((record) => [record.line, record.malformed, record.fields])).toEqual([
      [1, false, ['h1', 'h2']],
      [2, true, ['"Sol Ring,C21']],
      [3, false, ['Null Rod', 'WTH']],
      [4, false, ['Oko, Thief', 'ELD']],
    ]);
    // The stray quote is not closed by a quoted field further down either.
    expect(
      parseCsv('"Sol Ring,C21\nNull Rod,WTH\n"Oko, Thief",ELD').map((record) => record.malformed),
    ).toEqual([true, false, false]);
    // A quote left open on the last line, with nothing after it.
    expect(parseCsv('a,b\n"c').map((record) => [record.line, record.malformed])).toEqual([
      [1, false],
      [2, true],
    ]);
  });

  it('treats a quote in the middle of a field as a character', () => {
    expect(parseCsv('5" tall,x').map((record) => record.fields)).toEqual([['5" tall', 'x']]);
  });
});

describe('ManaBox CSV', () => {
  const file = [
    MANABOX_HEADER,
    'Legacy,binder,Force of Will,ALL,Alliances,28,normal,uncommon,2,41037,9A879B60-4381-447D-8A5A-8E0B6A1D49CA,67.40,false,false,false,near_mint,en,false,USD,2026-01-04T18:04:11.250Z',
    'Legacy,binder,"Oko, Thief of Crowns",ELD,Throne of Eldraine,197,foil,mythic,1,41074,3462a3d0-5552-49fa-9eb7-100960c55891,7.05,false,true,false,light_played,ja,true,USD,2026-01-05T18:04:11.250Z',
  ].join('\n');

  it('is recognised by its headings, and its columns found by name', () => {
    const outcome = parseImport(file);
    expect(outcome).toMatchObject({ ok: true, format: 'manabox' });
    const [first, second] = lines(file);
    expect(first).toMatchObject({
      lineNo: 2,
      name: 'Force of Will',
      setCode: 'ALL',
      collectorNumber: '28',
      scryfallId: '9a879b60-4381-447d-8a5a-8e0b6a1d49ca',
      quantity: '2',
      finish: 'normal',
      condition: 'near_mint',
      language: 'en',
      proxy: false,
      unreadable: false,
    });
    expect(second).toMatchObject({
      lineNo: 3,
      name: 'Oko, Thief of Crowns',
      finish: 'foil',
      condition: 'light_played',
      language: 'ja',
      proxy: true,
    });
  });

  it('keeps the columns nothing reads yet, by their heading', () => {
    const [, second] = lines(file);
    expect(second?.extra).toMatchObject({ Altered: 'true', 'Purchase price': '7.05' });
    // The binder is read, so it is not left over.
    expect(second?.extra).not.toHaveProperty('Binder Name');
  });

  it('reads the binder a card is in as its location', () => {
    expect(lines(file).map((line) => [line.location, line.locationType])).toEqual([
      ['Legacy', 'binder'],
      ['Legacy', 'binder'],
    ]);
  });

  it('trims the binder name, and leaves a blank one as no location', () => {
    const padded = [
      MANABOX_HEADER,
      '  Trade binder  ,binder,Null Rod,WTH,W,154,normal,rare,1,1,,,,,,,,,,',
      '   ,binder,Sol Ring,C21,C,263,normal,rare,1,2,,,,,,,,,,',
      ',,Mana Crypt,EMA,E,225,normal,mythic,1,3,,,,,,,,,,',
    ].join('\n');
    expect(lines(padded).map((line) => line.location)).toEqual(['Trade binder', '', '']);
  });

  it('cuts a binder name to the longest a location may have', () => {
    const long = `${'x'.repeat(100)} y`;
    const file = `${MANABOX_HEADER}\n${long},binder,Null Rod,WTH,W,154,normal,rare,1,1,,,,,,,,,,`;
    expect(lines(file)[0]?.location).toBe('x'.repeat(LOCATION_NAME_MAX));
  });

  it('has no location when the export has no binder column', () => {
    const older = 'Quantity,Name,Set code,Collector number\n3,Null Rod,WTH,154';
    expect(lines(older)[0]).toMatchObject({ location: '', locationType: '' });
  });

  it('reads the older and shorter headings too, in any order', () => {
    const older =
      'Quantity,Name,Set code,Collector number,Foil,Condition,Language\n3,Null Rod,WTH,154,normal,excellent,en';
    expect(parseImport(older)).toMatchObject({ ok: true, format: 'manabox' });
    expect(lines(older)[0]).toMatchObject({
      name: 'Null Rod',
      quantity: '3',
      setCode: 'WTH',
      scryfallId: '',
      proxy: false,
    });
  });

  it('marks a line with an unclosed quote unreadable, and reads the lines after it', () => {
    const broken = [
      'Name,Set code,Collector number,Foil,Quantity',
      '"Sol Ring,C21,263,normal,1',
      'Null Rod,WTH,154,normal,3',
    ].join('\n');
    expect(
      lines(broken).map((line) => [line.lineNo, line.unreadable, line.name, line.quantity]),
    ).toEqual([
      [2, true, '"Sol Ring,C21,263,normal,1', ''],
      [3, false, 'Null Rod', '3'],
    ]);
  });

  it('keeps the line as it was in the file', () => {
    expect(lines(file)[1]?.text).toContain('"Oko, Thief of Crowns",ELD');
  });
});

describe('Moxfield CSV', () => {
  const file = [
    MOXFIELD_HEADER,
    '"2","2","Force of Will","all","Near Mint","English","","","2026-02-02 03:43:11.113000","28","False","False",""',
    '"1","0","Fire // Ice","mh2","Good (Lightly Played)","Japanese","etched","cube,edh","2026-02-03 03:43:12.113000","290","True","True","0.27"',
  ].join('\r\n');

  it('is recognised by its headings', () => {
    expect(parseImport(file)).toMatchObject({ ok: true, format: 'moxfield' });
    const [first, second] = lines(file);
    expect(first).toMatchObject({
      lineNo: 2,
      name: 'Force of Will',
      setCode: 'all',
      collectorNumber: '28',
      quantity: '2',
      finish: '',
      condition: 'Near Mint',
      language: 'English',
      proxy: false,
    });
    expect(second).toMatchObject({
      name: 'Fire // Ice',
      finish: 'etched',
      condition: 'Good (Lightly Played)',
      proxy: true,
      extra: { Tags: 'cube,edh', Alter: 'True', 'Tradelist Count': '0' },
    });
  });

  it('names no location: its tags are labels, not places', () => {
    expect(lines(file).map((line) => line.location)).toEqual(['', '']);
  });
});

describe('foldLocationName', () => {
  it('ignores case and the white space around a name', () => {
    expect(foldLocationName('  Legacy Staples ')).toBe(foldLocationName('legacy staples'));
    expect(foldLocationName('Trade binder')).not.toBe(foldLocationName('Trade  binder'));
  });
});

describe('card list', () => {
  it('names no location', () => {
    expect(lines('4 Brainstorm').map((line) => line.location)).toEqual(['']);
  });

  it('reads a quantity and a name, with or without a printing', () => {
    expect(lines('4 Brainstorm\n4x Ponder\n2 Force of Will (EMA) 49\n1 Null Rod (WTH)')).toEqual([
      expect.objectContaining({ lineNo: 1, quantity: '4', name: 'Brainstorm', setCode: '' }),
      expect.objectContaining({ lineNo: 2, quantity: '4', name: 'Ponder' }),
      expect.objectContaining({
        lineNo: 3,
        quantity: '2',
        name: 'Force of Will',
        setCode: 'EMA',
        collectorNumber: '49',
      }),
      expect.objectContaining({ lineNo: 4, name: 'Null Rod', setCode: 'WTH', collectorNumber: '' }),
    ]);
  });

  it('reads Moxfield’s foil and etched marks, and drops its tags', () => {
    const [foil, etched, tagged] = lines(
      '2 Force of Will (EMA) 49 *F*\n1 Fire / Ice (MH2) 290 *E*\n2 Stony Silence (MM3) 25 #Sideboard #!Hate',
    );
    expect(foil).toMatchObject({ name: 'Force of Will', finish: 'foil', collectorNumber: '49' });
    expect(etched).toMatchObject({ name: 'Fire / Ice', finish: 'etched' });
    expect(tagged).toMatchObject({ name: 'Stony Silence', setCode: 'MM3', collectorNumber: '25' });
  });

  it('keeps collector numbers that are not numbers', () => {
    expect(
      lines('1 Liliana, Dreadhorde General (WAR) 97★\n1 Force of Vigor (PLST) MH1-164'),
    ).toEqual([
      expect.objectContaining({ name: 'Liliana, Dreadhorde General', collectorNumber: '97★' }),
      expect.objectContaining({ setCode: 'PLST', collectorNumber: 'MH1-164' }),
    ]);
  });

  it('keeps brackets that are part of a name', () => {
    expect(lines('1 Erase (Not the Urza’s Legacy One) (UNH) 10')[0]).toMatchObject({
      name: 'Erase (Not the Urza’s Legacy One)',
      setCode: 'UNH',
    });
  });

  it('skips headings, comments and blank lines, and keeps the file’s line numbers', () => {
    const list = [
      'About',
      'Name Bant Beanstalk',
      '',
      'Deck',
      '4 Brainstorm',
      '// counters',
      '4 Force of Will',
      '',
      'SIDEBOARD:',
      'SB: 2 Null Rod',
    ].join('\n');
    expect(lines(list).map((line) => [line.lineNo, line.quantity, line.name])).toEqual([
      [5, '4', 'Brainstorm'],
      [7, '4', 'Force of Will'],
      [10, '2', 'Null Rod'],
    ]);
  });

  it('reads a line however much white space is in it', () => {
    expect(lines('4   Brainstorm \t (ICE)   61   *F*')[0]).toMatchObject({
      quantity: '4',
      name: 'Brainstorm',
      setCode: 'ICE',
      collectorNumber: '61',
      finish: 'foil',
    });
  });

  it('is not slowed by a line written to make a pattern try every way to match', () => {
    const hostile = [
      // Tags that could each begin in many places.
      `1 a${'  #'.repeat(60)}x#`,
      `1 a${' #!'.repeat(2000)}`,
      // Long runs of white space, and a line as long as a file.
      `1 a${' '.repeat(100_000)}b`,
      `4${'x '.repeat(50_000)}`,
      `1 ${'('.repeat(50_000)}`,
      `SB:${' '.repeat(100_000)}1 a`,
      'a'.repeat(4_000_000),
    ].join('\n');
    const started = Date.now();
    const outcome = parseImport(`4 Brainstorm\n${hostile}`, 'text');
    expect(Date.now() - started).toBeLessThan(2000);
    expect(outcome.ok && outcome.lines.length).toBe(8);
    // A line too long to be a card line is kept, cut short, and not read.
    const last = outcome.ok ? outcome.lines.at(-1) : undefined;
    expect(last).toMatchObject({ unreadable: true });
    expect(last?.text.length).toBeLessThanOrEqual(1000);
  });

  it('marks a line that is not a card line, and keeps it', () => {
    const [good, bad] = lines('4 Brainstorm\nBlack Lotus');
    expect(good?.unreadable).toBe(false);
    expect(bad).toMatchObject({ lineNo: 2, unreadable: true, name: 'Black Lotus', quantity: '' });
  });
});

describe('parseImport', () => {
  it('refuses nothing at all', () => {
    expect(parseImport('  \n ')).toMatchObject({ ok: false, reason: 'empty' });
  });

  it('refuses text with no card line in it', () => {
    expect(parseImport('hello\nthere')).toMatchObject({ ok: false, reason: 'no_cards' });
    expect(parseImport('Deck\n\nSideboard')).toMatchObject({ ok: false, reason: 'no_cards' });
  });

  it('refuses a CSV with only its headings', () => {
    expect(parseImport(MANABOX_HEADER)).toMatchObject({ ok: false, reason: 'no_cards' });
  });

  it('says so when a CSV has headings of neither format, instead of reading it as a list', () => {
    const outcome = parseImport('Card,Qty,Printing\nBrainstorm,4,ICE');
    expect(outcome).toMatchObject({
      ok: false,
      reason: 'unrecognised_columns',
      headers: ['Card', 'Qty', 'Printing'],
    });
  });

  it('says which column is missing when the format was named', () => {
    const outcome = parseImport('"Count","Name"\n"1","Brainstorm"', 'manabox');
    expect(outcome).toMatchObject({ ok: false, reason: 'unrecognised_columns' });
    expect(outcome.ok ? '' : outcome.message).toContain('“quantity”');
  });

  it('reads a card list whose first card has a comma in its name as a list', () => {
    expect(parseImport('1 Oko, Thief of Crowns\n4 Brainstorm')).toMatchObject({
      ok: true,
      format: 'text',
    });
  });

  it('ignores a byte-order mark', () => {
    expect(
      parseImport(`\uFEFF${MANABOX_HEADER}\nA,binder,Null Rod,WTH,W,154,normal,rare,1,1,,,,,,,,,,`),
    ).toMatchObject({
      ok: true,
      format: 'manabox',
    });
  });

  it('refuses a file with more lines than one import holds', () => {
    const big = Array.from({ length: MAX_IMPORT_LINES + 1 }, () => '1 Brainstorm').join('\n');
    expect(parseImport(big)).toMatchObject({ ok: false, reason: 'too_many_lines' });
  });
});
