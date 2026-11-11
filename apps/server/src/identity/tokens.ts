import { createHmac, hkdfSync, randomBytes } from 'node:crypto';

/**
 * Session tokens. The browser holds `<user id>.<token>`; the database holds
 * only an HMAC of the token, keyed from APP_SECRET, so neither a copy of the
 * database nor a copy of the secret is enough on its own to forge a session.
 *
 * The user id travels with the token so the session can be looked up *as that
 * user*, under row-level security, with no privileged lookup path: a forged
 * user id simply finds no session.
 */

export const SESSION_COOKIE = 'arcana_session';

const UUID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
const TOKEN_PATTERN = /^[A-Za-z0-9_-]{43}$/;

export function isUuid(value: string): boolean {
  return UUID_PATTERN.test(value);
}

/** Derives an independent key for one purpose from the application secret. */
export function deriveKey(appSecret: string, purpose: string): Buffer {
  return Buffer.from(hkdfSync('sha256', appSecret, Buffer.alloc(0), `arcana/${purpose}`, 32));
}

export function newSessionToken(): string {
  return randomBytes(32).toString('base64url');
}

export function hashSessionToken(key: Buffer, token: string): Buffer {
  return createHmac('sha256', key).update(token).digest();
}

export function encodeSessionCookie(userId: string, token: string): string {
  return `${userId}.${token}`;
}

export function decodeSessionCookie(value: string): { userId: string; token: string } | null {
  const separator = value.indexOf('.');
  if (separator === -1) return null;
  const userId = value.slice(0, separator);
  const token = value.slice(separator + 1);
  if (!isUuid(userId) || !TOKEN_PATTERN.test(token)) return null;
  return { userId, token };
}
