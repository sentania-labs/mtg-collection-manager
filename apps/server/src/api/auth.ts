import type { UserRole } from '@arcana/domain';
import type { FastifyReply, FastifyRequest } from 'fastify';
import fp from 'fastify-plugin';
import type { Actor, RuntimeDb } from '../db/runtime.js';
import { resolveSession } from '../identity/sessions.js';
import {
  decodeSessionCookie,
  encodeSessionCookie,
  hashSessionToken,
  SESSION_COOKIE,
} from '../identity/tokens.js';
import { forbidden, unauthenticated } from '../platform/errors.js';

export interface AuthContext {
  readonly actor: Actor;
  readonly sessionId: string;
  readonly user: { readonly id: string; readonly username: string; readonly role: UserRole };
}

declare module 'fastify' {
  interface FastifyRequest {
    /** The signed-in account, or null. Set before any handler runs. */
    auth: AuthContext | null;
  }
}

const SAFE_METHODS = new Set(['GET', 'HEAD', 'OPTIONS']);

/**
 * Resolves the session cookie on every request, and rejects state-changing
 * requests that a browser sent from another site.
 */
export const authPlugin = fp<{ db: RuntimeDb; sessionKey: Buffer }>((app, options) => {
  app.decorateRequest('auth', null);

  app.addHook('onRequest', async (request, reply) => {
    // Browsers send Origin on every cross-site request that can change state.
    // The session cookie is SameSite=Lax already; this is the second lock.
    const origin = request.headers.origin;
    if (origin !== undefined && !SAFE_METHODS.has(request.method)) {
      let originHost: string | undefined;
      try {
        originHost = new URL(origin).host;
      } catch {
        originHost = undefined;
      }
      if (originHost !== request.host) {
        throw forbidden('Cross-site requests are not accepted.');
      }
    }

    const cookie = request.cookies[SESSION_COOKIE];
    const decoded = cookie === undefined ? null : decodeSessionCookie(cookie);
    if (!decoded) return;

    // The lookup runs as the user the cookie claims to be. Row-level security
    // means a cookie naming someone else's account finds nothing.
    const actor: Actor = { userId: decoded.userId };
    const tokenHash = hashSessionToken(options.sessionKey, decoded.token);
    const resolved = await options.db.withActor(actor, (scope) => resolveSession(scope, tokenHash));
    if (!resolved) return;

    request.auth = { actor, sessionId: resolved.sessionId, user: resolved.user };
    // Fastify writes the completion line through reply.log.
    request.log = reply.log = request.log.child({ userId: resolved.user.id });
  });
});

/** Narrows `request.auth`, failing with 401 when nobody is signed in. */
export function requireAuth(request: FastifyRequest): AuthContext {
  if (!request.auth) throw unauthenticated();
  return request.auth;
}

// The two hooks below run at onRequest, before the body is parsed or validated,
// so a caller who is not allowed in learns nothing about what a route accepts.

/** An onRequest hook for routes that need a signed-in account. */
export function signedIn(request: FastifyRequest): Promise<void> {
  return request.auth ? Promise.resolve() : Promise.reject(unauthenticated());
}

/**
 * An onRequest hook for the routes that read and write an account's own
 * collection, decks, locations and imports. Administrators have none of
 * those, so they are refused. Attached inside each of those route groups,
 * it runs on the resolved route, whatever form the request URL took.
 */
export function ownedDataOnly(request: FastifyRequest): Promise<void> {
  if (!request.auth) return Promise.reject(unauthenticated());
  if (request.auth.user.role === 'admin') {
    return Promise.reject(
      forbidden(
        'Administrator accounts cannot use collection, deck or import features. Sign in with a separate user account.',
      ),
    );
  }
  return Promise.resolve();
}

/** An onRequest hook for routes only administrators may call. */
export function adminOnly(request: FastifyRequest): Promise<void> {
  if (!request.auth) return Promise.reject(unauthenticated());
  if (request.auth.user.role !== 'admin') {
    return Promise.reject(forbidden('Only an administrator can do that.'));
  }
  return Promise.resolve();
}

export function setSessionCookie(
  request: FastifyRequest,
  reply: FastifyReply,
  session: { userId: string; token: string; expiresAt: Date },
): void {
  void reply.setCookie(SESSION_COOKIE, encodeSessionCookie(session.userId, session.token), {
    path: '/',
    httpOnly: true,
    sameSite: 'lax',
    // Set whenever the request arrived over HTTPS, including through a proxy
    // that says so in X-Forwarded-Proto.
    secure: request.protocol === 'https',
    expires: session.expiresAt,
  });
}

export function clearSessionCookie(request: FastifyRequest, reply: FastifyReply): void {
  void reply.clearCookie(SESSION_COOKIE, {
    path: '/',
    httpOnly: true,
    sameSite: 'lax',
    secure: request.protocol === 'https',
  });
}
