import type { FastifyPluginAsyncZod } from 'fastify-type-provider-zod';
import { z } from 'zod';
import { listAuditEvents, recordAudit } from '../../identity/audit.js';
import { hashPassword } from '../../identity/passwords.js';
import { isSettingKey, readSettings, SETTINGS, writeSetting } from '../../identity/settings.js';
import {
  createUser,
  getUser,
  listUsers,
  setPassword,
  updateUserStanding,
} from '../../identity/users.js';
import { invalid, notFound } from '../../platform/errors.js';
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
          description:
            'The only way an account comes to exist. Tell the person their password yourself; nothing is emailed.',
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
            detail: { role: updated.role, disabled: updated.disabled },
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
          await writeSetting(scope, key, request.body.value);
          // The key only. A setting may one day hold a secret, and the audit
          // trail cannot be erased.
          await recordAudit(scope, {
            action: 'setting.updated',
            targetType: 'setting',
            targetId: key,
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
