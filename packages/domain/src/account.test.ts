import { describe, expect, it } from 'vitest';
import {
  checkPassword,
  lastAdminViolation,
  normalizeUsername,
  PASSWORD_MAX_LENGTH,
  PASSWORD_MIN_LENGTH,
} from './account.js';

describe('normalizeUsername', () => {
  it('lower-cases and trims', () => {
    expect(normalizeUsername('  Scott.B ')).toEqual({ ok: true, value: 'scott.b' });
  });

  it.each(['ab', 'a'.repeat(255), ''])('rejects a username of the wrong length: %j', (name) => {
    expect(normalizeUsername(name).ok).toBe(false);
  });

  it.each(['.scott', '-scott', '_scott', 'sc ott', 'scott@home', 'scött', 'a/b/c'])(
    'rejects characters outside the allowed set: %j',
    (name) => {
      expect(normalizeUsername(name).ok).toBe(false);
    },
  );

  it.each(['abc', 'a.b-c_d', '9lives', 'a'.repeat(254), 'name+cards@example.com'])(
    'accepts %j',
    (name) => {
      expect(normalizeUsername(name)).toEqual({ ok: true, value: name });
    },
  );
});

describe('checkPassword', () => {
  it('rejects a password shorter than the minimum', () => {
    expect(checkPassword('x'.repeat(PASSWORD_MIN_LENGTH - 1)).ok).toBe(false);
  });

  it('accepts the minimum and maximum lengths', () => {
    expect(checkPassword('x'.repeat(PASSWORD_MIN_LENGTH)).ok).toBe(true);
    expect(checkPassword('x'.repeat(PASSWORD_MAX_LENGTH)).ok).toBe(true);
  });

  it('rejects a password longer than the maximum', () => {
    expect(checkPassword('x'.repeat(PASSWORD_MAX_LENGTH + 1)).ok).toBe(false);
  });

  it('counts characters, not UTF-16 units', () => {
    // Eleven emoji are 22 UTF-16 units but only 11 characters.
    expect(checkPassword('🂡'.repeat(PASSWORD_MIN_LENGTH - 1)).ok).toBe(false);
  });

  it('has no composition rules', () => {
    expect(checkPassword('correct horse battery staple').ok).toBe(true);
  });
});

describe('lastAdminViolation', () => {
  const admin = { role: 'admin', disabled: false } as const;
  const user = { role: 'user', disabled: false } as const;

  it('blocks demoting the only active administrator', () => {
    expect(lastAdminViolation(admin, user, 0)).not.toBeNull();
  });

  it('blocks disabling the only active administrator', () => {
    expect(lastAdminViolation(admin, { role: 'admin', disabled: true }, 0)).not.toBeNull();
  });

  it('allows the change when another active administrator exists', () => {
    expect(lastAdminViolation(admin, user, 1)).toBeNull();
  });

  it('ignores changes to accounts that are not active administrators', () => {
    expect(lastAdminViolation(user, { role: 'user', disabled: true }, 0)).toBeNull();
    expect(lastAdminViolation({ role: 'admin', disabled: true }, user, 0)).toBeNull();
  });

  it('allows changes that keep the account an active administrator', () => {
    expect(lastAdminViolation(admin, admin, 0)).toBeNull();
  });
});
