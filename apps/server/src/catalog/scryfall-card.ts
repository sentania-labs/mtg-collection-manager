import { foldCardName, LEGALITY_STATUSES, type LegalityStatus } from '@arcana/domain';
import { z } from 'zod';
import type { FaceImages, OracleFace, PrintingFace } from '../db/schema.js';

/**
 * Turns one Scryfall card object, as found in a bulk data file, into the three
 * rows the catalog keeps for it: its set, its Oracle card, and the printing.
 *
 * Scryfall's card object is documented at https://scryfall.com/docs/api/cards.
 * Only the fields the catalog stores are read; everything else is ignored, so
 * a field Scryfall adds later changes nothing here.
 */

// Any 8-4-4-4-12 hex id. Scryfall's ids are not all RFC version-4 UUIDs.
const id = z.guid();
const text = z.string().nullish();

const faceSchema = z.object({
  name: z.string(),
  mana_cost: text,
  type_line: text,
  oracle_text: text,
  power: text,
  toughness: text,
  loyalty: text,
  defense: text,
  artist: text,
  // The four below are present only on the faces of a reversible card.
  oracle_id: id.nullish(),
  cmc: z.number().nullish(),
  layout: text,
  colors: z.array(z.string()).nullish(),
  image_uris: z.record(z.string(), z.string()).nullish(),
});

const cardSchema = z.object({
  id,
  oracle_id: id.nullish(),
  name: z.string().min(1),
  lang: z.string().min(1),
  released_at: z.string().regex(/^\d{4}-\d{2}-\d{2}$/),
  layout: z.string().min(1),
  mana_cost: text,
  cmc: z.number().nullish(),
  type_line: text,
  oracle_text: text,
  power: text,
  toughness: text,
  loyalty: text,
  defense: text,
  colors: z.array(z.string()).nullish(),
  color_identity: z.array(z.string()),
  legalities: z.record(z.string(), z.string()),
  set: z.string().min(1),
  set_name: z.string().min(1),
  set_type: z.string().min(1),
  collector_number: z.string().min(1),
  rarity: z.string().min(1),
  finishes: z.array(z.string()),
  games: z.array(z.string()),
  border_color: z.string(),
  frame: z.string(),
  frame_effects: z.array(z.string()).nullish(),
  promo: z.boolean(),
  promo_types: z.array(z.string()).nullish(),
  digital: z.boolean(),
  full_art: z.boolean().nullish(),
  image_status: z.string(),
  image_uris: z.record(z.string(), z.string()).nullish(),
  artist: text,
  card_faces: z.array(faceSchema).nullish(),
  prices: z.record(z.string(), z.string().nullable()).nullish(),
});

type ScryfallCard = z.infer<typeof cardSchema>;
type ScryfallFace = z.infer<typeof faceSchema>;

export interface SetRow {
  set_code: string;
  name: string;
  set_type: string;
  released_at: string;
}

export interface OracleRow {
  oracle_id: string;
  name: string;
  name_search: string;
  type_line: string;
  mana_cost: string | null;
  cmc: number;
  colors: string[];
  color_identity: string[];
  oracle_text: string | null;
  layout: string;
  legalities: Record<string, LegalityStatus>;
  faces: OracleFace[];
}

export interface PrintingRow {
  printing_id: string;
  oracle_id: string;
  set_code: string;
  collector_number: string;
  lang: string;
  released_at: string;
  rarity: string;
  finishes: string[];
  games: string[];
  border: string;
  frame: string;
  frame_effects: string[];
  promo: boolean;
  promo_types: string[];
  digital: boolean;
  full_art: boolean;
  image_status: string;
  faces: PrintingFace[];
  price_usd: string | null;
  price_usd_foil: string | null;
  price_usd_etched: string | null;
}

export interface MappedCard {
  set: SetRow;
  oracle: OracleRow;
  /**
   * True when the Oracle row was read from one face of a reversible card
   * rather than from a card object of its own. Such a row is only used when
   * the catalog has nothing better for that Oracle id.
   */
  oracleFromFace: boolean;
  printing: PrintingRow;
}

export type MapResult = { ok: true; card: MappedCard } | { ok: false; reason: string };

const COLOR_ORDER = ['W', 'U', 'B', 'R', 'G'];

/** An empty string is how Scryfall says "none" for several text fields. */
function orNull(value: string | null | undefined): string | null {
  return value === undefined || value === null || value === '' ? null : value;
}

/** Image addresses are only ever kept when they point at Scryfall's image host. */
export function isScryfallImageUrl(value: string): boolean {
  try {
    const url = new URL(value);
    return url.protocol === 'https:' && url.hostname === 'cards.scryfall.io';
  } catch {
    return false;
  }
}

/**
 * The three sizes the catalog serves, each the whole card. Scryfall publishes
 * WEBP versions (thumb, grid, display) that replace the JPG ones; the JPG
 * ones are the fallback for a card that has only those.
 */
function pickImages(uris: Record<string, string> | null | undefined): FaceImages | null {
  if (!uris) return null;
  const small = uris.thumb ?? uris.small;
  const normal = uris.grid ?? uris.normal;
  const large = uris.display ?? uris.large;
  if (small === undefined || normal === undefined || large === undefined) return null;
  if (![small, normal, large].every(isScryfallImageUrl)) return null;
  return { small, normal, large };
}

function price(value: string | null | undefined): string | null {
  return value !== undefined && value !== null && /^\d{1,8}(\.\d{1,2})?$/.test(value)
    ? value
    : null;
}

function oracleFace(source: ScryfallFace | ScryfallCard): OracleFace {
  return {
    name: source.name,
    manaCost: orNull(source.mana_cost),
    typeLine: orNull(source.type_line),
    oracleText: orNull(source.oracle_text),
    power: orNull(source.power),
    toughness: orNull(source.toughness),
    loyalty: orNull(source.loyalty),
    defense: orNull(source.defense),
  };
}

function joined(values: (string | null | undefined)[], separator: string): string | null {
  const present = values.map(orNull).filter((value) => value !== null);
  return present.length === 0 ? null : present.join(separator);
}

function unionOfColors(faces: ScryfallFace[]): string[] {
  const seen = new Set(faces.flatMap((face) => face.colors ?? []));
  return COLOR_ORDER.filter((color) => seen.has(color));
}

function oracleRow(card: ScryfallCard, faces: ScryfallFace[], oracleId: string): OracleRow {
  const [front] = faces;
  return {
    oracle_id: oracleId,
    name: card.name,
    name_search: foldCardName(card.name),
    type_line:
      orNull(card.type_line) ??
      joined(
        faces.map((face) => face.type_line),
        ' // ',
      ) ??
      '',
    // A double-faced card has no cost of its own; its cost is its front face's.
    mana_cost: orNull(card.mana_cost) ?? orNull(front?.mana_cost),
    cmc: card.cmc ?? front?.cmc ?? 0,
    colors: card.colors ?? unionOfColors(faces),
    color_identity: card.color_identity,
    oracle_text:
      orNull(card.oracle_text) ??
      joined(
        faces.map((face) => face.oracle_text),
        '\n//\n',
      ),
    layout: card.layout,
    legalities: knownLegalities(card.legalities),
    faces: faces.length > 0 ? faces.map(oracleFace) : [oracleFace(card)],
  };
}

/** A status this catalog does not know is stored as not_legal, so what is stored always satisfies the API. */
function knownLegalities(raw: Record<string, string>): Record<string, LegalityStatus> {
  const known = new Set<string>(LEGALITY_STATUSES);
  return Object.fromEntries(
    Object.entries(raw).map(([format, status]) => [
      format,
      known.has(status) ? (status as LegalityStatus) : 'not_legal',
    ]),
  );
}

/** The Oracle row for a reversible card, whose identity is on its faces. */
function oracleRowFromFace(card: ScryfallCard, face: ScryfallFace, oracleId: string): OracleRow {
  return {
    oracle_id: oracleId,
    name: face.name,
    name_search: foldCardName(face.name),
    type_line: orNull(face.type_line) ?? '',
    mana_cost: orNull(face.mana_cost),
    cmc: face.cmc ?? 0,
    colors: face.colors ?? [],
    color_identity: card.color_identity,
    oracle_text: orNull(face.oracle_text),
    layout: orNull(face.layout) ?? 'normal',
    legalities: knownLegalities(card.legalities),
    faces: [oracleFace(face)],
  };
}

/** One entry per side of the card that has its own picture. */
function printingFaces(card: ScryfallCard, faces: ScryfallFace[]): PrintingFace[] {
  const artist = orNull(card.artist);
  if (!card.image_uris && faces.some((face) => face.image_uris)) {
    return faces.map((face) => ({
      name: face.name,
      artist: orNull(face.artist) ?? artist,
      images: pickImages(face.image_uris),
    }));
  }
  return [{ name: card.name, artist, images: pickImages(card.image_uris) }];
}

export function mapScryfallCard(raw: unknown): MapResult {
  const parsed = cardSchema.safeParse(raw);
  if (!parsed.success) {
    const issue = parsed.error.issues[0];
    return {
      ok: false,
      reason: `${issue?.path.join('.') ?? ''}: ${issue?.message ?? 'not a card'}`,
    };
  }
  const card = parsed.data;
  const faces = card.card_faces ?? [];
  const [front] = faces;

  let oracle: OracleRow;
  let oracleFromFace = false;
  if (card.oracle_id) {
    oracle = oracleRow(card, faces, card.oracle_id);
  } else if (front?.oracle_id) {
    oracle = oracleRowFromFace(card, front, front.oracle_id);
    oracleFromFace = true;
  } else {
    return { ok: false, reason: 'oracle_id: missing on the card and on its first face' };
  }

  return {
    ok: true,
    card: {
      set: {
        set_code: card.set,
        name: card.set_name,
        set_type: card.set_type,
        released_at: card.released_at,
      },
      oracle,
      oracleFromFace,
      printing: {
        printing_id: card.id,
        oracle_id: oracle.oracle_id,
        set_code: card.set,
        collector_number: card.collector_number,
        lang: card.lang,
        released_at: card.released_at,
        rarity: card.rarity,
        finishes: card.finishes,
        games: card.games,
        border: card.border_color,
        frame: card.frame,
        frame_effects: card.frame_effects ?? [],
        promo: card.promo,
        promo_types: card.promo_types ?? [],
        digital: card.digital,
        full_art: card.full_art ?? false,
        image_status: card.image_status,
        faces: printingFaces(card, faces),
        price_usd: price(card.prices?.usd),
        price_usd_foil: price(card.prices?.usd_foil),
        price_usd_etched: price(card.prices?.usd_etched),
      },
    },
  };
}
