import {
  CONDITIONS,
  COPY_LABEL_MAX_LENGTH,
  COPY_NOTE_MAX_LENGTH,
  FINISHES,
  LANGUAGE_CODES,
  LEDGER_REASONS,
  LOCATION_KINDS,
  LOCATION_NAME_MAX_LENGTH,
  MAX_LOT_QUANTITY,
} from '@arcana/domain';
import { z } from 'zod';

/** Request and response shapes the inventory routes share. */

// Scryfall's ids. Any 8-4-4-4-12 hex id: they are not all version-4 UUIDs.
export const catalogId = z.guid();

export const finishSchema = z.enum(FINISHES);
export const conditionSchema = z.enum(CONDITIONS);
export const languageSchema = z.enum(LANGUAGE_CODES);
export const locationKindSchema = z.enum(LOCATION_KINDS);

export const locationName = z.string().trim().min(1).max(LOCATION_NAME_MAX_LENGTH);
export const lotQuantity = z.number().int().min(1).max(MAX_LOT_QUANTITY);

export const copyLabel = z.string().trim().min(1).max(COPY_LABEL_MAX_LENGTH);
/** A note of nothing but white space is no note. */
export const copyNote = z
  .string()
  .trim()
  .max(COPY_NOTE_MAX_LENGTH)
  .nullable()
  .transform((value) => (value === '' ? null : value));

export const locationRef = z.object({ id: z.uuid(), name: z.string() });

export const locationSchema = z.object({
  id: z.uuid(),
  name: z.string(),
  kind: locationKindSchema,
  parentId: z.uuid().nullable(),
  path: z.array(z.string()).describe('The names from the outermost location down to this one.'),
  lots: z.number().int().describe('Lots kept here that hold cards.'),
  cards: z.number().int().describe('Cards kept here, not counting locations inside it.'),
  createdAt: z.date(),
  updatedAt: z.date(),
});

export const lotSchema = z.object({
  id: z.uuid(),
  printing: z.object({
    printingId: catalogId,
    oracleId: catalogId,
    name: z.string(),
    set: z.object({ code: z.string(), name: z.string() }),
    collectorNumber: z.string(),
    lang: z.string(),
    releasedAt: z.string().describe('YYYY-MM-DD'),
    rarity: z.string(),
    finishes: z.array(z.string()),
    withdrawn: z.boolean().describe('Scryfall no longer lists this printing.'),
  }),
  finish: finishSchema,
  condition: conditionSchema,
  language: z.string(),
  location: locationRef.nullable().describe('Null: kept nowhere in particular.'),
  quantity: z.number().int(),
  copies: z.number().int().describe('How many of the cards are individually identified copies.'),
  unitPrice: z
    .string()
    .nullable()
    .describe('Scryfall’s daily estimate for one card in this finish. Not a quote.'),
  value: z.string().nullable().describe('quantity × unitPrice.'),
  lastImport: z
    .object({ id: z.uuid(), number: z.number().int() })
    .nullable()
    .describe('The latest import, not undone, that added cards to this lot.'),
  importedQuantity: z
    .number()
    .int()
    .nullable()
    .describe('Only when the list is filtered to one import: how many of the cards it added.'),
  createdAt: z.date(),
  updatedAt: z.date(),
});

export const copySchema = z.object({
  id: z.uuid(),
  lotId: z.uuid(),
  label: z.string(),
  note: z.string().nullable(),
  createdAt: z.date(),
  updatedAt: z.date(),
});

export const ledgerEntrySchema = z.object({
  id: z.string(),
  delta: z.number().int(),
  reason: z.enum(LEDGER_REASONS),
  import: z.object({ id: z.uuid(), number: z.number().int().nullable() }).nullable(),
  createdAt: z.date(),
});
