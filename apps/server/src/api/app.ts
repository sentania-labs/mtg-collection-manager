import { randomUUID } from 'node:crypto';
import cookie from '@fastify/cookie';
import rateLimit from '@fastify/rate-limit';
import swagger from '@fastify/swagger';
import Fastify, { type FastifyBaseLogger, type FastifyError, type FastifyInstance } from 'fastify';
import {
  hasZodFastifySchemaValidationErrors,
  isResponseSerializationError,
  jsonSchemaTransform,
  serializerCompiler,
  validatorCompiler,
} from 'fastify-type-provider-zod';
import type { RuntimeDb } from '../db/runtime.js';
import type { SettingValues } from '../identity/settings.js';
import { SESSION_COOKIE } from '../identity/tokens.js';
import { AttemptLimiter } from '../platform/attempt-limiter.js';
import { AppError } from '../platform/errors.js';
import { healthRoutes } from '../platform/health.js';
import type { Logger } from '../platform/logger.js';
import { authPlugin } from './auth.js';
import { adminRoutes } from './v1/admin.routes.js';
import { authRoutes } from './v1/auth.routes.js';
import { meRoutes } from './v1/me.routes.js';

export interface AppOptions {
  readonly db: RuntimeDb;
  /** HMAC key for session tokens, derived from APP_SECRET. */
  readonly sessionKey: Buffer;
  /** The newest migration this build ships; readiness compares the database against it. */
  readonly expectedMigration: number;
  readonly logger: Logger;
  /** Sign-in attempts allowed per minute: per client address, and per username. */
  readonly loginAttemptsPerMinute?: number;
}

/** What route modules need. */
export interface ApiContext {
  readonly db: RuntimeDb;
  readonly sessionKey: Buffer;
  /** Per client address, enforced by the rate-limit plugin before the body is read. */
  readonly loginRateLimit: { max: number; timeWindow: string };
  /** Sign-in attempts per username. */
  readonly loginAttempts: AttemptLimiter;
  /** Password-change attempts per account. */
  readonly passwordAttempts: AttemptLimiter;
  /** Called after an administrator changes a setting, with the new values. */
  readonly onSettingsChanged: (settings: SettingValues) => void;
}

export const API_PREFIX = '/api/v1';

function isFastifyError(error: unknown): error is FastifyError {
  return error instanceof Error && 'statusCode' in error;
}

export async function buildApp(options: AppOptions): Promise<FastifyInstance> {
  // Typed as Fastify's own logger interface so plugins see the standard instance type.
  const loggerInstance: FastifyBaseLogger = options.logger;
  const app = Fastify({
    loggerInstance,
    // Arcana is expected to sit behind a reverse proxy or ingress. Scheme, host
    // and client address come from the X-Forwarded-* headers it sets.
    trustProxy: true,
    genReqId: () => randomUUID(),
    bodyLimit: 64 * 1024,
  });

  // JSON is the only request body the API accepts. Dropping the text/plain
  // parser also closes the one body type a cross-site HTML form can send.
  app.removeContentTypeParser('text/plain');

  app.setValidatorCompiler(validatorCompiler);
  app.setSerializerCompiler(serializerCompiler);

  app.setErrorHandler((error, request, reply) => {
    if (error instanceof AppError) {
      return reply.code(error.statusCode).send({
        error: { code: error.code, message: error.message, details: error.details },
      });
    }
    if (hasZodFastifySchemaValidationErrors(error)) {
      return reply.code(400).send({
        error: {
          code: 'validation_failed',
          message: 'The request is not valid.',
          details: error.validation.map((issue) => ({
            path: issue.instancePath,
            message: issue.message,
          })),
        },
      });
    }
    if (isResponseSerializationError(error)) {
      request.log.error({ err: error }, 'response did not match its schema');
    } else if (isFastifyError(error) && error.statusCode !== undefined && error.statusCode < 500) {
      // Malformed JSON, unsupported media type, body too large, rate limit.
      const status = error.statusCode;
      return reply.code(status).send({
        error: {
          code: status === 429 ? 'rate_limited' : 'bad_request',
          message: status === 429 ? 'Too many attempts. Try again shortly.' : error.message,
        },
      });
    } else {
      request.log.error({ err: error }, 'unhandled error');
    }
    return reply.code(500).send({
      error: { code: 'internal_error', message: 'Something went wrong on the server.' },
    });
  });

  app.setNotFoundHandler((_request, reply) =>
    reply.code(404).send({ error: { code: 'not_found', message: 'No such route.' } }),
  );

  await app.register(cookie);
  await app.register(rateLimit, { global: false });
  await app.register(swagger, {
    openapi: {
      openapi: '3.1.0',
      info: {
        title: 'Arcana API',
        version: '1',
        description:
          'Versioned by path. Breaking changes get a new prefix; /api/v1 only ever gains fields and routes.',
      },
      components: {
        securitySchemes: {
          session: { type: 'apiKey', in: 'cookie', name: SESSION_COOKIE },
        },
      },
      security: [{ session: [] }],
    },
    transform: jsonSchemaTransform,
  });
  await app.register(authPlugin, { db: options.db, sessionKey: options.sessionKey });

  const attemptsPerMinute = options.loginAttemptsPerMinute ?? 10;
  const context: ApiContext = {
    db: options.db,
    sessionKey: options.sessionKey,
    loginRateLimit: { max: attemptsPerMinute, timeWindow: '1 minute' },
    loginAttempts: new AttemptLimiter(attemptsPerMinute, 60_000),
    passwordAttempts: new AttemptLimiter(attemptsPerMinute, 60_000),
    onSettingsChanged: (settings) => {
      app.log.level = settings['log.level'];
    },
  };

  await app.register(
    healthRoutes({ db: options.db, expectedMigration: options.expectedMigration }),
  );
  await app.register(
    async (api) => {
      await api.register(authRoutes(context));
      await api.register(meRoutes(context));
      await api.register(adminRoutes(context), { prefix: '/admin' });
      api.get('/openapi.json', { schema: { hide: true } }, () => app.swagger());
    },
    { prefix: API_PREFIX },
  );

  return app;
}
