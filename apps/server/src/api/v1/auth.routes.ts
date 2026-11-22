import { normalizeUsername, PASSWORD_MAX_LENGTH } from '@arcana/domain';
import type { FastifyPluginAsyncZod } from 'fastify-type-provider-zod';
import { z } from 'zod';
import { recordAudit } from '../../identity/audit.js';
import { hashPassword, verifyAgainstDecoy, verifyPassword } from '../../identity/passwords.js';
import { createSession, deleteExpiredSessions, deleteSession } from '../../identity/sessions.js';
import { readMail, sendMail } from '../../identity/mail.js';
import { readSettings } from '../../identity/settings.js';
import { hashSessionToken, newSessionToken } from '../../identity/tokens.js';
import { getSelf, lockOwnCredentials } from '../../identity/users.js';
import { AppError, tooManyAttempts } from '../../platform/errors.js';
import type { ApiContext } from '../app.js';
import { clearSessionCookie, setSessionCookie } from '../auth.js';
import { errorResponse, newPasswordSchema, userSchema } from '../schemas.js';

/** One message for every failure, so the response never says which part was wrong. */
const badCredentials = () =>
  new AppError(
    401,
    'invalid_credentials',
    'Incorrect details, or your email address is not confirmed yet. Check your email or resend the confirmation.',
  );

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

    app.get(
      '/auth/registration',
      {
        schema: {
          tags: ['auth'],
          response: {
            200: z.object({
              enabled: z.boolean(),
              verificationRequired: z.boolean(),
              mailConfigured: z.boolean(),
            }),
          },
        },
      },
      async () => {
        const settings = await readSettings(context.db.global, context.startupSettings);
        const mail = await readMail(context.db);
        return {
          enabled: settings['registration.enabled'],
          verificationRequired: settings['registration.require_verification'],
          mailConfigured: !!mail,
        };
      },
    );

    const emailBody = z.object({
      email: z
        .email()
        .max(254)
        .transform((value) => value.trim().toLowerCase())
        .refine((value) => normalizeUsername(value).ok, { error: 'Enter a valid email address.' }),
    });
    const throttle = (address: string, name: string) => {
      const delay = context.registrationThrottle.attempt(address, name.slice(0, 254));
      if (delay > 0) throw tooManyAttempts(delay);
    };
    app.post(
      '/auth/register',
      {
        schema: {
          tags: ['auth'],
          body: emailBody.extend({ password: newPasswordSchema }),
          response: {
            200: z.object({ ok: z.boolean(), verificationRequired: z.boolean() }),
            400: errorResponse,
            403: errorResponse,
            429: errorResponse,
          },
        },
      },
      async (request) => {
        const { email, password } = request.body;
        throttle(request.ip, email);
        const settings = await readSettings(context.db.global, context.startupSettings);
        if (!settings['registration.enabled'])
          throw new AppError(403, 'registration_disabled', 'Registration is closed.');
        const mail = await readMail(context.db);
        const verify = settings['registration.require_verification'];
        if (verify && !mail?.tested)
          throw new AppError(403, 'mail_unavailable', 'Registration is temporarily unavailable.');
        const token = newSessionToken();
        const id = await context.db.register(
          email,
          await hashPassword(password),
          hashSessionToken(context.sessionKey, token),
          verify,
        );
        if (id) {
          await context.db.withActor({ userId: id }, (scope) =>
            recordAudit(scope, { action: 'user.registered', targetType: 'user', targetId: id }),
          );
          if (verify && mail) {
            const url = new URL('/', mail.baseUrl);
            url.hash = `verify=${token}`;
            // Do not make SMTP latency part of the response for a newly created address.
            void sendMail(
              mail,
              context.sessionKey,
              email,
              'Verify your Arcana account',
              `Open this link to verify your account: ${url.toString()}`,
            ).catch(() => undefined);
          }
        }
        return { ok: true, verificationRequired: verify };
      },
    );

    app.post(
      '/auth/request-link',
      {
        schema: {
          tags: ['auth'],
          body: emailBody.extend({ purpose: z.enum(['verify', 'reset']) }),
          response: { 200: z.object({ ok: z.boolean() }), 429: errorResponse },
        },
      },
      async (request) => {
        const { email, purpose } = request.body;
        throttle(request.ip, email);
        const mail = await readMail(context.db);
        if (mail) {
          const token = newSessionToken();
          if (
            await context.db.issueToken(email, purpose, hashSessionToken(context.sessionKey, token))
          ) {
            const url = new URL('/', mail.baseUrl);
            url.hash = `${purpose}=${token}`;
            // A valid address must not be distinguishable by SMTP response time.
            void sendMail(
              mail,
              context.sessionKey,
              email,
              purpose === 'verify' ? 'Verify your Arcana account' : 'Reset your Arcana password',
              `Open this link: ${url.toString()}`,
            ).catch(() => undefined);
          }
        }
        return { ok: true };
      },
    );
    app.post(
      '/auth/consume-link',
      {
        schema: {
          tags: ['auth'],
          body: z.object({
            token: z.string().regex(/^[A-Za-z0-9_-]{43}$/),
            purpose: z.enum(['verify', 'reset']),
            password: newPasswordSchema.optional(),
          }),
          response: { 200: z.object({ ok: z.boolean() }), 400: errorResponse, 429: errorResponse },
        },
      },
      async (request) => {
        throttle(request.ip, 'consume-link');
        const { token, purpose, password } = request.body;
        if (purpose === 'reset' && password === undefined)
          throw new AppError(400, 'password_required', 'Enter a new password.');
        const ok = await context.db.consumeToken(
          hashSessionToken(context.sessionKey, token),
          purpose,
          password ? await hashPassword(password) : null,
        );
        if (!ok) throw new AppError(400, 'invalid_link', 'This link is invalid or has expired.');
        await context.db.withActor({ userId: ok }, (scope) =>
          recordAudit(scope, {
            action: purpose === 'verify' ? 'user.email_verified' : 'user.password_reset_by_email',
            targetType: 'user',
            targetId: ok,
          }),
        );
        return { ok: true };
      },
    );

    app.post(
      '/auth/login',
      {
        schema: {
          tags: ['auth'],
          summary: 'Sign in',
          description:
            'Starts a session and sets the session cookie. Pending email verification prevents sign-in. Repeated failures from one address are answered with 429 and a Retry-After delay that grows with each further failure.',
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
        const attemptName = request.body.username.trim().toLowerCase().slice(0, 254);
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
          if (
            !current ||
            current.verificationPending ||
            current.disabled ||
            current.passwordHash !== candidate.password_hash
          ) {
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
