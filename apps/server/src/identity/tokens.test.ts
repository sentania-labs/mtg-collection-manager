import { describe, expect, it } from 'vitest';
import {
  decodeSessionCookie,
  deriveKey,
  encodeSessionCookie,
  hashSessionToken,
  newSessionToken,
} from './tokens.js';

const userId = '0b8f7c1e-2f3a-4c5d-8e9f-0a1b2c3d4e5f';

describe('session cookie', () => {
  it('round-trips a user id and token', () => {
    const token = newSessionToken();
    expect(decodeSessionCookie(encodeSessionCookie(userId, token))).toEqual({ userId, token });
  });

  it.each([
    '',
    'no-separator',
    `${userId}.`,
    `${userId}.short`,
    `not-a-uuid.${'a'.repeat(43)}`,
    `${userId.toUpperCase()}.${'a'.repeat(43)}`,
    `${userId}.${'a'.repeat(42)}!`,
    `${userId}.${'a'.repeat(44)}`,
  ])('rejects a malformed value: %j', (value) => {
    expect(decodeSessionCookie(value)).toBeNull();
  });
});

describe('session token hashing', () => {
  it('generates distinct tokens', () => {
    expect(newSessionToken()).not.toBe(newSessionToken());
  });

  it('is deterministic for one key and differs between keys', () => {
    const token = newSessionToken();
    const key = deriveKey('a'.repeat(32), 'session-token');
    const otherKey = deriveKey('b'.repeat(32), 'session-token');
    expect(hashSessionToken(key, token).equals(hashSessionToken(key, token))).toBe(true);
    expect(hashSessionToken(key, token).equals(hashSessionToken(otherKey, token))).toBe(false);
  });

  it('derives different keys for different purposes', () => {
    const secret = 'c'.repeat(32);
    expect(deriveKey(secret, 'session-token').equals(deriveKey(secret, 'other'))).toBe(false);
  });
});
