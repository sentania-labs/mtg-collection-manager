import {
  DECK_NAME_MAX_LENGTH,
  DECK_TYPE_GROUPS,
  DECK_ZONES,
  FINISHES,
  FORMAT_KEY,
  LEGALITY_STATUSES,
  MAX_DECK_ENTRY_QUANTITY,
  REVISION_KINDS,
  REVISION_NAME_MAX_LENGTH,
  REVISION_NOTE_MAX_LENGTH,
} from '@arcana/domain';
import { z } from 'zod';
import { catalogId } from './inventory.schemas.js';

/** Request and response shapes the deck routes share. */

/** PostgreSQL does not store a NUL character in text; refused here, not there. */
const noNul = (value: string) => !value.includes('\u0000');
const NO_NUL = { error: 'Must not contain a NUL character.' };

export const zoneSchema = z.enum(DECK_ZONES);
export const deckName = z.string().trim().min(1).max(DECK_NAME_MAX_LENGTH).refine(noNul, NO_NUL);
export const deckFormat = z
  .string()
  .regex(FORMAT_KEY)
  .describe('Scryfall’s key for the format: legacy, modern, commander. See GET /decks/formats.');

/** Copies of a card in one zone. Zero takes the card out of the zone. */
export const zoneQuantity = z.number().int().min(0).max(MAX_DECK_ENTRY_QUANTITY);

/** A revision's name or note. One of nothing but white space is none. */
const optionalText = (max: number) =>
  z
    .string()
    .trim()
    .max(max)
    .refine(noNul, NO_NUL)
    .nullable()
    .transform((value) => (value === '' ? null : value));
export const revisionName = optionalText(REVISION_NAME_MAX_LENGTH);
export const revisionNote = optionalText(REVISION_NOTE_MAX_LENGTH);

export const revisionNumber = z.coerce.number().int().min(1).max(10_000_000);
export const revisionParams = z.object({ id: z.uuid(), number: revisionNumber });
export const cardParams = z.object({ id: z.uuid(), oracleId: catalogId });

const legalitySchema = z.enum(LEGALITY_STATUSES);
const typeGroupSchema = z.enum(DECK_TYPE_GROUPS);

export const printingRefSchema = z.object({
  printingId: catalogId,
  set: z.object({ code: z.string(), name: z.string() }),
  collectorNumber: z.string(),
  releasedAt: z.string().describe('YYYY-MM-DD'),
  image: z
    .boolean()
    .describe('Whether there is a picture of its front: …/catalog/printings/{id}/image'),
  withdrawn: z.boolean().describe('Scryfall no longer lists this printing.'),
});

export const revisionSchema = z.object({
  id: z.uuid(),
  number: z.number().int().describe('"r3": counted per deck, from 1.'),
  name: z.string().nullable(),
  note: z.string().nullable(),
  kind: z
    .enum(REVISION_KINDS)
    .describe(
      'saved: the account asked for it. auto: taken automatically. restore: an older revision brought back.',
    ),
  createdAt: z.date(),
  mainCount: z.number().int(),
  sideCount: z.number().int(),
  parent: z.number().int().nullable().describe('The revision this one was made on top of.'),
  restoredFrom: z
    .number()
    .int()
    .nullable()
    .describe('For a restore: the revision whose list it repeats.'),
});

export const revisionViewSchema = revisionSchema.extend({
  isHead: z.boolean().describe('The deck’s latest revision.'),
  matchesCurrent: z
    .boolean()
    .describe('The deck’s list is, right now, exactly this revision’s list.'),
});

const zoneSummarySchema = z.object({
  from: z.number().int().describe('Cards in the zone before, counting every copy.'),
  to: z.number().int(),
  added: z.number().int().describe('Copies added.'),
  removed: z.number().int().describe('Copies removed.'),
  printingChanges: z.number().int().describe('Cards whose printing choice changed.'),
});

const changeKind = z.enum(['added', 'removed', 'changed', 'printing']);

export const changeSummarySchema = z.object({
  identical: z.boolean(),
  main: zoneSummarySchema,
  side: zoneSummarySchema,
  changes: z
    .array(
      z.object({
        zone: zoneSchema,
        oracleId: catalogId,
        name: z.string(),
        kind: changeKind,
        from: z.number().int(),
        to: z.number().int(),
        delta: z.number().int(),
      }),
    )
    .describe('Every card that differs: main deck first, each zone by type and then by name.'),
});

export const deckSummarySchema = z.object({
  id: z.uuid(),
  name: z.string(),
  format: z.string(),
  formatName: z.string(),
  mainCount: z.number().int(),
  sideCount: z.number().int(),
  revisionCount: z.number().int(),
  head: revisionSchema.nullable().describe('The latest revision. Null when never saved.'),
  dirty: z
    .boolean()
    .describe('The list differs from the latest revision: there are unsaved changes.'),
  createdAt: z.date(),
  updatedAt: z.date(),
  listChangedAt: z.date().describe('When the list last changed.'),
});

export const deckCardSchema = z.object({
  oracleId: catalogId,
  name: z.string(),
  typeLine: z.string(),
  manaCost: z.string().nullable(),
  cmc: z.number(),
  colors: z.array(z.string()),
  layout: z.string(),
  typeGroup: typeGroupSchema,
  withdrawn: z.boolean().describe('Scryfall no longer lists this card.'),
  quantity: z.number().int().describe('Copies in this zone.'),
  printing: printingRefSchema.nullable().describe('The printing chosen. Null: any printing.'),
  displayPrinting: printingRefSchema
    .nullable()
    .describe('The printing to show: the chosen one, else one the account owns, else the newest.'),
  legality: legalitySchema
    .nullable()
    .describe('What the deck’s format says about the card. Null: the catalog has no word on it.'),
  unitPrice: z.string().nullable().describe('Scryfall’s daily estimate for one copy. Not a quote.'),
});

export const workingCardSchema = deckCardSchema.extend({
  owned: z
    .number()
    .int()
    .describe('Every copy of the card the account owns, in any printing. Nothing is reserved.'),
  needed: z.number().int().describe('Copies the deck asks for, main deck and sideboard together.'),
  missing: z.number().int().describe('How many more the deck asks for than the account owns.'),
  ownedLots: z.array(
    z.object({
      printingId: catalogId,
      set: z.object({ code: z.string(), name: z.string() }),
      collectorNumber: z.string(),
      finish: z.enum(FINISHES),
      quantity: z.number().int(),
    }),
  ),
  change: z
    .object({ kind: z.enum(['added', 'changed', 'printing']), delta: z.number().int() })
    .nullable()
    .describe('How this differs from the latest revision.'),
});

export const legalityCheckSchema = z.object({
  format: z.string(),
  checked: z
    .enum(['deck', 'cards', 'none'])
    .describe(
      'deck: cards and deck-level rules. cards: each card’s own status only. none: the catalog has no legality for the format.',
    ),
  legal: z.boolean().nullable(),
  problems: z.array(
    z.object({
      code: z.enum([
        'main_too_small',
        'side_too_large',
        'too_many_copies',
        'banned',
        'not_legal',
        'restricted',
      ]),
      message: z.string(),
      oracleId: catalogId.nullable(),
    }),
  ),
});

export const deckSchema = deckSummarySchema.extend({
  changes: changeSummarySchema
    .nullable()
    .describe('How the list differs from the latest revision. Null when there is none.'),
  main: z.array(workingCardSchema),
  side: z.array(workingCardSchema),
  legality: legalityCheckSchema,
  ownership: z.object({
    needed: z.number().int(),
    owned: z.number().int().describe('For each card, the smaller of owned and needed, added up.'),
    missing: z.array(
      z.object({ oracleId: catalogId, name: z.string(), quantity: z.number().int() }),
    ),
  }),
  value: z.string().nullable().describe('Scryfall’s estimate for the whole list. Not a quote.'),
  pricesAsOf: z.date().nullable(),
});

export const revisionDetailSchema = z.object({
  deck: deckSummarySchema,
  revision: revisionViewSchema,
  older: z.number().int().nullable(),
  newer: z.number().int().nullable(),
  changes: changeSummarySchema
    .nullable()
    .describe('What changed from the revision this one was made on top of.'),
  main: z.array(deckCardSchema),
  side: z.array(deckCardSchema),
  legality: legalityCheckSchema,
});

const versionSchema = z.object({
  ref: z.union([z.number().int(), z.literal('current')]),
  revision: revisionSchema.nullable(),
  at: z.date(),
  mainCount: z.number().int(),
  sideCount: z.number().int(),
});

const compareRowSchema = z.object({
  oracleId: catalogId,
  name: z.string(),
  typeLine: z.string(),
  manaCost: z.string().nullable(),
  typeGroup: typeGroupSchema,
  from: z.number().int(),
  to: z.number().int(),
  delta: z.number().int(),
  kind: z.enum(['same', 'added', 'removed', 'changed', 'printing']),
  printingChanged: z.boolean(),
  fromPrinting: printingRefSchema.nullable(),
  toPrinting: printingRefSchema.nullable(),
  displayPrinting: printingRefSchema.nullable(),
});

export const comparisonSchema = z.object({
  deck: deckSummarySchema,
  from: versionSchema,
  to: versionSchema,
  direction: z
    .enum(['forward', 'reversed', 'same'])
    .describe(
      'forward: older to newer. reversed: newer to older, so what was added shows as removed. same: both sides are one version.',
    ),
  identical: z.boolean(),
  summary: z.object({ main: zoneSummarySchema, side: zoneSummarySchema }),
  main: z.array(compareRowSchema),
  side: z.array(compareRowSchema),
});
