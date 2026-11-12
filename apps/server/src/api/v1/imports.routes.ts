import {
  IMPORT_FORMATS,
  IMPORT_ISSUES,
  IMPORT_MODES,
  IMPORT_ROW_STATUSES,
  MAX_IMPORT_LINES,
} from '@arcana/domain';
import type { FastifyPluginAsyncZod } from 'fastify-type-provider-zod';
import { z } from 'zod';
import { listPrintingsOfCards } from '../../catalog/queries.js';
import {
  commitImport,
  discardImport,
  fixImportRow,
  getImport,
  listImportRows,
  listImports,
  previewImport,
  ROW_FILTERS,
  rowCandidateCards,
  undoImport,
  updateImport,
} from '../../inventory/imports.js';
import { AppError, notFound } from '../../platform/errors.js';
import type { ApiContext } from '../app.js';
import { requireAuth, signedIn } from '../auth.js';
import { errors, idParams } from '../schemas.js';
import { printingSchema } from './catalog.routes.js';
import {
  catalogId,
  conditionSchema,
  finishSchema,
  languageSchema,
  locationRef,
} from './inventory.schemas.js';

/** The most text one import may carry. A ManaBox line is about 150 bytes. */
const MAX_IMPORT_BYTES = 8 * 1024 * 1024;
/**
 * The request that carries it. The text travels as a JSON string, where every
 * quote and line end is two bytes: a Moxfield export, all quoted fields, grows
 * by a quarter.
 */
const MAX_IMPORT_REQUEST_BYTES = 12 * 1024 * 1024;

const importErrors = { 400: errors[400], 401: errors[401], 404: errors[404], 409: errors[409] };

const summarySchema = z
  .object({
    lines: z.number().int(),
    new: z.number().int().describe('Lines whose cards start a lot.'),
    merge: z.number().int().describe('Lines that change the quantity of cards already owned.'),
    unchanged: z
      .number()
      .int()
      .describe('`set` mode: lines whose cards are already owned in exactly that quantity.'),
    combined: z.number().int().describe('Lines that repeat an earlier line and are counted on it.'),
    needsPrinting: z.number().int(),
    problem: z.number().int(),
    cardsAdded: z.number().int(),
    cardsRemoved: z.number().int().describe('`set` mode only.'),
    delta: z.number().int().describe('cardsAdded − cardsRemoved.'),
    lotsChanged: z.number().int().describe('0 means committing would change nothing.'),
    collectionBefore: z.number().int(),
    collectionAfter: z.number().int(),
    skipped: z.number().int().optional().describe('Committed imports: lines left out.'),
    printings: z.number().int().optional().describe('Committed imports: printings touched.'),
  })
  .describe(
    'Every line is counted in exactly one of new, merge, unchanged, combined, needsPrinting and problem.',
  );

const importSchema = z.object({
  id: z.uuid(),
  number: z.number().int().nullable().describe('“Import #3”. Null until committed.'),
  status: z.enum(['preview', 'committed', 'undone']),
  format: z.enum(IMPORT_FORMATS),
  filename: z.string().nullable(),
  mode: z.enum(IMPORT_MODES),
  location: locationRef.nullable().describe('Where the cards go. Null: nowhere in particular.'),
  summary: summarySchema,
  locations: z
    .object({
      toCreate: z
        .array(z.string())
        .describe(
          'A preview: locations the file names that you do not have, which committing makes.',
        ),
      created: z
        .array(z.object({ id: z.uuid(), name: z.string() }))
        .describe('A committed import: the locations it made.'),
      removed: z
        .array(z.string())
        .describe('An undone import: of those, the ones removed because nothing was left in them.'),
    })
    .describe('Locations the file’s own lines named that you did not have.'),
  duplicateOf: z
    .object({ id: z.uuid(), number: z.number().int(), committedAt: z.date() })
    .nullable()
    .describe('An earlier import of this exact file that is still in the collection.'),
  createdAt: z.date(),
  committedAt: z.date().nullable(),
  undoneAt: z.date().nullable(),
});

const suggestionSchema = z.discriminatedUnion('kind', [
  z.object({ kind: z.literal('card'), oracleId: catalogId, name: z.string() }),
  z.object({ kind: z.literal('finish'), finish: finishSchema }),
  z.object({ kind: z.literal('condition'), condition: conditionSchema }),
  z.object({ kind: z.literal('language'), language: z.string() }),
]);

const fixSchema = z.object({
  oracleId: catalogId.optional(),
  printingId: catalogId.optional(),
  finish: finishSchema.optional(),
  condition: conditionSchema.optional(),
  language: z.string().optional(),
});

const rowSchema = z.object({
  line: z.number().int().describe('The line of the file, counted from 1.'),
  text: z.string().describe('The line as it is in the file.'),
  file: z
    .object({
      name: z.string(),
      set: z.string(),
      collectorNumber: z.string(),
      quantity: z.string(),
      finish: z.string(),
      condition: z.string(),
      language: z.string(),
      location: z.string().describe('The location the file gives for the line. Empty: none.'),
    })
    .describe('What the file says, as it says it.'),
  destination: z
    .object({
      id: z
        .uuid()
        .nullable()
        .describe('Null while the location is yet to be made, or for nowhere.'),
      name: z.string().nullable().describe('Null: nowhere in particular.'),
      fromFile: z.boolean().describe('The file named the place; false: the import’s own choice.'),
      willCreate: z.boolean().describe('The location does not exist yet; committing makes it.'),
    })
    .nullable()
    .describe('Where this line’s cards go. Null for a line that is skipped.'),
  status: z.enum(IMPORT_ROW_STATUSES),
  combinedInto: z
    .number()
    .int()
    .nullable()
    .describe('The earlier line this one repeats. Its quantity is counted there.'),
  card: z.object({ oracleId: catalogId, name: z.string() }).nullable(),
  printing: z
    .object({
      printingId: catalogId,
      set: z.object({ code: z.string(), name: z.string() }),
      collectorNumber: z.string(),
      lang: z.string(),
      releasedAt: z.string(),
      finishes: z.array(z.string()),
    })
    .nullable(),
  finish: finishSchema.nullable(),
  condition: conditionSchema.nullable(),
  language: z.string().nullable(),
  quantity: z.number().int().nullable(),
  issue: z.enum(IMPORT_ISSUES).nullable(),
  message: z.string().nullable().describe('The issue in words. No full stop.'),
  suggestion: suggestionSchema
    .nullable()
    .describe('A fix on offer. Accept it by sending the same field as the line’s fix.'),
  fix: fixSchema.describe('What you chose for this line. Empty when nothing was.'),
  lotId: z.uuid().nullable(),
  owned: z
    .number()
    .int()
    .nullable()
    .describe('What you hold of these cards in this place before the import.'),
  effectiveQuantity: z
    .number()
    .int()
    .nullable()
    .describe('This line’s quantity plus the lines combined into it.'),
  delta: z.number().int().describe('The change this line makes to the quantity owned.'),
});

const lineParams = z.object({ id: z.uuid(), line: z.coerce.number().int().min(1) });

/**
 * Importing a collection, in two steps: preview a file, then commit the
 * preview. Every route here reads and writes the caller's own imports and
 * nobody else's; another account's import is answered 404, the same as one
 * that does not exist.
 */
export const importRoutes =
  (context: ApiContext): FastifyPluginAsyncZod =>
  // eslint-disable-next-line @typescript-eslint/require-await
  async (app) => {
    app.addHook('onRequest', signedIn);

    app.get(
      '',
      {
        schema: {
          tags: ['imports'],
          summary: 'Your imports, newest first',
          description:
            'Imports that were committed, including ones since undone. With `previews=true`, previews not yet committed are listed too, first.',
          querystring: z.object({
            previews: z
              .enum(['true', 'false'])
              .default('false')
              .transform((value) => value === 'true'),
            limit: z.coerce.number().int().min(1).max(200).default(50),
          }),
          response: { 200: z.object({ imports: z.array(importSchema) }), 401: errors[401] },
        },
      },
      async (request) => ({
        imports: await context.db.withActor(requireAuth(request).actor, (scope) =>
          listImports(scope, request.query),
        ),
      }),
    );

    app.post(
      '',
      {
        // A whole collection as text, where every other request is a few fields.
        bodyLimit: MAX_IMPORT_REQUEST_BYTES,
        schema: {
          tags: ['imports'],
          summary: 'Preview a file',
          description: `Reads a ManaBox CSV, a Moxfield collection CSV or a plain card list (“4 Brainstorm (MMQ) 61”) of at most ${MAX_IMPORT_LINES} lines, and works out what importing it would do. Nothing in the collection changes. Every line comes back classified: new, merge, needs_printing or problem. A file that cannot be read at all is refused with 400 and a code that says why: import_empty, import_no_cards, import_unrecognised_columns or import_too_many_lines.`,
          body: z.object({
            text: z.string().min(1).max(MAX_IMPORT_BYTES).describe('The file’s contents.'),
            format: z
              .enum(['auto', ...IMPORT_FORMATS])
              .default('auto')
              .describe('auto tells the format from the first line.'),
            filename: z.string().trim().min(1).max(255).nullable().default(null),
            mode: z
              .enum(IMPORT_MODES)
              .default('add')
              .describe(
                'add: add the file’s quantities to what you own. set: make what you own match the file, for the cards in it.',
              ),
            locationId: z
              .uuid()
              .nullable()
              .default(null)
              .describe('Where the cards go. Null: nowhere in particular.'),
          }),
          response: { 201: z.object({ import: importSchema }), ...importErrors },
        },
      },
      async (request, reply) => {
        const preview = await context.db.withActor(requireAuth(request).actor, (scope) =>
          previewImport(scope, request.body),
        );
        return reply.code(201).send({ import: preview });
      },
    );

    app.get(
      '/:id',
      {
        schema: {
          tags: ['imports'],
          summary: 'One import, with its counts',
          params: idParams,
          response: { 200: z.object({ import: importSchema }), ...importErrors },
        },
      },
      async (request) => {
        const found = await context.db.withActor(requireAuth(request).actor, (scope) =>
          getImport(scope, request.params.id),
        );
        if (!found) throw notFound('Import');
        return { import: found };
      },
    );

    app.patch(
      '/:id',
      {
        schema: {
          tags: ['imports'],
          summary: 'Change how a preview would be applied',
          description:
            'Changes the mode or the location of a preview and works out again what it would do. A committed import does not change.',
          params: idParams,
          body: z.object({
            mode: z.enum(IMPORT_MODES).optional(),
            locationId: z.uuid().nullable().optional(),
          }),
          response: { 200: z.object({ import: importSchema }), ...importErrors },
        },
      },
      async (request) => ({
        import: await context.db.withActor(requireAuth(request).actor, (scope) =>
          updateImport(scope, request.params.id, request.body),
        ),
      }),
    );

    app.delete(
      '/:id',
      {
        schema: {
          tags: ['imports'],
          summary: 'Discard a preview',
          description: 'A committed import is a record and stays; undo it instead.',
          params: idParams,
          response: { 204: z.null(), ...importErrors },
        },
      },
      async (request, reply) => {
        await context.db.withActor(requireAuth(request).actor, (scope) =>
          discardImport(scope, request.params.id),
        );
        return reply.code(204).send(null);
      },
    );

    app.get(
      '/:id/rows',
      {
        schema: {
          tags: ['imports'],
          summary: 'The lines of an import, in file order',
          description:
            '`show` narrows the list: ready (new and merge lines), attention (lines that need a printing or have a problem, and lines you have fixed), combined (lines counted on an earlier line). After a commit, attention is the list of lines that were skipped.',
          params: idParams,
          querystring: z.object({
            show: z.enum(ROW_FILTERS).default('all'),
            limit: z.coerce.number().int().min(1).max(500).default(200),
            offset: z.coerce.number().int().min(0).max(MAX_IMPORT_LINES).default(0),
          }),
          response: {
            200: z.object({ rows: z.array(rowSchema), hasMore: z.boolean() }),
            ...importErrors,
          },
        },
      },
      async (request) => {
        const page = await context.db.withActor(requireAuth(request).actor, (scope) =>
          listImportRows(scope, request.params.id, request.query),
        );
        if (!page) throw notFound('Import');
        return page;
      },
    );

    app.patch(
      '/:id/rows/:line',
      {
        schema: {
          tags: ['imports'],
          summary: 'Fix one line of a preview',
          description:
            'Choose the printing a line means, or accept a suggestion: the card for a misspelt name, a finish the printing exists in, a condition or language. Null takes a choice back. The line is decided again and so is what the whole import would do; both come back.',
          params: lineParams,
          body: z.object({
            oracleId: catalogId.nullable().optional(),
            printingId: catalogId.nullable().optional(),
            finish: finishSchema.nullable().optional(),
            condition: conditionSchema.nullable().optional(),
            language: languageSchema.nullable().optional(),
          }),
          response: {
            200: z.object({ import: importSchema, row: rowSchema }),
            ...importErrors,
          },
        },
      },
      async (request) =>
        context.db.withActor(requireAuth(request).actor, (scope) =>
          fixImportRow(scope, request.params.id, request.params.line, request.body),
        ),
    );

    app.get(
      '/:id/rows/:line/printings',
      {
        schema: {
          tags: ['imports'],
          summary: 'The printings a line may be given',
          description:
            'Every printing of the card the line names, or of the card you chose for it, newest first. Empty when the line names no card the catalog knows.',
          params: lineParams,
          response: { 200: z.object({ printings: z.array(printingSchema) }), ...importErrors },
        },
      },
      async (request) => {
        const cards = await context.db.withActor(requireAuth(request).actor, (scope) =>
          rowCandidateCards(scope, request.params.id, request.params.line),
        );
        if (!cards) throw notFound('Line');
        return { printings: await listPrintingsOfCards(context.db.global, cards) };
      },
    );

    app.post(
      '/:id/commit',
      {
        schema: {
          tags: ['imports'],
          summary: 'Apply a preview to your collection',
          description:
            'Applies the lines as they were previewed, all of them or none. Lines that need a printing or have a problem are skipped. Answers 409 with: `preview_changed` when your collection changed since the preview, which has been brought up to date and is in `details.import` to look at again; `duplicate_import` when this exact file was imported before and the mode is add, until `confirmDuplicate` is true; `nothing_to_import` when no line would change anything; `conflict` when the import was already committed.',
          params: idParams,
          // No body at all is the ordinary case: there is nothing to say.
          body: z.object({ confirmDuplicate: z.boolean().default(false) }).nullish(),
          response: { 200: z.object({ import: importSchema }), ...importErrors },
        },
      },
      async (request) => {
        const outcome = await context.db.withActor(requireAuth(request).actor, (scope) =>
          commitImport(scope, request.params.id, {
            confirmDuplicate: request.body?.confirmDuplicate ?? false,
          }),
        );
        if (!outcome.committed) {
          // Thrown outside the transaction, so the refreshed preview is kept.
          throw new AppError(
            409,
            'preview_changed',
            'Your collection has changed since this preview. Nothing was imported; look at the preview again.',
            // Through the schema, as a 200 would be, so it carries what one would.
            { import: importSchema.parse(outcome.import) },
          );
        }
        return { import: outcome.import };
      },
    );

    app.post(
      '/:id/undo',
      {
        schema: {
          tags: ['imports'],
          summary: 'Take a committed import back out of your collection',
          description:
            'Every lot the import changed is changed back by the same amount. Answers 409 `import_changed_since`, with nothing changed, when cards it added are no longer in the lot it put them in: removed, joined to another lot, or since identified as a copy. A lot moved as a whole is still that lot, and its cards are taken back from where it is now.',
          params: idParams,
          response: { 200: z.object({ import: importSchema }), ...importErrors },
        },
      },
      async (request) => ({
        import: await context.db.withActor(requireAuth(request).actor, (scope) =>
          undoImport(scope, request.params.id),
        ),
      }),
    );
  };
