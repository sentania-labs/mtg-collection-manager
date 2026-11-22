/**
 * Account rules shared by the server (the authority) and, later, the web client
 * (instant feedback). Pure functions, no I/O.
 */

export const USER_ROLES = ['admin', 'user'] as const;
export type UserRole = (typeof USER_ROLES)[number];

export const USERNAME_MIN_LENGTH = 3;
export const USERNAME_MAX_LENGTH = 254;
export const PASSWORD_MIN_LENGTH = 12;
export const PASSWORD_MAX_LENGTH = 256;

/** The stored form of a username. The database check constraint mirrors this pattern. */
const USERNAME_PATTERN = /^[a-z0-9][a-z0-9._-]*$/;
const EMAIL_PATTERN =
  /^[a-z0-9.!#$%&'*+/=?^_`{|}~-]+@[a-z0-9](?:[a-z0-9-]*[a-z0-9])?(?:\.[a-z0-9](?:[a-z0-9-]*[a-z0-9])?)+$/;

export type RuleResult<T> = { ok: true; value: T } | { ok: false; reason: string };

/**
 * Usernames are case-insensitive for people and lower case in storage:
 * "Scott" and "scott" are the same account.
 */
export function normalizeUsername(input: string): RuleResult<string> {
  const value = input.trim().toLowerCase();
  if (value.length < USERNAME_MIN_LENGTH || value.length > USERNAME_MAX_LENGTH) {
    return {
      ok: false,
      reason: `Username must be ${USERNAME_MIN_LENGTH} to ${USERNAME_MAX_LENGTH} characters.`,
    };
  }
  if (!USERNAME_PATTERN.test(value) && !EMAIL_PATTERN.test(value)) {
    return {
      ok: false,
      reason:
        'Enter an email address or a username starting with a letter or digit and containing only letters, digits, dot, underscore and hyphen.',
    };
  }
  return { ok: true, value };
}

/**
 * Length is the only password rule. Composition rules (a digit, a symbol) make
 * passwords harder to remember without making them harder to guess.
 */
export function checkPassword(password: string): RuleResult<string> {
  // Characters as people count them (code points), not UTF-16 units.
  let length = 0;
  for (const _character of password) length += 1;
  if (length < PASSWORD_MIN_LENGTH) {
    return { ok: false, reason: `Password must be at least ${PASSWORD_MIN_LENGTH} characters.` };
  }
  if (length > PASSWORD_MAX_LENGTH) {
    return { ok: false, reason: `Password must be at most ${PASSWORD_MAX_LENGTH} characters.` };
  }
  return { ok: true, value: password };
}

export interface AccountStanding {
  readonly role: UserRole;
  readonly disabled: boolean;
}

/**
 * An installation must always keep one administrator who can sign in, because
 * administration is required to manage the installation. Returns a
 * reason when changing `current` to `next` would leave none.
 *
 * `otherActiveAdmins` counts enabled administrators other than this account.
 */
export function lastAdminViolation(
  current: AccountStanding,
  next: AccountStanding,
  otherActiveAdmins: number,
): string | null {
  const isActiveAdmin = (s: AccountStanding) => s.role === 'admin' && !s.disabled;
  if (isActiveAdmin(current) && !isActiveAdmin(next) && otherActiveAdmins === 0) {
    return 'This is the only active administrator. Promote another account first.';
  }
  return null;
}
