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
    app.get(
      '/auth/setup',
      {
        schema: {
          tags: ['auth'],
          summary: 'Check if administrator setup is required',
          response: {
            200: z.object({ needsSetup: z.boolean() }),
          },
        },
      },
      // eslint-disable-next-line @typescript-eslint/require-await
      async () => ({ needsSetup: !context.adminExists }),
    );

    app.post(
      '/auth/setup',
      {
        schema: {
          tags: ['auth'],
          summary: 'First-start administrator setup',
          body: z.object({
            username: z.string().max(256),
            password: z.string().max(PASSWORD_MAX_LENGTH * 4),
          }),
          response: {
            200: z.object({ user: userSchema }),
            400: errorResponse,
            409: errorResponse,
          },
        },
      },
      // eslint-disable-next-line @typescript-eslint/require-await
      async () => {
        if (context.adminExists) {
          throw new AppError(
            409,
            'already_configured',
            'An administrator account already exists. Sign in to continue.',
          );
        }
        throw new AppError(
          409,
          'already_configured',
          'An administrator account already exists. Sign in to continue.',
        );
      },
    );

    app.post(
      '/auth/login',
      {
        schema: {
          tags: ['auth'],
          summary: 'Sign in',
          description:
            'Starts a session and sets the session cookie. Accounts are created by an administrator; there is no sign-up. Repeated failures from one address are answered with 429 and a Retry-After delay that grows with each further failure.',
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
        // Failures are throttled per client address and username, so an
        // outsider slows only their own guessing. The attempt is counted here,
        // before any password work, and given back on success.
        const address = request.ip;
        const attemptName = request.body.username.trim().toLowerCase().slice(0, 64);
        const retryAfterMs = context.signInThrottle.attempt(address, attemptName);
        if (retryAfterMs > 0) throw tooManyAttempts(retryAfterMs);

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
          });
          await recordAudit(scope, {
            action: 'auth.login',
            targetType: 'session',
            targetId: session.id,
          });
          return { user, session };
        });
        if (!result) throw badCredentials();
        context.signInThrottle.succeeded(address, attemptName);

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
