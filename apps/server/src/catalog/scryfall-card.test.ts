import { createReadStream } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { beforeAll, describe, expect, it } from 'vitest';
import { bulkObjects } from './bulk-stream.js';
import { isScryfallImageUrl, mapScryfallCard, type MappedCard } from './scryfall-card.js';

/** The same real card data the integration tests load. */
const SAMPLE = fileURLToPath(
  new URL('../../test/fixtures/default-cards-sample.jsonl.gz', import.meta.url),
);

interface Raw {
  id: string;
  name: string;
  set: string;
  collector_number: string;
  lang: string;
  layout: string;
  [field: string]: unknown;
}

describe('mapScryfallCard, on real Scryfall card objects', () => {
  let raw: Raw[];

  beforeAll(async () => {
    raw = [];
    for await (const { value } of bulkObjects(createReadStream(SAMPLE))) raw.push(value as Raw);
  });

  const find = (predicate: (card: Raw) => boolean): Raw => {
    const card = raw.find(predicate);
    if (!card) throw new Error('the sample does not contain the card this test needs');
    return card;
  };
  const map = (card: Raw): MappedCard => {
    const result = mapScryfallCard(card);
    if (!result.ok) throw new Error(result.reason);
    return result.card;
  };

  it('maps every card in the sample', () => {
    expect(raw).toHaveLength(188);
    const failures = raw.map(mapScryfallCard).filter((result) => !result.ok);
    expect(failures).toEqual([]);
  });

  it('gives every printing of one card the same Oracle identity', () => {
    const forces = raw.filter((card) => card.name === 'Force of Will').map(map);
    expect(forces).toHaveLength(20);
    expect(new Set(forces.map((card) => card.oracle.oracle_id)).size).toBe(1);
    expect(new Set(forces.map((card) => card.printing.printing_id)).size).toBe(20);
    expect(new Set(forces.map((card) => card.printing.set_code)).size).toBeGreaterThan(10);
  });

  it('stores a legality status it does not know as not_legal', () => {
    const card = find((c) => c.name === 'Force of Will' && c.set === 'all');
    const legalities = { ...(card.legalities as Record<string, string>), legacy: 'suspended' };
    const mapped = map({ ...card, legalities });
    expect(mapped.oracle.legalities.legacy).toBe('not_legal');
    expect(mapped.oracle.legalities.vintage).toBe(
      (card.legalities as Record<string, string>).vintage,
    );
  });

  it('reads an ordinary card', () => {
    const card = map(find((c) => c.name === 'Force of Will' && c.set === 'all'));
    expect(card.oracle).toMatchObject({
      name: 'Force of Will',
      name_search: 'force of will',
      type_line: 'Instant',
      mana_cost: '{3}{U}{U}',
      cmc: 5,
      colors: ['U'],
      color_identity: ['U'],
      layout: 'normal',
    });
    expect(card.oracle.oracle_text).toContain('exile a blue card from your hand');
    expect(card.oracle.legalities.legacy).toBe('legal');
    expect(card.oracle.faces).toHaveLength(1);
    expect(card.oracleFromFace).toBe(false);
    expect(card.set).toMatchObject({ set_code: 'all', name: 'Alliances', set_type: 'expansion' });
    expect(card.printing).toMatchObject({
      set_code: 'all',
      lang: 'en',
      rarity: 'uncommon',
      finishes: ['nonfoil'],
      digital: false,
      promo: false,
    });
    expect(card.printing.released_at).toMatch(/^1996-/);
    expect(card.printing.faces).toHaveLength(1);
    expect(card.printing.faces[0]?.artist).toBe('Terese Nielsen');
  });

  it('keeps only whole-card pictures, preferring WEBP, and only from Scryfall’s image host', () => {
    const card = map(find((c) => c.name === 'Force of Will' && c.set === 'all'));
    const images = card.printing.faces[0]?.images;
    expect(images).not.toBeNull();
    for (const url of Object.values(images ?? {})) {
      expect(url).toMatch(
        /^https:\/\/cards\.scryfall\.io\/(thumb|grid|display)\/front\/.+\.webp\?\d+$/,
      );
    }
    expect(Object.keys(images ?? {}).sort()).toEqual(['large', 'normal', 'small']);
  });

  it('reads prices as decimal text, and nothing when Scryfall has none', () => {
    const priced = map(find((c) => c.name === 'Force of Will' && c.set === 'all'));
    expect(priced.printing.price_usd).toMatch(/^\d+\.\d{2}$/);
    expect(priced.printing.price_usd_foil).toBeNull();
    const digital = map(find((c) => c.name === "Kemba's Outfitter"));
    expect(digital.printing.digital).toBe(true);
    expect(digital.printing.price_usd).toBeNull();
  });

  it('folds accents and punctuation out of the searchable name', () => {
    expect(map(find((c) => c.name === "Lim-Dûl's Vault")).oracle.name_search).toBe(
      'lim duls vault',
    );
    expect(map(find((c) => c.name === 'Jötun Grunt')).oracle.name_search).toBe('jotun grunt');
    expect(map(find((c) => c.name === 'Fire // Ice')).oracle.name_search).toBe('fire ice');
  });

  it('keeps a collector number exactly as printed', () => {
    const numbers = raw.map((card) => map(card).printing.collector_number);
    expect(numbers).toContain('97★');
    expect(numbers).toContain('12a');
    expect(numbers).toContain('B5');
  });

  it('records a printing that exists only in another language', () => {
    const japanese = map(find((c) => c.name === 'Force of Will' && c.lang === 'ja'));
    expect(japanese.printing.lang).toBe('ja');
    // The Oracle name is the English one whatever is printed on the card.
    expect(japanese.oracle.name).toBe('Force of Will');
  });

  it('reads a transform card: two faces, each with its own picture', () => {
    const card = map(find((c) => c.layout === 'transform'));
    expect(card.oracle.name).toBe('Delver of Secrets // Insectile Aberration');
    expect(card.oracle.mana_cost).toBe('{U}');
    expect(card.oracle.type_line).toContain('//');
    expect(card.oracle.oracle_text).toContain('\n//\n');
    expect(card.oracle.faces.map((face) => face.name)).toEqual([
      'Delver of Secrets',
      'Insectile Aberration',
    ]);
    expect(card.oracle.faces[1]?.power).toBe('3');
    expect(card.printing.faces.map((face) => face.name)).toEqual([
      'Delver of Secrets',
      'Insectile Aberration',
    ]);
    expect(card.printing.faces.every((face) => face.images !== null)).toBe(true);
    expect(card.printing.faces[1]?.images?.normal).toContain('/back/');
  });

  it('reads a split card: two faces on one picture', () => {
    const card = map(find((c) => c.name === 'Fire // Ice' && c.layout === 'split'));
    expect(card.oracle.faces.map((face) => face.name)).toEqual(['Fire', 'Ice']);
    expect(card.oracle.mana_cost).toBe('{1}{R} // {1}{U}');
    expect(card.oracle.colors.sort()).toEqual(['R', 'U']);
    expect(card.printing.faces).toHaveLength(1);
    expect(card.printing.faces[0]?.name).toBe('Fire // Ice');
  });

  it('takes a reversible card’s identity from its face', () => {
    const reversible = find((c) => c.layout === 'reversible_card');
    expect(reversible.oracle_id).toBeUndefined();
    const card = map(reversible);
    const ordinary = map(find((c) => c.name === "Jinnie Fay, Jetmir's Second"));
    expect(card.oracleFromFace).toBe(true);
    expect(card.oracle.oracle_id).toBe(ordinary.oracle.oracle_id);
    expect(card.oracle.name).toBe("Jinnie Fay, Jetmir's Second");
    expect(card.oracle.layout).toBe('normal');
    expect(card.oracle.type_line).toBe(ordinary.oracle.type_line);
    expect(card.printing.faces).toHaveLength(2);
  });

  it('records a card that has no picture yet', () => {
    const card = map(find((c) => c.image_status === 'missing'));
    expect(card.printing.image_status).toBe('missing');
    expect(card.printing.faces.every((face) => face.images === null)).toBe(true);
  });

  it('marks tokens, emblems and art cards by their layout', () => {
    expect(map(find((c) => c.name === 'Marit Lage')).oracle.layout).toBe('token');
    expect(map(find((c) => c.name.endsWith('Emblem'))).oracle.layout).toBe('emblem');
  });
});

describe('mapScryfallCard, on things that are not usable cards', () => {
  it('says why', () => {
    expect(mapScryfallCard({ object: 'card' })).toMatchObject({ ok: false });
    expect(mapScryfallCard('nope')).toMatchObject({ ok: false });
    const result = mapScryfallCard({ id: 'not-an-id', name: 'X' });
    expect(result.ok).toBe(false);
    expect(result.ok ? '' : result.reason).toMatch(/^id: /);
  });
});

describe('isScryfallImageUrl', () => {
  it.each([
    ['https://cards.scryfall.io/grid/front/a/b/ab.webp?1', true],
    ['http://cards.scryfall.io/grid/front/a/b/ab.webp', false],
    ['https://cards.scryfall.io.example.com/x.webp', false],
    ['https://example.com/cards.scryfall.io/x.webp', false],
    ['https://169.254.169.254/latest/meta-data', false],
    ['file:///etc/passwd', false],
    ['not a url', false],
  ])('%s -> %s', (url, expected) => {
    expect(isScryfallImageUrl(url)).toBe(expected);
  });
});
