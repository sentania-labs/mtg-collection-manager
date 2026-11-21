import type { FastifyPluginAsyncZod } from 'fastify-type-provider-zod';
import { z } from 'zod';
import { listAuditEvents, recordAudit } from '../../identity/audit.js';
import {
  mailConfigSchema,
  lockMailSettings,
  readMailInScope,
  markMailTested,
  publicMail,
  readMail,
  saveMail,
  sendMail,
} from '../../identity/mail.js';
import { hashPassword } from '../../identity/passwords.js';
import { hashSessionToken, newSessionToken } from '../../identity/tokens.js';
import { isSettingKey, readSettings, SETTINGS, writeSetting } from '../../identity/settings.js';
import {
  createUser,
  getUser,
  listUsers,
  markEmailVerified,
  setPassword,
  updateUserStanding,
} from '../../identity/users.js';
import { invalid, notFound, tooManyAttempts } from '../../platform/errors.js';
import type { ApiContext } from '../app.js';
import { adminOnly, requireAuth } from '../auth.js';
import {
  errors,
  idParams,
  newPasswordSchema,
  newUsernameSchema,
  roleSchema,
  userSchema,
} from '../schemas.js';

const settingSchema = z.object({
  key: z.string(),
  description: z.string(),
  value: z.unknown(),
  default: z.unknown(),
});

const auditEventSchema = z.object({
  id: z.string(),
  occurredAt: z.date(),
  actorId: z.uuid(),
  action: z.string(),
  targetType: z.string().nullable(),
  targetId: z.string().nullable(),
  detail: z.unknown(),
});

const adminErrors = { 401: errors[401], 403: errors[403] } as const;

/**
 * Administration: accounts, settings and the audit trail. Every route here is
 * for administrators only, and the database enforces the same rule, so a
 * route that lost its guard would still be refused.
 *
 * An administrator manages accounts. Nothing here reads another account's
 * collection or decks, and nothing later should.
 */
export const adminRoutes =
  (context: ApiContext): FastifyPluginAsyncZod =>
  // eslint-disable-next-line @typescript-eslint/require-await
  async (app) => {
    app.addHook('onRequest', adminOnly);

    app.get(
      '/users',
      {
        schema: {
          tags: ['admin'],
          summary: 'List accounts',
          response: { 200: z.object({ users: z.array(userSchema) }), ...adminErrors },
        },
      },
      async (request) => {
        const users = await context.db.withActor(requireAuth(request).actor, listUsers);
        return { users };
      },
    );

    app.post(
      '/users',
      {
        schema: {
          tags: ['admin'],
          summary: 'Create an account',
          description: 'Creates an account with a password supplied by the administrator.',
          body: z.object({
            username: newUsernameSchema,
            password: newPasswordSchema,
            role: roleSchema.default('user'),
          }),
          response: {
            201: z.object({ user: userSchema }),
            400: errors[400],
            409: errors[409],
            ...adminErrors,
          },
        },
      },
      async (request, reply) => {
        const passwordHash = await hashPassword(request.body.password);
        const user = await context.db.withActor(requireAuth(request).actor, async (scope) => {
          const created = await createUser(scope, {
            username: request.body.username,
            role: request.body.role,
            passwordHash,
          });
          await recordAudit(scope, {
            action: 'user.created',
            targetType: 'user',
            targetId: created.id,
            detail: { username: created.username, role: created.role },
          });
          return created;
        });
        return reply.code(201).send({ user });
      },
    );

    app.get(
      '/users/:id',
      {
        schema: {
          tags: ['admin'],
          summary: 'One account',
          params: idParams,
          response: {
            200: z.object({ user: userSchema }),
            400: errors[400],
            404: errors[404],
            ...adminErrors,
          },
        },
      },
      async (request) => {
        const user = await context.db.withActor(requireAuth(request).actor, (scope) =>
          getUser(scope, request.params.id),
        );
        if (!user) throw notFound('User');
        return { user };
      },
    );

    app.patch(
      '/users/:id',
      {
        schema: {
          tags: ['admin'],
          summary: 'Change an account’s role, or disable or enable it',
          description:
            'Disabling an account ends its sessions. The last active administrator cannot be demoted or disabled.',
          params: idParams,
          body: z.object({ role: roleSchema.optional(), disabled: z.boolean().optional() }),
          response: {
            200: z.object({ user: userSchema }),
            400: errors[400],
            404: errors[404],
            409: errors[409],
            ...adminErrors,
          },
        },
      },
      async (request) => {
        const { role, disabled } = request.body;
        if (role === undefined && disabled === undefined) {
          throw invalid('Provide role, disabled, or both.');
        }
        const user = await context.db.withActor(requireAuth(request).actor, async (scope) => {
          const updated = await updateUserStanding(scope, request.params.id, { role, disabled });
          await recordAudit(scope, {
            action: 'user.updated',
            targetType: 'user',
            targetId: updated.id,
            detail: {
              ...(role !== undefined ? { role: updated.role } : {}),
              ...(disabled !== undefined ? { disabled: updated.disabled } : {}),
            },
          });
          return updated;
        });
        return { user };
      },
    );

    app.post(
      '/users/:id/password',
      {
        schema: {
          tags: ['admin'],
          summary: 'Reset an account’s password',
          description: 'Ends every session the account has.',
          params: idParams,
          body: z.object({ password: newPasswordSchema }),
          response: { 204: z.null(), 400: errors[400], 404: errors[404], ...adminErrors },
        },
      },
      async (request, reply) => {
        const passwordHash = await hashPassword(request.body.password);
        await context.db.withActor(requireAuth(request).actor, async (scope) => {
          await setPassword(scope, request.params.id, passwordHash, { endSessions: true });
          await recordAudit(scope, {
            action: 'user.password_reset',
            targetType: 'user',
            targetId: request.params.id,
          });
        });
        return reply.code(204).send(null);
      },
    );

    app.post(
      '/users/:id/send-password-reset',
      {
        schema: {
          tags: ['admin'],
          params: idParams,
          response: {
            204: z.null(),
            400: errors[400],
            404: errors[404],
            429: errors[429],
            ...adminErrors,
          },
        },
      },
      async (request, reply) => {
        const user = await context.db.withActor(requireAuth(request).actor, (scope) =>
          getUser(scope, request.params.id),
        );
        if (!user) throw notFound('User');
        const mail = await readMail(context.db);
        if (!mail) throw invalid('Configure SMTP first.');
        if (user.disabled || !z.email().safeParse(user.username).success)
          throw invalid('This account needs an enabled email address.');
        const delay = context.registrationThrottle.attempt(request.ip, user.username);
        if (delay > 0) throw tooManyAttempts(delay);
        const token = newSessionToken();
        if (
          await context.db.issueToken(
            user.username,
            'reset',
            hashSessionToken(context.sessionKey, token),
          )
        ) {
          const url = new URL('/', mail.baseUrl);
          url.hash = `reset=${token}`;
          try {
            await sendMail(
              mail,
              context.sessionKey,
              user.username,
              'Reset your Arcana password',
              `Open this link: ${url.toString()}`,
            );
          } catch {
            throw invalid('The reset message could not be sent.');
          }
          await context.db.withActor(requireAuth(request).actor, (scope) =>
            recordAudit(scope, {
              action: 'user.password_reset_link_sent',
              targetType: 'user',
              targetId: user.id,
            }),
          );
        }
        return reply.code(204).send(null);
      },
    );

    app.post(
      '/users/:id/verify',
      {
        schema: {
          tags: ['admin'],
          summary: 'Mark an account’s email as verified',
          description:
            'Lets an account that is waiting for verification sign in without its emailed link.',
          params: idParams,
          response: { 204: z.null(), 400: errors[400], 404: errors[404], ...adminErrors },
        },
      },
      async (request, reply) => {
        await context.db.withActor(requireAuth(request).actor, async (scope) => {
          const user = await getUser(scope, request.params.id);
          if (!user) throw notFound('User');
          if (!(await markEmailVerified(scope, user.id)))
            throw invalid('This account is already verified.');
          await recordAudit(scope, {
            action: 'user.email_verified',
            targetType: 'user',
            targetId: user.id,
          });
        });
        return reply.code(204).send(null);
      },
    );

    app.get(
      '/smtp',
      {
        schema: {
          tags: ['admin'],
          response: { 200: z.object({ smtp: z.unknown() }), ...adminErrors },
        },
      },
      async () => ({ smtp: publicMail(await readMail(context.db)) }),
    );
    app.put(
      '/smtp',
      {
        schema: {
          tags: ['admin'],
          body: mailConfigSchema,
          response: { 204: z.null(), 400: errors[400], ...adminErrors },
        },
      },
      async (request, reply) => {
        await context.db.withActor(requireAuth(request).actor, async (scope) => {
          await lockMailSettings(scope);
          const settings = await readSettings(scope.trx, context.startupSettings);
          if (settings['registration.require_verification'])
            throw invalid('Turn off required verification before changing SMTP settings.');
          const previous = await readMailInScope(scope);
          await saveMail(scope, context.sessionKey, request.body, previous);
          await recordAudit(scope, {
            action: 'smtp.updated',
            targetType: 'setting',
            targetId: 'mail.smtp',
          });
        });
        return reply.code(204).send(null);
      },
    );
    app.post(
      '/smtp/test',
      {
        schema: {
          tags: ['admin'],
          body: z.object({ to: z.email().max(254) }),
          response: { 204: z.null(), 400: errors[400], ...adminErrors },
        },
      },
      async (request, reply) => {
        const mail = await readMail(context.db);
        if (!mail) throw invalid('Save SMTP settings first.');
        try {
          await sendMail(
            mail,
            context.sessionKey,
            request.body.to,
            'Arcana SMTP test',
            'Arcana can send email.',
          );
        } catch {
          throw invalid('The test message could not be sent. Check the SMTP settings.');
        }
        const saved = await context.db.withActor(requireAuth(request).actor, async (scope) => {
          await lockMailSettings(scope);
          const ok = await markMailTested(scope, mail);
          if (ok)
            await recordAudit(scope, {
              action: 'smtp.tested',
              targetType: 'setting',
              targetId: 'mail.smtp',
            });
          return ok;
        });
        if (!saved) throw invalid('SMTP settings changed during the test. Test them again.');
        return reply.code(204).send(null);
      },
    );
    app.post(
      '/users/:id/resend-verification',
      {
        schema: {
          tags: ['admin'],
          params: idParams,
          response: {
            204: z.null(),
            400: errors[400],
            404: errors[404],
            429: errors[429],
            ...adminErrors,
          },
        },
      },
      async (request, reply) => {
        const user = await context.db.withActor(requireAuth(request).actor, (scope) =>
          getUser(scope, request.params.id),
        );
        if (!user) throw notFound('User');
        const delay = context.registrationThrottle.attempt(request.ip, user.username);
        if (delay > 0) throw tooManyAttempts(delay);
        const mail = await readMail(context.db);
        if (!mail) throw invalid('Configure SMTP first.');
        if (!z.email().safeParse(user.username).success || user.emailVerified)
          throw invalid('This account does not need verification.');
        const token = newSessionToken();
        if (
          await context.db.issueToken(
            user.username,
            'verify',
            hashSessionToken(context.sessionKey, token),
          )
        ) {
          const url = new URL('/', mail.baseUrl);
          url.hash = `verify=${token}`;
          try {
            await sendMail(
              mail,
              context.sessionKey,
              user.username,
              'Verify your Arcana account',
              `Open this link: ${url.toString()}`,
            );
          } catch {
            throw invalid('The verification message could not be sent.');
          }
          await context.db.withActor(requireAuth(request).actor, (scope) =>
            recordAudit(scope, {
              action: 'user.verification_resent',
              targetType: 'user',
              targetId: user.id,
            }),
          );
        }
        return reply.code(204).send(null);
      },
    );

    app.get(
      '/settings',
      {
        schema: {
          tags: ['admin'],
          summary: 'Installation settings',
          response: { 200: z.object({ settings: z.array(settingSchema) }), ...adminErrors },
        },
      },
      async (request) => {
        const values = await context.db.withActor(requireAuth(request).actor, (scope) =>
          readSettings(scope.trx, context.startupSettings),
        );
        return {
          settings: Object.entries(SETTINGS).map(([key, definition]) => ({
            key,
            description: definition.description,
            value: values[key as keyof typeof SETTINGS],
            default: definition.default,
          })),
        };
      },
    );

    app.put(
      '/settings/:key',
      {
        schema: {
          tags: ['admin'],
          summary: 'Change a setting',
          params: z.object({ key: z.string().max(64) }),
          body: z.object({ value: z.unknown() }),
          response: { 204: z.null(), 400: errors[400], 404: errors[404], ...adminErrors },
        },
      },
      async (request, reply) => {
        const { key } = request.params;
        if (!isSettingKey(key)) throw notFound('Setting');
        const settings = await context.db.withActor(requireAuth(request).actor, async (scope) => {
          if (key === 'registration.require_verification') {
            await lockMailSettings(scope);
            if (request.body.value === true && !(await readMailInScope(scope))?.tested)
              throw invalid('Configure SMTP and send a successful test message first.');
          }
          await writeSetting(scope, key, request.body.value);
          // The key only. A setting may one day hold a secret, and the audit
          // trail cannot be erased.
          await recordAudit(scope, {
            action: 'setting.updated',
            targetType: 'setting',
            targetId: key,
            detail: { value: request.body.value },
          });
          return readSettings(scope.trx, context.startupSettings);
        });
        context.onSettingsChanged(settings);
        return reply.code(204).send(null);
      },
    );

    app.get(
      '/audit-events',
      {
        schema: {
          tags: ['admin'],
          summary: 'Audit trail, newest first',
          querystring: z.object({
            limit: z.coerce.number().int().min(1).max(200).default(50),
            actorId: z.uuid().optional(),
            action: z.string().min(1).max(100).optional(),
            before: z
              .string()
              .regex(/^\d{1,18}$/)
              .optional()
              .describe('Return events older than this event id.'),
          }),
          response: {
            200: z.object({ events: z.array(auditEventSchema) }),
            400: errors[400],
            ...adminErrors,
          },
        },
      },
      async (request) => {
        const events = await context.db.withActor(requireAuth(request).actor, (scope) =>
          listAuditEvents(scope, request.query),
        );
        return { events };
      },
    );
  };
