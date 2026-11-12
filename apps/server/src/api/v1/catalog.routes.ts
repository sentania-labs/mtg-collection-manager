import { IMAGE_SIZES, LEGALITY_STATUSES } from '@arcana/domain';
import type { FastifyReply } from 'fastify';
import type { FastifyPluginAsyncZod } from 'fastify-type-provider-zod';
import { z } from 'zod';
import { ATTRIBUTION } from '../../catalog/attribution.js';
import { ImageUnavailableError } from '../../catalog/image-cache.js';
import {
  checkLegality,
  findPrintings,
  getCard,
  getCatalogStatus,
  getImageSource,
  getPrinting,
  listFormats,
  listPrintings,
  listSets,
  searchCards,
} from '../../catalog/queries.js';
import { AppError, notFound } from '../../platform/errors.js';
import type { ApiContext } from '../app.js';
import { signedIn } from '../auth.js';
import { errorResponse, errors } from '../schemas.js';

// Scryfall's ids. Any 8-4-4-4-12 hex id: they are not all version-4 UUIDs.
const catalogId = z.guid();

export const printingSchema = z.object({
  printingId: catalogId,
  oracleId: catalogId,
  name: z.string(),
  set: z.object({ code: z.string(), name: z.string() }),
  collectorNumber: z.string(),
  lang: z.string(),
  releasedAt: z.string().describe('YYYY-MM-DD'),
  rarity: z.string(),
  finishes: z.array(z.string()).describe('nonfoil, foil, etched'),
  games: z.array(z.string()).describe('paper, mtgo, arena'),
  digital: z.boolean(),
  promo: z.boolean(),
  promoTypes: z.array(z.string()),
  border: z.string(),
  frame: z.string(),
  frameEffects: z.array(z.string()),
  fullArt: z.boolean(),
  imageStatus: z.string().describe('missing, placeholder, lowres or highres_scan'),
  faces: z
    .array(z.object({ name: z.string(), artist: z.string().nullable(), image: z.boolean() }))
    .describe('One entry per side with its own picture. Fetch a picture from …/image?face=N'),
  prices: z
    .object({
      usd: z.string().nullable(),
      usdFoil: z.string().nullable(),
      usdEtched: z.string().nullable(),
      asOf: z.date().nullable(),
    })
    .describe('Scryfall’s daily estimate, as decimal strings. Not a quote.'),
  withdrawn: z.boolean().describe('Scryfall no longer lists this printing.'),
  replacedBy: catalogId.nullable().describe('The printing this one was merged into, if any.'),
});

const cardSummarySchema = z.object({
  oracleId: catalogId,
  name: z.string(),
  typeLine: z.string(),
  manaCost: z.string().nullable(),
  cmc: z.number(),
  colors: z.array(z.string()),
  colorIdentity: z.array(z.string()),
  layout: z.string(),
  extra: z.boolean().describe('A token, emblem or art card.'),
  printingCount: z.number().int(),
  printings: z.array(printingSchema).optional(),
});

const legalitySchema = z.enum(LEGALITY_STATUSES);

const cardDetailSchema = cardSummarySchema.extend({
  oracleText: z.string().nullable(),
  faces: z.array(
    z.object({
      name: z.string(),
      manaCost: z.string().nullable(),
      typeLine: z.string().nullable(),
      oracleText: z.string().nullable(),
      power: z.string().nullable(),
      toughness: z.string().nullable(),
      loyalty: z.string().nullable(),
      defense: z.string().nullable(),
    }),
  ),
  legalities: z.record(z.string(), legalitySchema),
  withdrawn: z.boolean(),
});

const flag = (fallback: 'true' | 'false') =>
  z
    .enum(['true', 'false'])
    .default(fallback)
    .transform((value) => value === 'true');

const formatName = z
  .string()
  .min(1)
  .max(40)
  .regex(/^[a-z0-9_]+$/);

/** With printings attached, a page of cards is kept short: a basic land has hundreds. */
const MAX_CARDS_WITH_PRINTINGS = 10;

const catalogErrors = { 401: errors[401] } as const;

/**
 * The card catalog: card data from Scryfall, searched and served locally.
 *
 * Any signed-in account may read it. It is the same for everyone and holds
 * nothing that belongs to an account. Scryfall's terms rule out charging for
 * access to it; accounts here are free and created by the administrator.
 */
export const catalogRoutes =
  (context: ApiContext): FastifyPluginAsyncZod =>
  // eslint-disable-next-line @typescript-eslint/require-await
  async (app) => {
    const db = context.db.global;
    app.addHook('onRequest', signedIn);

    app.get(
      '/status',
      {
        schema: {
          tags: ['catalog'],
          summary: 'How current the card data is, and who to credit for it',
          response: {
            200: z.object({
              dataAsOf: z.date().nullable(),
              lastCheckedAt: z.date().nullable(),
              syncing: z.boolean(),
              sets: z.number().int(),
              cards: z.number().int(),
              printings: z.number().int(),
              attribution: z.object({
                source: z.string(),
                sourceUrl: z.string(),
                notice: z.string(),
                fanContentNotice: z.string(),
              }),
            }),
            ...catalogErrors,
          },
        },
      },
      async () => ({ ...(await getCatalogStatus(db)), attribution: ATTRIBUTION }),
    );

    app.get(
      '/cards',
      {
        schema: {
          tags: ['catalog'],
          summary: 'Search cards',
          description:
            'Matches part of a name, ignoring case, accents and punctuation: "force of w" finds Force of Will. Exact names come first, then names that start with what was typed, then names that contain it. When nothing contains it, the nearest names are returned instead and `fuzzy` is true. The other filters narrow the result and can be used without a name.',
          querystring: z.object({
            q: z.string().trim().min(1).max(200).optional().describe('Part of a card name.'),
            text: z.string().trim().min(1).max(200).optional().describe('Words in the rules text.'),
            type: z.string().trim().min(1).max(100).optional().describe('Part of the type line.'),
            format: formatName.optional().describe('Only cards playable in this format.'),
            extras: flag('true').describe('Include tokens, emblems and art cards.'),
            include: z
              .enum(['printings'])
              .optional()
              .describe(
                `Attach every printing to each card. The page is then at most ${MAX_CARDS_WITH_PRINTINGS} cards.`,
              ),
            limit: z.coerce.number().int().min(1).max(50).default(20),
            offset: z.coerce.number().int().min(0).max(10_000).default(0),
          }),
          response: {
            200: z.object({
              cards: z.array(cardSummarySchema),
              hasMore: z.boolean(),
              fuzzy: z.boolean(),
            }),
            400: errors[400],
            ...catalogErrors,
          },
        },
      },
      async (request) => {
        const { include, limit, ...search } = request.query;
        const includePrintings = include === 'printings';
        return searchCards(db, {
          ...search,
          includePrintings,
          limit: includePrintings ? Math.min(limit, MAX_CARDS_WITH_PRINTINGS) : limit,
        });
      },
    );

    app.get(
      '/cards/:oracleId',
      {
        schema: {
          tags: ['catalog'],
          summary: 'One card, with its rules text and its legality in every format',
          params: z.object({ oracleId: catalogId }),
          response: {
            200: z.object({ card: cardDetailSchema }),
            400: errors[400],
            404: errors[404],
            ...catalogErrors,
          },
        },
      },
      async (request) => {
        const card = await getCard(db, request.params.oracleId);
        if (!card) throw notFound('Card');
        return { card };
      },
    );

    app.get(
      '/cards/:oracleId/printings',
      {
        schema: {
          tags: ['catalog'],
          summary: 'Every printing of a card, newest first',
          params: z.object({ oracleId: catalogId }),
          response: {
            200: z.object({ printings: z.array(printingSchema) }),
            400: errors[400],
            404: errors[404],
            ...catalogErrors,
          },
        },
      },
      async (request) => {
        const printings = await listPrintings(db, request.params.oracleId);
        if (!printings) throw notFound('Card');
        return { printings };
      },
    );

    app.get(
      '/printings',
      {
        schema: {
          tags: ['catalog'],
          summary: 'Find a printing by its set code and collector number',
          querystring: z.object({
            set: z.string().trim().min(1).max(16),
            number: z.string().trim().min(1).max(32),
            lang: z.string().trim().min(2).max(8).optional(),
          }),
          response: {
            200: z.object({ printings: z.array(printingSchema) }),
            400: errors[400],
            ...catalogErrors,
          },
        },
      },
      async (request) => ({ printings: await findPrintings(db, request.query) }),
    );

    app.get(
      '/printings/:printingId',
      {
        schema: {
          tags: ['catalog'],
          summary: 'One printing',
          params: z.object({ printingId: catalogId }),
          response: {
            200: z.object({ printing: printingSchema }),
            400: errors[400],
            404: errors[404],
            ...catalogErrors,
          },
        },
      },
      async (request) => {
        const printing = await getPrinting(db, request.params.printingId);
        if (!printing) throw notFound('Printing');
        return { printing };
      },
    );

    app.get(
      '/printings/:printingId/image',
      {
        schema: {
          tags: ['catalog'],
          summary: 'The picture of a printing',
          description:
            'The whole card, unaltered, as Scryfall publishes it: small is 146×204, normal 488×680, large 672×936. Fetched from Scryfall the first time it is asked for and served from Arcana’s own cache after that. The body is the image (WEBP or JPEG), not JSON.',
          params: z.object({ printingId: catalogId }),
          querystring: z.object({
            size: z.enum(IMAGE_SIZES).default('normal'),
            face: z.coerce.number().int().min(0).max(7).default(0).describe('0 is the front.'),
          }),
          response: {
            400: errors[400],
            404: errors[404],
            503: errorResponse.describe('The image could not be fetched from Scryfall just now.'),
            ...catalogErrors,
          },
        },
      },
      async (request, reply) => {
        const { printingId } = request.params;
        const { size, face } = request.query;
        const source = await getImageSource(db, printingId, face, size);
        if (!source.found) throw notFound('Printing');
        if (source.url === undefined) throw notFound('Image');

        let image;
        try {
          image = await context.images.get({ printingId, face, size, url: source.url });
        } catch (error) {
          if (error instanceof ImageUnavailableError) {
            throw new AppError(503, 'image_unavailable', error.message, undefined, {
              'retry-after': '60',
            });
          }
          throw error;
        }
        // The body is an image, which the JSON response schemas do not describe.
        const raw: FastifyReply = reply;
        void raw
          .header('etag', image.etag)
          // The picture for an address never changes; a new scan gets a new etag.
          .header('cache-control', 'private, max-age=86400')
          .header('x-content-type-options', 'nosniff');
        if (request.headers['if-none-match'] === image.etag) return raw.code(304).send();
        return raw.type(image.contentType).send(image.bytes);
      },
    );

    app.get(
      '/sets',
      {
        schema: {
          tags: ['catalog'],
          summary: 'Every set, newest first',
          response: {
            200: z.object({
              sets: z.array(
                z.object({
                  code: z.string(),
                  name: z.string(),
                  setType: z.string(),
                  releasedAt: z.string().nullable(),
                  printingCount: z.number().int(),
                }),
              ),
            }),
            ...catalogErrors,
          },
        },
      },
      async () => ({ sets: await listSets(db) }),
    );

    app.get(
      '/formats',
      {
        schema: {
          tags: ['catalog'],
          summary: 'The formats the catalog has legality for',
          response: { 200: z.object({ formats: z.array(z.string()) }), ...catalogErrors },
        },
      },
      async () => ({ formats: await listFormats(db) }),
    );

    app.post(
      '/legality',
      {
        schema: {
          tags: ['catalog'],
          summary: 'What one format says about a list of cards',
          description:
            'For checking a deck. Each card comes back as legal, not_legal, restricted or banned. This is the card’s own status only: deck-level rules such as copy limits are not checked here.',
          body: z.object({
            format: formatName,
            oracleIds: z.array(catalogId).min(1).max(500),
          }),
          response: {
            200: z.object({
              format: z.string(),
              cards: z.array(
                z.object({ oracleId: catalogId, name: z.string(), status: legalitySchema }),
              ),
              unknown: z.array(catalogId).describe('Ids that are not in the catalog.'),
            }),
            400: errors[400],
            404: errors[404],
            ...catalogErrors,
          },
        },
      },
      async (request) => {
        const result = await checkLegality(db, request.body.format, request.body.oracleIds);
        if (!result) throw notFound('Format');
        return result;
      },
    );
  };
