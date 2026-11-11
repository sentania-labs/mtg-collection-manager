import type { FastifyPluginAsyncZod } from 'fastify-type-provider-zod';
import { z } from 'zod';
import type { RuntimeDb } from '../db/runtime.js';

/**
 * `/healthz` answers "is the process alive" and touches nothing else, so a
 * slow database never gets the process restarted. `/readyz` answers "can this
 * instance serve requests": the database is reachable and its schema is the
 * one this build expects.
 */
export const healthRoutes =
  (deps: { db: RuntimeDb; expectedMigration: number }): FastifyPluginAsyncZod =>
  // eslint-disable-next-line @typescript-eslint/require-await
  async (app) => {
    app.get(
      '/healthz',
      {
        logLevel: 'warn',
        schema: {
          tags: ['platform'],
          summary: 'Liveness',
          response: { 200: z.object({ status: z.literal('ok') }) },
        },
      },
      () => ({ status: 'ok' as const }),
    );

    app.get(
      '/readyz',
      {
        logLevel: 'warn',
        schema: {
          tags: ['platform'],
          summary: 'Readiness',
          response: {
            200: z.object({ status: z.literal('ready') }),
            503: z.object({
              status: z.literal('unavailable'),
              reason: z.enum(['database', 'migrations']),
            }),
          },
        },
      },
      async (request, reply) => {
        let applied: number;
        try {
          applied = await deps.db.appliedMigrationVersion();
        } catch (error) {
          request.log.warn({ err: error }, 'readiness: database unreachable');
          return reply.code(503).send({ status: 'unavailable', reason: 'database' });
        }
        if (applied !== deps.expectedMigration) {
          request.log.warn(
            { applied, expected: deps.expectedMigration },
            'readiness: schema version mismatch',
          );
          return reply.code(503).send({ status: 'unavailable', reason: 'migrations' });
        }
        return { status: 'ready' as const };
      },
    );
  };
