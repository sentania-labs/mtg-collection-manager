import { normalizeUsername, PASSWORD_MAX_LENGTH } from '@arcana/domain';
import type { FastifyPluginAsyncZod } from 'fastify-type-provider-zod';
import { z } from 'zod';
import { recordAudit } from '../../identity/audit.js';
import { verifyAgainstDecoy, verifyPassword } from '../../identity/passwords.js';
import { createSession, deleteExpiredSessions, deleteSession } from '../../identity/sessions.js';
import { readSettings } from '../../identity/settings.js';
import { hashSessionToken, newSessionToken } from '../../identity/tokens.js';
import { getSelf, lockOwnCredentials } from '../../identity/users.js';
import { AppError, tooManyAttempts } from '../../platform/errors.js';
import type { ApiContext } from '../app.js';
import { clearSessionCookie, setSessionCookie } from '../auth.js';
import { errorResponse, userSchema } from '../schemas.js';

/** One message for every failure, so the response never says which part was wrong. */
const badCredentials = () =>
  new AppError(401, 'invalid_credentials', 'Incorrect username or password.');

export const authRoutes =
  (context: ApiContext): FastifyPluginAsyncZod =>
  // eslint-disable-next-line @typescript-eslint/require-await
  async (app) => {
    app.post(
      '/auth/login',
      {
        // Per client address, checked before the body is read. A client that
        // can forge its address (see the proxy notes in docs/DEPLOYMENT.md)
        // gets past this one, which is why the handler also counts attempts
        // per username.
        config: { rateLimit: context.loginRateLimit },
        schema: {
          tags: ['auth'],
          summary: 'Sign in',
          description:
            'Starts a session and sets the session cookie. Accounts are created by an administrator; there is no sign-up.',
          body: z.object({
            username: z.string().max(256),
            password: z.string().max(PASSWORD_MAX_LENGTH * 4),
          }),
          response: {
            200: z.object({ user: userSchema }),
            400: errorResponse,
            401: errorResponse,
            429: errorResponse,
          },
        },
      },
      async (request, reply) => {
        // Counted before any password work, on a key no header can change.
        const attemptKey = request.body.username.trim().toLowerCase().slice(0, 64);
        if (!context.loginAttempts.allow(attemptKey)) throw tooManyAttempts();

        const username = normalizeUsername(request.body.username);
        const candidate = username.ok ? await context.db.loginLookup(username.value) : undefined;
        const verified = candidate
          ? await verifyPassword(candidate.password_hash, request.body.password)
          : await verifyAgainstDecoy(request.body.password);
        if (!candidate || !verified) {
          request.log.info({ event: 'auth.login_failed' }, 'sign-in failed');
          throw badCredentials();
        }

        const token = newSessionToken();
        const result = await context.db.withActor({ userId: candidate.id }, async (scope) => {
          // The password can be reset, or the account disabled, between the
          // lookup above and here. Lock the row and look again.
          const current = await lockOwnCredentials(scope);
          if (!current || current.disabled || current.passwordHash !== candidate.password_hash) {
            return undefined;
          }
          const user = await getSelf(scope);
          if (!user) return undefined;
          await deleteExpiredSessions(scope);
          const settings = await readSettings(scope.trx);
          const session = await createSession(scope, {
            tokenHash: hashSessionToken(context.sessionKey, token),
            lifetimeHours: settings['session.lifetime_hours'],
            userAgent: request.headers['user-agent'] ?? null,
          });
          await recordAudit(scope, {
            action: 'auth.login',
            targetType: 'session',
            targetId: session.id,
          });
          return { user, session };
        });
        if (!result) throw badCredentials();

        setSessionCookie(request, reply, {
          userId: result.user.id,
          token,
          expiresAt: result.session.expiresAt,
        });
        return { user: result.user };
      },
    );

    app.post(
      '/auth/logout',
      {
        schema: {
          tags: ['auth'],
          summary: 'Sign out',
          description: 'Ends the current session. Succeeds even when nobody is signed in.',
          response: { 204: z.null() },
        },
      },
      async (request, reply) => {
        const auth = request.auth;
        if (auth) {
          await context.db.withActor(auth.actor, async (scope) => {
            await deleteSession(scope, auth.sessionId);
            await recordAudit(scope, {
              action: 'auth.logout',
              targetType: 'session',
              targetId: auth.sessionId,
            });
          });
        }
        clearSessionCookie(request, reply);
        return reply.code(204).send(null);
      },
    );
  };
