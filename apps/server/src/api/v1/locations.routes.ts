import type { FastifyPluginAsyncZod } from 'fastify-type-provider-zod';
import { z } from 'zod';
import {
  createLocation,
  deleteLocation,
  listLocations,
  updateLocation,
} from '../../inventory/locations.js';
import type { ApiContext } from '../app.js';
import { ownedDataOnly, requireAuth } from '../auth.js';
import { errors, idParams } from '../schemas.js';
import { locationKindSchema, locationName, locationSchema } from './inventory.schemas.js';

const locationErrors = { 400: errors[400], 401: errors[401], 404: errors[404], 409: errors[409] };

/**
 * Storage locations: where the signed-in account keeps its cards. Every
 * route here reads and writes the caller's own locations and nobody else's;
 * another account's location is answered 404, the same as one that does not
 * exist.
 */
export const locationRoutes =
  (context: ApiContext): FastifyPluginAsyncZod =>
  // eslint-disable-next-line @typescript-eslint/require-await
  async (app) => {
    app.addHook('onRequest', ownedDataOnly);

    app.get(
      '',
      {
        schema: {
          tags: ['locations'],
          summary: 'Your storage locations',
          description:
            'In order of their path, so a location is followed by the locations inside it.',
          response: { 200: z.object({ locations: z.array(locationSchema) }), 401: errors[401] },
        },
      },
      async (request) => ({
        locations: await context.db.withActor(requireAuth(request).actor, listLocations),
      }),
    );

    app.post(
      '',
      {
        schema: {
          tags: ['locations'],
          summary: 'Add a storage location',
          body: z.object({
            name: locationName,
            kind: locationKindSchema.default('other'),
            parentId: z
              .uuid()
              .nullable()
              .default(null)
              .describe('The location this one is inside.'),
          }),
          response: { 201: z.object({ location: locationSchema }), ...locationErrors },
        },
      },
      async (request, reply) => {
        const location = await context.db.withActor(requireAuth(request).actor, (scope) =>
          createLocation(scope, request.body),
        );
        return reply.code(201).send({ location });
      },
    );

    app.patch(
      '/:id',
      {
        schema: {
          tags: ['locations'],
          summary: 'Rename a location, change its kind, or move it inside another',
          params: idParams,
          body: z.object({
            name: locationName.optional(),
            kind: locationKindSchema.optional(),
            parentId: z.uuid().nullable().optional().describe('Null takes it out to the top.'),
          }),
          response: { 200: z.object({ location: locationSchema }), ...locationErrors },
        },
      },
      async (request) => ({
        location: await context.db.withActor(requireAuth(request).actor, (scope) =>
          updateLocation(scope, request.params.id, request.body),
        ),
      }),
    );

    app.delete(
      '/:id',
      {
        schema: {
          tags: ['locations'],
          summary: 'Remove a location',
          description:
            'A location that still holds cards is removed only when `moveLotsTo` says where they go: another location’s id, or `none` for nowhere in particular. Without it the answer is 409 `location_in_use` with the number of lots and cards. Cards moved to a place that already holds the same cards join them. A location with other locations inside it is never removed.',
          params: idParams,
          querystring: z.object({
            moveLotsTo: z.union([z.literal('none'), z.uuid()]).optional(),
          }),
          response: { 204: z.null(), ...locationErrors },
        },
      },
      async (request, reply) => {
        const { moveLotsTo } = request.query;
        await context.db.withActor(requireAuth(request).actor, (scope) =>
          deleteLocation(scope, request.params.id, moveLotsTo === 'none' ? null : moveLotsTo),
        );
        return reply.code(204).send(null);
      },
    );
  };
