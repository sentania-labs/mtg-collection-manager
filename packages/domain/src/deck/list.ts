/**
 * Deck vocabulary shared by the server and the browser: what a deck list is
 * made of, the formats a deck can be built for, and how its cards are
 * grouped for reading. Pure functions, no I/O.
 */

/** Where in a deck a card sits. The database check constraint mirrors this list. */
export const DECK_ZONES = ['main', 'side'] as const;
export type DeckZone = (typeof DECK_ZONES)[number];

export const DECK_ZONE_NAMES: Record<DeckZone, string> = {
  main: 'Main deck',
  side: 'Sideboard',
};

export const DECK_NAME_MAX_LENGTH = 100;
export const REVISION_NAME_MAX_LENGTH = 100;
export const REVISION_NOTE_MAX_LENGTH = 2000;

/** The most copies of one card one zone of a deck may hold. */
export const MAX_DECK_ENTRY_QUANTITY = 999;
/** The most different cards one deck may hold, counting each zone's on its own. */
export const MAX_DECK_ENTRIES = 1000;

/**
 * How a revision came to be. `saved`: the account asked for it. `auto`:
 * taken for them. `restore`: an older revision brought back on top. The
 * database check constraint mirrors this list.
 */
export const REVISION_KINDS = ['saved', 'auto', 'restore'] as const;
export type RevisionKind = (typeof REVISION_KINDS)[number];

/** One row of a deck list. A null printing means "any printing". */
export interface DeckEntry {
  readonly zone: DeckZone;
  readonly oracleId: string;
  readonly printingId: string | null;
  readonly quantity: number;
}

/** How many cards a list holds in one zone, counting every copy. */
export function countZone(entries: readonly DeckEntry[], zone: DeckZone): number {
  return entries.reduce((sum, entry) => (entry.zone === zone ? sum + entry.quantity : sum), 0);
}

/** The same list with rows that name the same card, zone and printing added together. */
export function mergeEntries(entries: readonly DeckEntry[]): DeckEntry[] {
  const merged = new Map<string, DeckEntry>();
  for (const entry of entries) {
    const key = `${entry.zone}|${entry.oracleId}|${entry.printingId ?? ''}`;
    const existing = merged.get(key);
    merged.set(
      key,
      existing ? { ...existing, quantity: existing.quantity + entry.quantity } : { ...entry },
    );
  }
  return [...merged.values()];
}

// ---------------------------------------------------------------------------
// Formats
// ---------------------------------------------------------------------------

/**
 * The formats a deck can be built for, by Scryfall's key for each, in the
 * order they are offered. The catalog may know formats that are not here
 * (Scryfall adds them); those are accepted too and named by their key.
 */
export const FORMAT_NAMES: Readonly<Record<string, string>> = {
  legacy: 'Legacy',
  vintage: 'Vintage',
  modern: 'Modern',
  pioneer: 'Pioneer',
  standard: 'Standard',
  pauper: 'Pauper',
  premodern: 'Premodern',
  commander: 'Commander',
  oldschool: 'Old School',
  historic: 'Historic',
  timeless: 'Timeless',
  alchemy: 'Alchemy',
  penny: 'Penny Dreadful',
  future: 'Future Standard',
  gladiator: 'Gladiator',
  oathbreaker: 'Oathbreaker',
  brawl: 'Brawl',
  standardbrawl: 'Standard Brawl',
  paupercommander: 'Pauper Commander',
  duel: 'Duel Commander',
  predh: 'PreDH',
};

export const KNOWN_FORMATS: readonly string[] = Object.keys(FORMAT_NAMES);

/**
 * Formats played with a main deck of at least sixty cards, a sideboard of at
 * most fifteen, and at most four copies of a card. These are the formats a
 * whole deck is checked for. For any other format only each card's own
 * status is reported: Commander and its relatives need colour identity and
 * singleton rules, which is another checker.
 */
const CONSTRUCTED_FORMATS: ReadonlySet<string> = new Set([
  'standard',
  'future',
  'pioneer',
  'modern',
  'legacy',
  'vintage',
  'pauper',
  'premodern',
  'oldschool',
  'historic',
  'timeless',
  'alchemy',
  'penny',
]);

/** Whether a whole deck, and not only its cards one by one, is checked for this format. */
export function hasDeckRules(format: string): boolean {
  return CONSTRUCTED_FORMATS.has(format);
}

/** A format's name for people. A format not known here is named by its key. */
export function formatName(format: string): string {
  return Object.hasOwn(FORMAT_NAMES, format) ? (FORMAT_NAMES[format] ?? format) : format;
}

/** What a format key looks like: Scryfall's are lower-case letters and digits. */
export const FORMAT_KEY = /^[a-z0-9_]{1,40}$/;

// ---------------------------------------------------------------------------
// Grouping
// ---------------------------------------------------------------------------

/** The groups a deck list is read in, in the order they are shown. */
export const DECK_TYPE_GROUPS = [
  'Creature',
  'Planeswalker',
  'Battle',
  'Instant',
  'Sorcery',
  'Artifact',
  'Enchantment',
  'Other',
  'Land',
] as const;
export type DeckTypeGroup = (typeof DECK_TYPE_GROUPS)[number];

export const DECK_TYPE_GROUP_NAMES: Record<DeckTypeGroup, string> = {
  Creature: 'Creatures',
  Planeswalker: 'Planeswalkers',
  Battle: 'Battles',
  Instant: 'Instants',
  Sorcery: 'Sorceries',
  Artifact: 'Artifacts',
  Enchantment: 'Enchantments',
  Other: 'Other',
  Land: 'Lands',
};

/** A land that is also something else is a land; a creature that is also an artifact is a creature. */
const GROUP_BY_TYPE: readonly DeckTypeGroup[] = [
  'Land',
  'Creature',
  'Planeswalker',
  'Battle',
  'Instant',
  'Sorcery',
  'Artifact',
  'Enchantment',
];

/** The group a card is listed under, from the type line of its front face. */
export function deckTypeGroup(typeLine: string): DeckTypeGroup {
  const front = typeLine.split(' // ')[0] ?? '';
  return GROUP_BY_TYPE.find((group) => front.includes(group)) ?? 'Other';
}

/** The order cards are listed in: by group, then by name. */
export function compareDeckCards(
  a: { readonly typeLine: string; readonly name: string },
  b: { readonly typeLine: string; readonly name: string },
): number {
  return (
    DECK_TYPE_GROUPS.indexOf(deckTypeGroup(a.typeLine)) -
      DECK_TYPE_GROUPS.indexOf(deckTypeGroup(b.typeLine)) ||
    a.name.localeCompare(b.name, 'en', { sensitivity: 'base' }) ||
    (a.name < b.name ? -1 : a.name > b.name ? 1 : 0)
  );
}
