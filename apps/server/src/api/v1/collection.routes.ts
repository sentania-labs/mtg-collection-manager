import { DEFAULT_CONDITION, DEFAULT_LANGUAGE, MAX_LOT_QUANTITY } from '@arcana/domain';
import type { FastifyPluginAsyncZod } from 'fastify-type-provider-zod';
import { z } from 'zod';
import {
  CARD_SORTS,
  COLLECTION_COLORS,
  COLLECTION_SORTS,
  collectionSets,
  LOT_SORTS,
  MAX_LOTS_PER_CARD,
  queryCollection,
  type CollectionColor,
} from '../../inventory/collection.js';
import { createCopy, deleteCopy, getCopy, listCopies, updateCopy } from '../../inventory/copies.js';
import { addCards, changeLot, getLot, listLedger, setLotQuantity } from '../../inventory/lots.js';
import { invalid, notFound } from '../../platform/errors.js';
import type { ApiContext } from '../app.js';
import { requireAuth, signedIn } from '../auth.js';
import { errors, idParams } from '../schemas.js';
import {
  catalogId,
  conditionSchema,
  copyLabel,
  copyNote,
  copySchema,
  finishSchema,
  languageSchema,
  ledgerEntrySchema,
  lotQuantity,
  lotSchema,
} from './inventory.schemas.js';

const collectionErrors = {
  400: errors[400],
  401: errors[401],
  404: errors[404],
  409: errors[409],
};

const totalsSchema = z.object({
  cards: z.number().int().describe('Every card, counting each copy.'),
  distinctCards: z.number().int().describe('Different cards, whatever the printing.'),
  printings: z.number().int().describe('Different printings, each finish counted as its own.'),
  value: z.string().describe('Scryfall’s estimate for all of it, as a decimal string.'),
});

const collectionCardSchema = z.object({
  oracleId: catalogId,
  name: z.string(),
  typeLine: z.string(),
  manaCost: z.string().nullable(),
  cmc: z.number(),
  colors: z.array(z.string()),
  quantity: z.number().int().describe('Cards of this name that match the filters.'),
  ownedTotal: z.number().int().describe('Cards of this name in the whole collection.'),
  value: z.string(),
  lotCount: z.number().int().describe('How many lots match.'),
  lots: z
    .array(lotSchema)
    .describe(
      `The lots that match, oldest printing first; at most ${MAX_LOTS_PER_CARD}. When lotCount is more, the rest are a request away: the same filters, group=printing and card set to this card.`,
    ),
});

/** "W,U" or "w u": any of the five colours and C for colourless. */
const colorsParam = z
  .string()
  .max(40)
  .transform((value, ctx) => {
    const colors = value
      .toUpperCase()
      .split(/[\s,]+/)
      .filter((color) => color !== '');
    const unknown = colors.find(
      (color) => !(COLLECTION_COLORS as readonly string[]).includes(color),
    );
    if (unknown !== undefined) {
      ctx.addIssue({ code: 'custom', message: `“${unknown}” is not one of W, U, B, R, G, C.` });
      return z.NEVER;
    }
    return [...new Set(colors)] as CollectionColor[];
  });

/**
 * The signed-in account's collection: what it owns, lot by lot. Every route
 * here reads and writes the caller's own cards and nobody else's; another
 * account's lot or copy is answered 404, the same as one that does not exist.
 */
export const collectionRoutes =
  (context: ApiContext): FastifyPluginAsyncZod =>
  // eslint-disable-next-line @typescript-eslint/require-await
  async (app) => {
    app.addHook('onRequest', signedIn);

    app.get(
      '',
      {
        schema: {
          tags: ['collection'],
          summary: 'Browse your collection',
          description:
            'Grouped by card, each row is one card with the total owned and its lots underneath: every printing, finish, condition and location it is held in. Grouped by printing, each row is one lot. `q` finds words in the card’s name, type, set, location or finish, and every word must match. `collection` describes everything owned whatever the filters; `matched` describes what the filters found. Prices are Scryfall’s daily estimate.',
          querystring: z.object({
            q: z.string().trim().max(200).optional(),
            set: z.string().trim().min(1).max(16).optional().describe('A set code.'),
            colors: colorsParam
              .optional()
              .describe('Cards of any of these colours, for example W,U. C is colourless.'),
            finish: finishSchema.optional(),
            condition: conditionSchema.optional(),
            language: languageSchema.optional(),
            location: z
              .union([z.literal('none'), z.uuid()])
              .optional()
              .describe('A location id, or none for cards kept nowhere in particular.'),
            import: z.uuid().optional().describe('Only the cards one import added.'),
            card: catalogId.optional().describe('Only one card, by its oracle id.'),
            group: z.enum(['card', 'printing']).default('card'),
            sort: z
              .enum(COLLECTION_SORTS)
              .default('name')
              .describe(`By card: ${CARD_SORTS.join(', ')}. By printing: ${LOT_SORTS.join(', ')}.`),
            dir: z
              .enum(['asc', 'desc'])
              .optional()
              .describe('Default: descending for quantity and value, ascending otherwise.'),
            limit: z.coerce.number().int().min(1).max(200).default(50),
            offset: z.coerce.number().int().min(0).max(1_000_000).default(0),
          }),
          response: {
            200: z.object({
              pricesAsOf: z.date().nullable(),
              collection: totalsSchema,
              matched: z.object({
                rows: z.number().int().describe('Rows across all pages: cards or lots.'),
                cards: z.number().int(),
                lots: z.number().int(),
                copies: z.number().int(),
                value: z.string(),
                ownedInAll: z
                  .number()
                  .int()
                  .describe('Every copy of the matched cards, matching the filters or not.'),
              }),
              group: z.enum(['card', 'printing']),
              cards: z.array(collectionCardSchema).describe('Empty when grouped by printing.'),
              lots: z.array(lotSchema).describe('Empty when grouped by card.'),
              hasMore: z.boolean(),
            }),
            400: errors[400],
            401: errors[401],
            404: errors[404],
          },
        },
      },
      async (request) => {
        const { import: importId, card, dir, ...query } = request.query;
        const sorts: readonly string[] = query.group === 'card' ? CARD_SORTS : LOT_SORTS;
        if (!sorts.includes(query.sort)) {
          throw invalid(`Rows grouped by ${query.group} sort by: ${sorts.join(', ')}.`);
        }
        return context.db.withActor(requireAuth(request).actor, (scope) =>
          queryCollection(scope, {
            ...query,
            importId,
            oracleId: card,
            dir: dir ?? (query.sort === 'quantity' || query.sort === 'value' ? 'desc' : 'asc'),
          }),
        );
      },
    );

    app.get(
      '/sets',
      {
        schema: {
          tags: ['collection'],
          summary: 'The sets you own cards from, newest first',
          response: {
            200: z.object({
              sets: z.array(
                z.object({ code: z.string(), name: z.string(), cards: z.number().int() }),
              ),
            }),
            401: errors[401],
          },
        },
      },
      async (request) => ({
        sets: await context.db.withActor(requireAuth(request).actor, collectionSets),
      }),
    );

    app.post(
      '/lots',
      {
        schema: {
          tags: ['collection'],
          summary: 'Add cards to your collection',
          description:
            'Adds to the lot that already holds this printing, in this finish, condition and language, in this location, or starts one. 201 when a lot was started, 200 when cards joined one.',
          body: z.object({
            printingId: catalogId,
            finish: finishSchema,
            condition: conditionSchema.default(DEFAULT_CONDITION),
            language: languageSchema.default(DEFAULT_LANGUAGE),
            locationId: z.uuid().nullable().default(null),
            quantity: lotQuantity.default(1),
          }),
          response: {
            200: z.object({ lot: lotSchema }),
            201: z.object({ lot: lotSchema }),
            ...collectionErrors,
          },
        },
      },
      async (request, reply) => {
        const { quantity, ...target } = request.body;
        const { lot, created } = await context.db.withActor(requireAuth(request).actor, (scope) =>
          addCards(scope, target, quantity),
        );
        return reply.code(created ? 201 : 200).send({ lot });
      },
    );

    app.get(
      '/lots/:id',
      {
        schema: {
          tags: ['collection'],
          summary: 'One lot',
          params: idParams,
          response: { 200: z.object({ lot: lotSchema }), ...collectionErrors },
        },
      },
      async (request) => {
        const lot = await context.db.withActor(requireAuth(request).actor, (scope) =>
          getLot(scope, request.params.id),
        );
        if (!lot) throw notFound('Lot');
        return { lot };
      },
    );

    app.patch(
      '/lots/:id',
      {
        schema: {
          tags: ['collection'],
          summary: 'Change how many cards a lot holds, what they are, or where they are kept',
          description:
            'A quantity of 0 empties the lot; it stays, as the record of what was there, and a later quantity brings it back. Changing the finish, condition, language or location moves the whole lot. When you already hold the same cards there, the two lots become one and the lot returned is the one that was there, so its id may differ from the one asked for. A request with both sets the quantity of the lot it names first, and then moves it.',
          params: idParams,
          body: z.object({
            quantity: z.number().int().min(0).max(MAX_LOT_QUANTITY).optional(),
            finish: finishSchema.optional(),
            condition: conditionSchema.optional(),
            language: languageSchema.optional(),
            locationId: z.uuid().nullable().optional().describe('Null: nowhere in particular.'),
          }),
          response: { 200: z.object({ lot: lotSchema }), ...collectionErrors },
        },
      },
      async (request) => {
        const { quantity, ...change } = request.body;
        const lot = await context.db.withActor(requireAuth(request).actor, async (scope) => {
          // The quantity is that of the lot the request names. Set after a
          // move that joined another lot, it would overwrite that lot's cards.
          const sized =
            quantity === undefined
              ? request.params.id
              : (await setLotQuantity(scope, request.params.id, quantity)).id;
          return changeLot(scope, sized, change);
        });
        return { lot };
      },
    );

    app.get(
      '/lots/:id/ledger',
      {
        schema: {
          tags: ['collection'],
          summary: 'Every change to a lot’s quantity, newest first',
          description: 'The lot’s quantity is always the sum of these.',
          params: idParams,
          querystring: z.object({ limit: z.coerce.number().int().min(1).max(500).default(100) }),
          response: { 200: z.object({ entries: z.array(ledgerEntrySchema) }), ...collectionErrors },
        },
      },
      async (request) => {
        const entries = await context.db.withActor(requireAuth(request).actor, (scope) =>
          listLedger(scope, request.params.id, request.query.limit),
        );
        if (!entries) throw notFound('Lot');
        return { entries };
      },
    );

    app.get(
      '/lots/:id/copies',
      {
        schema: {
          tags: ['collection'],
          summary: 'The individually identified copies in a lot',
          params: idParams,
          response: { 200: z.object({ copies: z.array(copySchema) }), ...collectionErrors },
        },
      },
      async (request) => {
        const copies = await context.db.withActor(requireAuth(request).actor, (scope) =>
          listCopies(scope, request.params.id),
        );
        if (!copies) throw notFound('Lot');
        return { copies };
      },
    );

    app.post(
      '/lots/:id/copies',
      {
        schema: {
          tags: ['collection'],
          summary: 'Identify one card of a lot as a particular copy',
          description:
            'The copy is one of the lot’s cards, not an extra one: the quantity does not change. A lot cannot have more identified copies than it has cards.',
          params: idParams,
          body: z.object({ label: copyLabel, note: copyNote.default(null) }),
          response: { 201: z.object({ copy: copySchema }), ...collectionErrors },
        },
      },
      async (request, reply) => {
        const copy = await context.db.withActor(requireAuth(request).actor, (scope) =>
          createCopy(scope, request.params.id, request.body),
        );
        return reply.code(201).send({ copy });
      },
    );

    app.get(
      '/copies/:id',
      {
        schema: {
          tags: ['collection'],
          summary: 'One identified copy',
          params: idParams,
          response: { 200: z.object({ copy: copySchema }), ...collectionErrors },
        },
      },
      async (request) => {
        const copy = await context.db.withActor(requireAuth(request).actor, (scope) =>
          getCopy(scope, request.params.id),
        );
        if (!copy) throw notFound('Copy');
        return { copy };
      },
    );

    app.patch(
      '/copies/:id',
      {
        schema: {
          tags: ['collection'],
          summary: 'Relabel a copy, or give it a condition or place of its own',
          description:
            'Giving a copy its own finish, condition, language or location takes that one card out of its lot and puts it in the lot for what it now is. The copy keeps its id; `lotId` says where it went.',
          params: idParams,
          body: z.object({
            label: copyLabel.optional(),
            note: copyNote.optional(),
            finish: finishSchema.optional(),
            condition: conditionSchema.optional(),
            language: languageSchema.optional(),
            locationId: z.uuid().nullable().optional(),
          }),
          response: { 200: z.object({ copy: copySchema }), ...collectionErrors },
        },
      },
      async (request) => ({
        copy: await context.db.withActor(requireAuth(request).actor, (scope) =>
          updateCopy(scope, request.params.id, request.body),
        ),
      }),
    );

    app.delete(
      '/copies/:id',
      {
        schema: {
          tags: ['collection'],
          summary: 'Stop identifying a card as a particular copy',
          description: 'The card stays in its lot; the quantity does not change.',
          params: idParams,
          response: { 204: z.null(), ...collectionErrors },
        },
      },
      async (request, reply) => {
        const removed = await context.db.withActor(requireAuth(request).actor, (scope) =>
          deleteCopy(scope, request.params.id),
        );
        if (!removed) throw notFound('Copy');
        return reply.code(204).send(null);
      },
    );
  };
