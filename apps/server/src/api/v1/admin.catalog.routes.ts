import type { FastifyPluginAsyncZod } from 'fastify-type-provider-zod';
import { z } from 'zod';
import { listSyncs, requestSync } from '../../catalog/queries.js';
import { recordAudit } from '../../identity/audit.js';
import type { ApiContext } from '../app.js';
import { adminOnly, requireAuth } from '../auth.js';
import { errors } from '../schemas.js';

const syncSchema = z.object({
  id: z.string(),
  trigger: z.enum(['manual', 'schedule', 'retry', 'cli']),
  status: z.enum(['queued', 'running', 'succeeded', 'unchanged', 'failed']),
  force: z.boolean(),
  requestedBy: z.uuid().nullable(),
  requestedAt: z.date(),
  startedAt: z.date().nullable(),
  finishedAt: z.date().nullable(),
  bulkUpdatedAt: z
    .date()
    .nullable()
    .describe('Scryfall’s timestamp on the bulk file this run loaded or found unchanged.'),
  source: z.string().nullable(),
  counts: z.record(z.string(), z.number()),
  error: z.string().nullable(),
});

const imageCacheSchema = z.object({
  files: z.number().int(),
  bytes: z.number().int(),
  maxBytes: z.number().int().describe('From the catalog.image_cache_max_mb setting.'),
});

const adminErrors = { 401: errors[401], 403: errors[403] } as const;

/**
 * Card data administration: the sync and the image cache.
 *
 * The schedule (catalog.sync_schedule, catalog.sync_hour_utc) and the image
 * cache limit (catalog.image_cache_max_mb) are ordinary settings, changed
 * through /admin/settings like every other one.
 */
export const adminCatalogRoutes =
  (context: ApiContext): FastifyPluginAsyncZod =>
  // eslint-disable-next-line @typescript-eslint/require-await
  async (app) => {
    app.addHook('onRequest', adminOnly);

    app.get(
      '/syncs',
      {
        schema: {
          tags: ['admin'],
          summary: 'Card data sync runs, newest first',
          querystring: z.object({ limit: z.coerce.number().int().min(1).max(200).default(20) }),
          response: {
            200: z.object({ syncs: z.array(syncSchema) }),
            400: errors[400],
            ...adminErrors,
          },
        },
      },
      async (request) => ({ syncs: await listSyncs(context.db.global, request.query.limit) }),
    );

    app.post(
      '/syncs',
      {
        schema: {
          tags: ['admin'],
          summary: 'Sync card data now',
          description:
            'Asks the worker to refresh card data from Scryfall. It starts within a few seconds; follow it with GET /admin/catalog/syncs. Only one sync waits or runs at a time: asking again while one is returns that one, with `created` false. A sync that finds Scryfall’s file unchanged ends as `unchanged` without downloading it, unless `force` is set.',
          // The body is optional: "sync now" with nothing to add sends none.
          body: z.object({ force: z.boolean().default(false) }).nullable(),
          response: {
            202: z.object({ sync: syncSchema, created: z.boolean() }),
            400: errors[400],
            ...adminErrors,
          },
        },
      },
      async (request, reply) => {
        const force = request.body?.force ?? false;
        const result = await context.db.withActor(requireAuth(request).actor, async (scope) => {
          const requested = await requestSync(scope, force);
          if (requested.created) {
            await recordAudit(scope, {
              action: 'catalog.sync_requested',
              targetType: 'catalog_sync',
              targetId: requested.sync.id,
              detail: { force },
            });
          }
          return requested;
        });
        return reply.code(202).send(result);
      },
    );

    app.get(
      '/image-cache',
      {
        schema: {
          tags: ['admin'],
          summary: 'How much disk the card image cache is using',
          response: { 200: imageCacheSchema, ...adminErrors },
        },
      },
      () => context.images.stats(),
    );

    app.delete(
      '/image-cache',
      {
        schema: {
          tags: ['admin'],
          summary: 'Clear the card image cache',
          description:
            'Removes every cached image. Each is fetched from Scryfall again the next time it is viewed.',
          response: {
            200: z.object({
              removed: z.object({ files: z.number().int(), bytes: z.number().int() }),
            }),
            ...adminErrors,
          },
        },
      },
      async (request) => {
        const removed = await context.images.clear();
        await context.db.withActor(requireAuth(request).actor, (scope) =>
          recordAudit(scope, {
            action: 'catalog.image_cache_cleared',
            targetType: 'image_cache',
            detail: removed,
          }),
        );
        return { removed };
      },
    );
  };
