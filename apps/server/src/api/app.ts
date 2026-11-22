import { randomUUID } from 'node:crypto';
import { existsSync } from 'node:fs';
import { join } from 'node:path';
import cookie from '@fastify/cookie';
import fastifyStatic from '@fastify/static';
import swagger from '@fastify/swagger';
import Fastify, { type FastifyBaseLogger, type FastifyError, type FastifyInstance } from 'fastify';
import {
  hasZodFastifySchemaValidationErrors,
  isResponseSerializationError,
  jsonSchemaTransform,
  serializerCompiler,
  validatorCompiler,
} from 'fastify-type-provider-zod';
import { ImageCache } from '../catalog/image-cache.js';
import type { FetchLike } from '../catalog/scryfall-client.js';
import { DEFAULT_IMAGE_CACHE_DIR } from '../config.js';
import type { RuntimeDb } from '../db/runtime.js';
import { readSettings, type SettingValues } from '../identity/settings.js';
import { SESSION_COOKIE } from '../identity/tokens.js';
import { AppError } from '../platform/errors.js';
import {
  DEFAULT_SIGN_IN_LIMITS,
  FailureThrottle,
  SignInThrottle,
  type SignInLimits,
} from '../platform/failure-throttle.js';
import { healthRoutes } from '../platform/health.js';
import type { Logger } from '../platform/logger.js';
import { USER_AGENT } from '../platform/version.js';
import { authPlugin } from './auth.js';
import { adminCatalogRoutes } from './v1/admin.catalog.routes.js';
import { adminRoutes } from './v1/admin.routes.js';
import { authRoutes } from './v1/auth.routes.js';
import { catalogRoutes } from './v1/catalog.routes.js';
import { collectionRoutes } from './v1/collection.routes.js';
import { deckRoutes } from './v1/decks.routes.js';
import { importRoutes } from './v1/imports.routes.js';
import { locationRoutes } from './v1/locations.routes.js';
import { meRoutes } from './v1/me.routes.js';

export interface AppOptions {
  readonly db: RuntimeDb;
  /** HMAC key for session tokens, derived from APP_SECRET. */
  readonly sessionKey: Buffer;
  /** The newest migration this build ships; readiness compares the database against it. */
  readonly expectedMigration: number;
  readonly logger: Logger;
  /** Failed sign-ins tolerated before delays begin. */
  readonly signInLimits?: SignInLimits;
  /** Starting value of network.trusted_proxy_hops, from TRUSTED_PROXY_HOPS. A stored one wins. */
  readonly trustedProxyHops?: number | undefined;
  /** Where cached card images are kept, from IMAGE_CACHE_DIR. */
  readonly imageCacheDir?: string;
  /** How card images are fetched. Tests supply one that never leaves the machine. */
  readonly imageFetch?: FetchLike;
  /** Whether an administrator account is known to exist. */
  readonly adminExists?: boolean;
}

/** What route modules need. */
export interface ApiContext {
  readonly db: RuntimeDb;
  readonly sessionKey: Buffer;
  /** Setting values the server started with, which stand in for defaults. */
  readonly startupSettings: Partial<SettingValues>;
  readonly signInThrottle: SignInThrottle;
  readonly registrationThrottle: SignInThrottle;
  /** Wrong current passwords per account on the change-password route. */
  readonly passwordThrottle: FailureThrottle;
  /** Called after an administrator changes a setting, with the new values. */
  readonly onSettingsChanged: (settings: SettingValues) => void;
  /** Card images, fetched from Scryfall on first view and kept on disk. */
  readonly images: ImageCache;
  /** Whether an administrator account exists. */
  readonly adminExists: boolean;
}

export const API_PREFIX = '/api/v1';

function isFastifyError(error: unknown): error is FastifyError {
  return error instanceof Error && 'statusCode' in error;
}

export async function buildApp(options: AppOptions): Promise<FastifyInstance> {
  // Typed as Fastify's own logger interface so plugins see the standard instance type.
  const loggerInstance: FastifyBaseLogger = options.logger;
  let trustedProxyHops = 0;
  let imageCacheMaxBytes = 0;
  const app = Fastify({
    loggerInstance,
    // Forwarded headers are believed only from the nearest trusted_proxy_hops
    // hops, counting from the socket, so the client address is the one the
    // outermost trusted proxy appended and never an entry the client wrote.
    // Read per request.
    trustProxy: (_address, hop) => hop < trustedProxyHops,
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
      if (error.headers) reply.headers(error.headers);
      return reply.code(error.statusCode).send({
        error: { code: error.code, message: error.message, details: error.details },
      });
    }
    if (hasZodFastifySchemaValidationErrors(error)) {
      const passwordIssue = error.validation.find(
        (issue) =>
          /\/(?:password|newPassword)$/.test(issue.instancePath) &&
          issue.message?.includes('Password must be'),
      );
      return reply.code(400).send({
        error: {
          code: 'validation_failed',
          message: passwordIssue?.message ?? 'The request is not valid.',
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
      // Malformed JSON, unsupported media type, body too large.
      return reply.code(error.statusCode).send({
        error: { code: 'bad_request', message: error.message },
      });
    } else {
      request.log.error({ err: error }, 'unhandled error');
    }
    return reply.code(500).send({
      error: { code: 'internal_error', message: 'Something went wrong on the server.' },
    });
  });

  const candidatePaths = [
    process.env.WEB_DIST_DIR,
    join(import.meta.dirname, 'web'),
    join(import.meta.dirname, '..', 'web'),
    join(import.meta.dirname, '..', '..', '..', 'apps', 'web', 'dist'),
  ].filter((p): p is string => Boolean(p && existsSync(p)));

  const webDistDir = candidatePaths[0];
  if (webDistDir) {
    await app.register(fastifyStatic, {
      root: webDistDir,
      prefix: '/',
      wildcard: false,
    });

    app.setNotFoundHandler((request, reply) => {
      const url = request.raw.url ?? '';
      if (url.startsWith('/api/') || url.startsWith('/healthz') || url.startsWith('/readyz')) {
        return reply.code(404).send({ error: { code: 'not_found', message: 'No such route.' } });
      }
      return reply.sendFile('index.html');
    });
  } else {
    app.setNotFoundHandler((_request, reply) =>
      reply.code(404).send({ error: { code: 'not_found', message: 'No such route.' } }),
    );
  }

  await app.register(cookie);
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

  const applySettings = (settings: SettingValues) => {
    app.log.level = settings['log.level'];
    trustedProxyHops = settings['network.trusted_proxy_hops'];
    imageCacheMaxBytes = settings['catalog.image_cache_max_mb'] * 1024 * 1024;
  };
  const startupSettings: Partial<SettingValues> =
    options.trustedProxyHops === undefined
      ? {}
      : { 'network.trusted_proxy_hops': options.trustedProxyHops };
  applySettings(await readSettings(options.db.global, startupSettings));

  const signInLimits = options.signInLimits ?? DEFAULT_SIGN_IN_LIMITS;
  const context: ApiContext = {
    db: options.db,
    sessionKey: options.sessionKey,
    startupSettings,
    signInThrottle: new SignInThrottle(signInLimits, () => trustedProxyHops > 0),
    registrationThrottle: new SignInThrottle(signInLimits, () => trustedProxyHops > 0),
    passwordThrottle: new FailureThrottle({
      freeFailures: signInLimits.perUsername,
      baseDelayMs: 1_000,
      maxDelayMs: 15 * 60_000,
      forgetAfterMs: 15 * 60_000,
    }),
    onSettingsChanged: applySettings,
    images: new ImageCache({
      dir: options.imageCacheDir ?? DEFAULT_IMAGE_CACHE_DIR,
      maxBytes: () => imageCacheMaxBytes,
      userAgent: USER_AGENT,
      log: options.logger,
      ...(options.imageFetch ? { fetch: options.imageFetch } : {}),
    }),
    adminExists: options.adminExists ?? true,
  };

  await app.register(
    healthRoutes({ db: options.db, expectedMigration: options.expectedMigration }),
  );
  await app.register(
    async (api) => {
      await api.register(authRoutes(context));
      await api.register(meRoutes(context));
      await api.register(catalogRoutes(context), { prefix: '/catalog' });
      await api.register(locationRoutes(context), { prefix: '/locations' });
      await api.register(collectionRoutes(context), { prefix: '/collection' });
      await api.register(importRoutes(context), { prefix: '/imports' });
      await api.register(deckRoutes(context), { prefix: '/decks' });
      await api.register(adminRoutes(context), { prefix: '/admin' });
      await api.register(adminCatalogRoutes(context), { prefix: '/admin/catalog' });
      api.get('/openapi.json', { schema: { hide: true } }, () => app.swagger());
    },
    { prefix: API_PREFIX },
  );

  return app;
}
