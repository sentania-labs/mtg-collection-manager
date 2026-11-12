import { LEGALITY_STATUSES, MAX_DECK_ENTRIES, MAX_DECK_ENTRY_QUANTITY } from '@arcana/domain';
import type { FastifyPluginAsyncZod } from 'fastify-type-provider-zod';
import { z } from 'zod';
import {
  addDeckCard,
  createDeck,
  deckUsage,
  deleteDeck,
  discardDeckChanges,
  exportDeckText,
  getDeck,
  importDeckText,
  listDeckFormats,
  listDecks,
  removeDeckCard,
  replaceDeckList,
  searchDeckCards,
  setDeckCard,
  undeleteDeck,
  updateDeck,
} from '../../decks/decks.js';
import {
  compareVersions,
  getRevision,
  getRevisionAsOf,
  listRevisions,
  renameRevision,
  restoreRevision,
  saveRevision,
} from '../../decks/revisions.js';
import type { ApiContext } from '../app.js';
import { requireAuth, signedIn } from '../auth.js';
import { errors, idParams } from '../schemas.js';
import {
  cardParams,
  changeSummarySchema,
  comparisonSchema,
  deckFormat,
  deckName,
  deckSchema,
  deckSummarySchema,
  revisionDetailSchema,
  revisionName,
  revisionNote,
  revisionNumber,
  revisionParams,
  revisionSchema,
  revisionViewSchema,
  zoneQuantity,
  zoneSchema,
} from './decks.schemas.js';
import { catalogId } from './inventory.schemas.js';

const deckErrors = { 400: errors[400], 401: errors[401], 404: errors[404], 409: errors[409] };

/** The most text one pasted list may be. A hundred-card list is a few kilobytes. */
const MAX_LIST_TEXT = 50_000;
/**
 * The most bytes a request that carries a whole list may be: a pasted list
 * at its longest, in characters that take four bytes each, or a thousand
 * cards as JSON. Every other request keeps the 64 KB limit.
 */
const MAX_LIST_REQUEST_BYTES = 512 * 1024;

const versionRef = z
  .union([z.literal('current'), revisionNumber])
  .describe('A revision’s number, or `current` for the list being worked on.');

/**
 * Decks and their history. Every route here reads and writes the caller's
 * own decks and nobody else's; another account's deck is answered 404, the
 * same as one that does not exist.
 *
 * A deck has two kinds of list. Its working list is what it holds right now:
 * the routes under `/cards` change it, and every change is kept at once. Its
 * revisions are immutable snapshots of that list: the routes under
 * `/revisions` take, read, name and restore them, and `/compare` compares
 * any two.
 */
export const deckRoutes =
  (context: ApiContext): FastifyPluginAsyncZod =>
  // eslint-disable-next-line @typescript-eslint/require-await
  async (app) => {
    app.addHook('onRequest', signedIn);
    const { db } = context;

    app.get(
      '',
      {
        schema: {
          tags: ['decks'],
          summary: 'Your decks',
          description: 'Most recently changed first. Deleted decks are left out.',
          response: { 200: z.object({ decks: z.array(deckSummarySchema) }), 401: errors[401] },
        },
      },
      async (request) => ({ decks: await db.withActor(requireAuth(request).actor, listDecks) }),
    );

    app.post(
      '',
      {
        schema: {
          tags: ['decks'],
          summary: 'Create a deck',
          body: z.object({ name: deckName, format: deckFormat.default('legacy') }),
          response: { 201: z.object({ deck: deckSchema }), ...deckErrors },
        },
      },
      async (request, reply) => {
        const deck = await db.withActor(requireAuth(request).actor, (scope) =>
          createDeck(scope, request.body),
        );
        return reply.code(201).send({ deck });
      },
    );

    app.get(
      '/formats',
      {
        schema: {
          tags: ['decks'],
          summary: 'The formats a deck can be built for',
          description:
            'In the order they are offered. `deckRules` says whether a whole deck is checked for the format (sixty-card constructed formats) or only its cards one by one.',
          response: {
            200: z.object({
              formats: z.array(
                z.object({
                  format: z.string(),
                  name: z.string(),
                  deckRules: z.boolean(),
                  inCatalog: z.boolean().describe('Whether the card data has legality for it yet.'),
                }),
              ),
            }),
            401: errors[401],
          },
        },
      },
      async (request) => ({
        formats: await db.withActor(requireAuth(request).actor, listDeckFormats),
      }),
    );

    app.post(
      '/usage',
      {
        schema: {
          tags: ['decks'],
          summary: 'Which of your decks use some cards',
          description:
            'For the collection’s “In decks”. Counted from each deck’s list as it is now. A deck does not reserve the cards it names: the same copies can be in two decks.',
          body: z.object({ oracleIds: z.array(catalogId).min(1).max(500) }),
          response: {
            200: z.object({
              cards: z.array(
                z.object({
                  oracleId: catalogId,
                  decks: z.array(
                    z.object({
                      id: z.uuid(),
                      name: z.string(),
                      main: z.number().int(),
                      side: z.number().int(),
                    }),
                  ),
                }),
              ),
            }),
            400: errors[400],
            401: errors[401],
          },
        },
      },
      async (request) => ({
        cards: await db.withActor(requireAuth(request).actor, (scope) =>
          deckUsage(scope, request.body.oracleIds),
        ),
      }),
    );

    app.get(
      '/:id',
      {
        schema: {
          tags: ['decks'],
          summary: 'One deck, with its list',
          description:
            'Everything the editor shows: each card with the printing chosen, what the format says about it and how many you own; how the list differs from the latest revision; the format check; and what the deck needs that you do not own.',
          params: idParams,
          response: { 200: z.object({ deck: deckSchema }), ...deckErrors },
        },
      },
      async (request) => ({
        deck: await db.withActor(requireAuth(request).actor, (scope) =>
          getDeck(scope, request.params.id),
        ),
      }),
    );

    app.patch(
      '/:id',
      {
        schema: {
          tags: ['decks'],
          summary: 'Rename a deck or change its format',
          params: idParams,
          body: z.object({ name: deckName.optional(), format: deckFormat.optional() }),
          response: { 200: z.object({ deck: deckSchema }), ...deckErrors },
        },
      },
      async (request) => ({
        deck: await db.withActor(requireAuth(request).actor, (scope) =>
          updateDeck(scope, request.params.id, request.body),
        ),
      }),
    );

    app.delete(
      '/:id',
      {
        schema: {
          tags: ['decks'],
          summary: 'Delete a deck',
          description:
            'The deck and its revisions are kept, out of sight, so that `POST /decks/{id}/undelete` can bring it back exactly as it was.',
          params: idParams,
          response: { 204: z.null(), ...deckErrors },
        },
      },
      async (request, reply) => {
        await db.withActor(requireAuth(request).actor, (scope) =>
          deleteDeck(scope, request.params.id),
        );
        return reply.code(204).send(null);
      },
    );

    app.post(
      '/:id/undelete',
      {
        schema: {
          tags: ['decks'],
          summary: 'Bring a deleted deck back',
          params: idParams,
          response: { 200: z.object({ deck: deckSchema }), ...deckErrors },
        },
      },
      async (request) => ({
        deck: await db.withActor(requireAuth(request).actor, (scope) =>
          undeleteDeck(scope, request.params.id),
        ),
      }),
    );

    app.get(
      '/:id/search',
      {
        schema: {
          tags: ['decks'],
          summary: 'Find cards to add to a deck',
          description:
            'The catalog search by part of a name, with what this deck’s format says about each card, how many you own, and how many the deck already holds. Tokens, emblems and art cards are left out.',
          params: idParams,
          querystring: z.object({
            q: z.string().trim().min(1).max(200),
            limit: z.coerce.number().int().min(1).max(50).default(8),
          }),
          response: {
            200: z.object({
              cards: z.array(
                z.object({
                  oracleId: catalogId,
                  name: z.string(),
                  typeLine: z.string(),
                  manaCost: z.string().nullable(),
                  cmc: z.number(),
                  colors: z.array(z.string()),
                  legality: z.enum(LEGALITY_STATUSES).nullable(),
                  owned: z.number().int(),
                  main: z.number().int(),
                  side: z.number().int(),
                }),
              ),
              hasMore: z.boolean(),
              fuzzy: z.boolean().describe('Nothing matched as typed; these are the nearest names.'),
            }),
            ...deckErrors,
          },
        },
      },
      async (request) =>
        db.withActor(requireAuth(request).actor, (scope) =>
          searchDeckCards(scope, request.params.id, request.query),
        ),
    );

    app.post(
      '/:id/cards',
      {
        schema: {
          tags: ['decks'],
          summary: 'Add copies of a card to a deck',
          description:
            'Adds to what the zone already holds. A printing given here becomes the card’s printing in the whole deck; left out, the card keeps the one it has.',
          params: idParams,
          body: z.object({
            oracleId: catalogId,
            zone: zoneSchema.default('main'),
            quantity: z.number().int().min(1).max(MAX_DECK_ENTRY_QUANTITY).default(1),
            printingId: catalogId.nullable().optional().describe('Null: any printing.'),
          }),
          response: { 200: z.object({ deck: deckSchema }), ...deckErrors },
        },
      },
      async (request) => ({
        deck: await db.withActor(requireAuth(request).actor, (scope) =>
          addDeckCard(scope, request.params.id, request.body),
        ),
      }),
    );

    app.put(
      '/:id/cards',
      {
        bodyLimit: MAX_LIST_REQUEST_BYTES,
        schema: {
          tags: ['decks'],
          summary: 'Replace a deck’s whole list',
          description:
            'The list becomes exactly these cards. Unsaved changes are saved as an automatic revision first, so replacing a list never loses work. `saveUnsaved: false` skips that; it is for undoing a change just made, where a revision of what is being undone would only be clutter.',
          params: idParams,
          body: z.object({
            cards: z
              .array(
                z.object({
                  oracleId: catalogId,
                  zone: zoneSchema.default('main'),
                  quantity: z.number().int().min(1).max(MAX_DECK_ENTRY_QUANTITY),
                  printingId: catalogId.nullable().default(null),
                }),
              )
              .max(MAX_DECK_ENTRIES),
            saveUnsaved: z.boolean().default(true),
          }),
          response: {
            200: z.object({ deck: deckSchema, autoSaved: revisionSchema.nullable() }),
            ...deckErrors,
          },
        },
      },
      async (request) =>
        db.withActor(requireAuth(request).actor, (scope) =>
          replaceDeckList(scope, request.params.id, request.body),
        ),
    );

    app.patch(
      '/:id/cards/:oracleId',
      {
        schema: {
          tags: ['decks'],
          summary: 'Set a card’s copies in each zone, or its printing',
          description:
            'Says what the deck should hold, not what to add: `{ "main": 3 }` makes it three in the main deck however many there were. What is left out stays as it is; zero takes the card out of a zone. Moving a card to the sideboard is `{ "main": 0, "side": 4 }`. One printing is chosen per card per deck, so `printingId` applies to both zones. Sending the same request twice changes nothing the second time.',
          params: cardParams,
          body: z.object({
            main: zoneQuantity.optional(),
            side: zoneQuantity.optional(),
            printingId: catalogId.nullable().optional().describe('Null: any printing.'),
          }),
          response: { 200: z.object({ deck: deckSchema }), ...deckErrors },
        },
      },
      async (request) => ({
        deck: await db.withActor(requireAuth(request).actor, (scope) =>
          setDeckCard(scope, request.params.id, request.params.oracleId, request.body),
        ),
      }),
    );

    app.delete(
      '/:id/cards/:oracleId',
      {
        schema: {
          tags: ['decks'],
          summary: 'Take a card out of a deck',
          description: 'Both zones. A card that is not in the deck is no error.',
          params: cardParams,
          response: { 200: z.object({ deck: deckSchema }), ...deckErrors },
        },
      },
      async (request) => ({
        deck: await db.withActor(requireAuth(request).actor, (scope) =>
          removeDeckCard(scope, request.params.id, request.params.oracleId),
        ),
      }),
    );

    app.post(
      '/:id/discard',
      {
        schema: {
          tags: ['decks'],
          summary: 'Discard the changes made since the latest revision',
          description:
            'The list goes back to the latest revision. Answered 409 for a deck with no revision.',
          params: idParams,
          response: { 200: z.object({ deck: deckSchema }), ...deckErrors },
        },
      },
      async (request) => ({
        deck: await db.withActor(requireAuth(request).actor, (scope) =>
          discardDeckChanges(scope, request.params.id),
        ),
      }),
    );

    app.post(
      '/:id/import',
      {
        bodyLimit: MAX_LIST_REQUEST_BYTES,
        schema: {
          tags: ['decks'],
          summary: 'Read a pasted list into a deck',
          description:
            'One card per line: `4 Brainstorm`, `4 Force of Will (ALL) 28`. The sideboard starts at a line that says `Sideboard`, or at the first blank line; `SB: 2 Null Rod` is a sideboard line anywhere. `add` adds the cards to the list. `replace` makes the list exactly what was pasted, after saving any unsaved changes as an automatic revision. Lines that name no known card are reported in `unrecognised` and the rest are applied; when no line names a card the answer is 400 `no_cards`. A printing is used only when the line names exactly one printing of its card.',
          params: idParams,
          body: z.object({
            text: z.string().max(MAX_LIST_TEXT),
            mode: z.enum(['add', 'replace']).default('add'),
          }),
          response: {
            200: z.object({
              deck: deckSchema,
              imported: z.object({ cards: z.number().int(), lines: z.number().int() }),
              unrecognised: z.array(
                z.object({ line: z.number().int(), text: z.string(), message: z.string() }),
              ),
              ignored: z.number().int().describe('Lines left out on purpose: a maybeboard.'),
              autoSaved: revisionSchema.nullable(),
            }),
            ...deckErrors,
          },
        },
      },
      async (request) =>
        db.withActor(requireAuth(request).actor, (scope) =>
          importDeckText(scope, request.params.id, request.body),
        ),
    );

    app.get(
      '/:id/export',
      {
        schema: {
          tags: ['decks'],
          summary: 'A deck’s list as text',
          description:
            'The plain list most deck tools read: main deck, a blank line, `Sideboard`, sideboard. A card with a printing chosen is written with its set code and collector number. Importing the text gives the same list back. With `revision`, that revision’s list.',
          params: idParams,
          querystring: z.object({ revision: revisionNumber.optional() }),
          response: {
            200: z.object({
              name: z.string(),
              revision: z.number().int().nullable(),
              text: z.string(),
            }),
            ...deckErrors,
          },
        },
      },
      async (request) =>
        db.withActor(requireAuth(request).actor, (scope) =>
          exportDeckText(scope, request.params.id, request.query.revision),
        ),
    );

    app.get(
      '/:id/revisions',
      {
        schema: {
          tags: ['deck history'],
          summary: 'A deck’s revisions, newest first',
          description:
            'Each with what it changed from the one before. `current` is the list being worked on, for the row above them.',
          params: idParams,
          querystring: z.object({
            limit: z.coerce.number().int().min(1).max(200).default(50),
            offset: z.coerce.number().int().min(0).max(1_000_000).default(0),
          }),
          response: {
            200: z.object({
              deck: deckSummarySchema,
              current: z.object({
                dirty: z.boolean(),
                mainCount: z.number().int(),
                sideCount: z.number().int(),
                listChangedAt: z.date(),
                changes: changeSummarySchema.nullable(),
              }),
              revisions: z.array(
                revisionViewSchema.extend({ changes: changeSummarySchema.nullable() }),
              ),
              hasMore: z.boolean(),
            }),
            ...deckErrors,
          },
        },
      },
      async (request) =>
        db.withActor(requireAuth(request).actor, (scope) =>
          listRevisions(scope, request.params.id, request.query),
        ),
    );

    app.post(
      '/:id/revisions',
      {
        schema: {
          tags: ['deck history'],
          summary: 'Save a revision',
          description:
            'An immutable snapshot of the list as it is now, with a name if one is given. Answered 409 `no_changes` when the list is the one the latest revision already holds.',
          params: idParams,
          body: z
            .object({ name: revisionName.optional(), note: revisionNote.optional() })
            .default({}),
          response: {
            201: z.object({ deck: deckSchema, revision: revisionSchema }),
            ...deckErrors,
          },
        },
      },
      async (request, reply) => {
        const saved = await db.withActor(requireAuth(request).actor, (scope) =>
          saveRevision(scope, request.params.id, request.body),
        );
        return reply.code(201).send(saved);
      },
    );

    app.get(
      '/:id/revisions/as-of',
      {
        schema: {
          tags: ['deck history'],
          summary: 'The deck as it was at a moment',
          description:
            'The latest revision made at or before `at`. For “as it was on a date”, send the end of that day in the viewer’s own time zone. Answered 404 `no_revision_then` when the deck had no revision yet; `details.firstRevisionAt` says when its first was made.',
          params: idParams,
          querystring: z.object({
            at: z.iso
              .datetime({ offset: true })
              .describe('A moment, with its offset: 2026-09-29T23:59:59-05:00'),
          }),
          response: { 200: revisionDetailSchema, ...deckErrors },
        },
      },
      async (request) =>
        db.withActor(requireAuth(request).actor, (scope) =>
          getRevisionAsOf(scope, request.params.id, new Date(request.query.at)),
        ),
    );

    app.get(
      '/:id/revisions/:number',
      {
        schema: {
          tags: ['deck history'],
          summary: 'One revision, with its whole list',
          params: revisionParams,
          response: { 200: revisionDetailSchema, ...deckErrors },
        },
      },
      async (request) =>
        db.withActor(requireAuth(request).actor, (scope) =>
          getRevision(scope, request.params.id, request.params.number),
        ),
    );

    app.patch(
      '/:id/revisions/:number',
      {
        schema: {
          tags: ['deck history'],
          summary: 'Name a revision, or change its note',
          description:
            'The name and the note are the only things about a revision that can change. Null takes one away.',
          params: revisionParams,
          body: z.object({ name: revisionName.optional(), note: revisionNote.optional() }),
          response: { 200: z.object({ revision: revisionViewSchema }), ...deckErrors },
        },
      },
      async (request) => ({
        revision: await db.withActor(requireAuth(request).actor, (scope) =>
          renameRevision(scope, request.params.id, request.params.number, request.body),
        ),
      }),
    );

    app.post(
      '/:id/revisions/:number/restore',
      {
        schema: {
          tags: ['deck history'],
          summary: 'Restore a revision as a new revision',
          description:
            'The revision’s list becomes the deck’s list, as a new revision on top of the history. No existing revision changes. Unsaved changes are saved as an automatic revision first (`autoSaved`). Answered 409 `already_current` when the deck already holds that list.',
          params: revisionParams,
          response: {
            200: z.object({
              deck: deckSchema,
              revision: revisionSchema,
              autoSaved: revisionSchema.nullable(),
            }),
            ...deckErrors,
          },
        },
      },
      async (request) =>
        db.withActor(requireAuth(request).actor, (scope) =>
          restoreRevision(scope, request.params.id, request.params.number),
        ),
    );

    app.get(
      '/:id/compare',
      {
        schema: {
          tags: ['deck history'],
          summary: 'Compare any two versions of a deck',
          description:
            'Two revisions, or a revision and the list being worked on. Every card on either side comes back, unchanged ones included, with its copies on each side and what happened to it: added, removed, changed (another quantity), or printing (the same quantity, another printing). The same rows serve a side-by-side and a unified reading.',
          params: idParams,
          querystring: z.object({ from: versionRef, to: versionRef.default('current') }),
          response: { 200: comparisonSchema, ...deckErrors },
        },
      },
      async (request) =>
        db.withActor(requireAuth(request).actor, (scope) =>
          compareVersions(scope, request.params.id, request.query.from, request.query.to),
        ),
    );
  };
