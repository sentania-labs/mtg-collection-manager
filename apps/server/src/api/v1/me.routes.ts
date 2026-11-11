import { PASSWORD_MAX_LENGTH } from '@arcana/domain';
import type { FastifyPluginAsyncZod } from 'fastify-type-provider-zod';
import { z } from 'zod';
import { recordAudit } from '../../identity/audit.js';
import { hashPassword, verifyPassword } from '../../identity/passwords.js';
import { deleteOtherSessions, deleteSession, listSessions } from '../../identity/sessions.js';
import { getOwnPasswordHash, getSelf, setPassword } from '../../identity/users.js';
import { AppError, notFound, tooManyAttempts, unauthenticated } from '../../platform/errors.js';
import type { ApiContext } from '../app.js';
import { requireAuth, signedIn } from '../auth.js';
import { errors, idParams, newPasswordSchema, sessionSchema, userSchema } from '../schemas.js';

/** The signed-in account and its own sessions. */
export const meRoutes =
  (context: ApiContext): FastifyPluginAsyncZod =>
  // eslint-disable-next-line @typescript-eslint/require-await
  async (app) => {
    app.addHook('onRequest', signedIn);

    app.get(
      '/me',
      {
        schema: {
          tags: ['account'],
          summary: 'The signed-in account',
          response: { 200: z.object({ user: userSchema }), 401: errors[401] },
        },
      },
      async (request) => {
        const auth = requireAuth(request);
        const user = await context.db.withActor(auth.actor, getSelf);
        if (!user) throw unauthenticated();
        return { user };
      },
    );

    app.post(
      '/me/password',
      {
        schema: {
          tags: ['account'],
          summary: 'Change your own password',
          description: 'Ends every other session for the account. The current session continues.',
          body: z.object({
            currentPassword: z.string().max(PASSWORD_MAX_LENGTH * 4),
            newPassword: newPasswordSchema,
          }),
          response: { 204: z.null(), 400: errors[400], 401: errors[401], 429: errors[429] },
        },
      },
      async (request, reply) => {
        const auth = requireAuth(request);
        // A stolen session must not be a way to guess the password at speed.
        if (!context.passwordAttempts.allow(auth.user.id)) throw tooManyAttempts();
        const wrongPassword = () =>
          new AppError(400, 'wrong_password', 'The current password is incorrect.');

        // Hashing happens between transactions, so no database connection is
        // held while it runs.
        const currentHash = await context.db.withActor(auth.actor, getOwnPasswordHash);
        if (
          currentHash === undefined ||
          !(await verifyPassword(currentHash, request.body.currentPassword))
        ) {
          throw wrongPassword();
        }
        const newHash = await hashPassword(request.body.newPassword);

        await context.db.withActor(auth.actor, async (scope) => {
          // Only if the password is still the one just verified.
          const changed = await setPassword(scope, auth.actor.userId, newHash, {
            endSessions: false,
            ifCurrentHashIs: currentHash,
          });
          if (!changed) throw wrongPassword();
          await deleteOtherSessions(scope, auth.sessionId);
          await recordAudit(scope, {
            action: 'account.password_changed',
            targetType: 'user',
            targetId: auth.actor.userId,
          });
        });
        return reply.code(204).send(null);
      },
    );

    app.get(
      '/sessions',
      {
        schema: {
          tags: ['account'],
          summary: 'Your active sessions',
          response: { 200: z.object({ sessions: z.array(sessionSchema) }), 401: errors[401] },
        },
      },
      async (request) => {
        const auth = requireAuth(request);
        const sessions = await context.db.withActor(auth.actor, listSessions);
        return {
          sessions: sessions.map((session) => ({
            ...session,
            current: session.id === auth.sessionId,
          })),
        };
      },
    );

    app.delete(
      '/sessions/:id',
      {
        schema: {
          tags: ['account'],
          summary: 'End one of your sessions',
          params: idParams,
          response: { 204: z.null(), 400: errors[400], 401: errors[401], 404: errors[404] },
        },
      },
      async (request, reply) => {
        const auth = requireAuth(request);
        await context.db.withActor(auth.actor, async (scope) => {
          // Another account's session is indistinguishable from one that does not exist.
          if (!(await deleteSession(scope, request.params.id))) throw notFound('Session');
          await recordAudit(scope, {
            action: 'session.revoked',
            targetType: 'session',
            targetId: request.params.id,
          });
        });
        return reply.code(204).send(null);
      },
    );
  };
