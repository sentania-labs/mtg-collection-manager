import { lastAdminViolation, type UserRole } from '@arcana/domain';
import { sql, type Selectable } from 'kysely';
import type { ActorScope } from '../db/runtime.js';
import type { AppUserTable } from '../db/schema.js';
import { conflict, notFound } from '../platform/errors.js';

export interface User {
  readonly id: string;
  readonly username: string;
  readonly role: UserRole;
  readonly disabled: boolean;
  readonly emailVerified: boolean;
  readonly createdAt: Date;
  readonly updatedAt: Date;
}

const USER_COLUMNS = [
  'id',
  'username',
  'role',
  'disabled_at',
  'email_verified_at',
  'created_at',
  'updated_at',
] as const;
type UserRow = Pick<Selectable<AppUserTable>, (typeof USER_COLUMNS)[number]>;

function toUser(row: UserRow): User {
  return {
    id: row.id,
    username: row.username,
    role: row.role,
    disabled: row.disabled_at !== null,
    emailVerified: row.email_verified_at !== null,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  };
}

/**
 * The moment the statement runs, not the moment its transaction began. A
 * reset that had to wait for a sign-in in progress must end the session that
 * sign-in just created.
 */
const endSessionsNow = sql<Date>`clock_timestamp()`;

function isUniqueViolation(error: unknown): boolean {
  return typeof error === 'object' && error !== null && 'code' in error && error.code === '23505';
}

/** The actor's own account. */
export async function getSelf(scope: ActorScope): Promise<User | undefined> {
  return getUser(scope, scope.actor.userId);
}

/** Row-level security returns the account only to itself and to administrators. */
export async function getUser(scope: ActorScope, id: string): Promise<User | undefined> {
  const row = await scope.trx
    .selectFrom('app_user')
    .select(USER_COLUMNS)
    .where('id', '=', id)
    .executeTakeFirst();
  return row && toUser(row);
}

export async function listUsers(scope: ActorScope): Promise<User[]> {
  const rows = await scope.trx
    .selectFrom('app_user')
    .select(USER_COLUMNS)
    .orderBy('username')
    .execute();
  return rows.map(toUser);
}

export async function createUser(
  scope: ActorScope,
  input: { username: string; role: UserRole; passwordHash: string },
): Promise<User> {
  try {
    const row = await scope.trx
      .insertInto('app_user')
      .values({ username: input.username, role: input.role, password_hash: input.passwordHash })
      .returning(USER_COLUMNS)
      .executeTakeFirstOrThrow();
    return toUser(row);
  } catch (error) {
    if (isUniqueViolation(error)) throw conflict('That username is already taken.');
    throw error;
  }
}

/**
 * Changes an account's role or enabled state. Disabling an account also ends
 * its sessions. Refuses to leave the installation without an active
 * administrator.
 */
export async function updateUserStanding(
  scope: ActorScope,
  id: string,
  change: { role?: UserRole | undefined; disabled?: boolean | undefined },
): Promise<User> {
  // Serialises standing changes, so two administrators demoting each other at
  // the same moment cannot both pass the last-administrator check.
  await sql`SELECT pg_advisory_xact_lock(hashtext('arcana.user-standing'))`.execute(scope.trx);

  const locked = await scope.trx
    .selectFrom('app_user')
    .select('id')
    .where('id', '=', id)
    .forUpdate()
    .executeTakeFirst();
  if (!locked) throw notFound('User');
  const current = await getUser(scope, id);
  if (!current) throw notFound('User');
  if (change.role === 'admin' && current.role !== 'admin') {
    const owns = await sql<{
      owns: boolean;
    }>`SELECT account_owns_data(${id}::uuid) AS owns`.execute(scope.trx);
    if (owns.rows[0]?.owns) {
      throw conflict('This account owns collection data. Use a separate administrator account.');
    }
  }

  const next = {
    role: change.role ?? current.role,
    disabled: change.disabled ?? current.disabled,
  };
  const others = await scope.trx
    .selectFrom('app_user')
    .select((eb) => eb.fn.countAll<string>().as('count'))
    .where('role', '=', 'admin')
    .where('disabled_at', 'is', null)
    .where('id', '<>', id)
    .executeTakeFirstOrThrow();
  const violation = lastAdminViolation(current, next, Number(others.count));
  if (violation) throw conflict(violation);

  const becomingDisabled = next.disabled && !current.disabled;
  const row = await scope.trx
    .updateTable('app_user')
    .set((eb) => ({
      role: next.role,
      disabled_at: next.disabled ? eb.fn.coalesce('disabled_at', sql<Date>`now()`) : null,
      sessions_valid_after: becomingDisabled ? endSessionsNow : eb.ref('sessions_valid_after'),
      updated_at: sql<Date>`now()`,
    }))
    .where('id', '=', id)
    .returning(USER_COLUMNS)
    .executeTakeFirst();
  if (!row) throw notFound('User');
  return toUser(row);
}

/** Marks an account's email as verified by administrator decision. False when it already was. */
export async function markEmailVerified(scope: ActorScope, id: string): Promise<boolean> {
  const result = await sql<{
    marked: boolean;
  }>`SELECT admin_mark_email_verified(${id}::uuid) AS marked`.execute(scope.trx);
  return result.rows[0]?.marked ?? false;
}

/**
 * Sets an account's password. `endSessions` ends every session the account
 * has, which is what an administrator's reset should do.
 *
 * `ifCurrentHashIs` makes the change conditional on the stored hash still
 * being the one the caller verified, and returns false when it is not.
 */
export async function setPassword(
  scope: ActorScope,
  id: string,
  passwordHash: string,
  options: { endSessions: boolean; ifCurrentHashIs?: string },
): Promise<boolean> {
  let update = scope.trx
    .updateTable('app_user')
    .set((eb) => ({
      password_hash: passwordHash,
      sessions_valid_after: options.endSessions ? endSessionsNow : eb.ref('sessions_valid_after'),
      updated_at: sql<Date>`now()`,
    }))
    .where('id', '=', id);
  if (options.ifCurrentHashIs !== undefined) {
    update = update.where('password_hash', '=', options.ifCurrentHashIs);
  }
  const result = await update.executeTakeFirst();
  if (result.numUpdatedRows > 0n) return true;
  if (options.ifCurrentHashIs !== undefined) return false;
  throw notFound('User');
}

/** The actor's own password hash, for confirming the current password. */
export async function getOwnPasswordHash(scope: ActorScope): Promise<string | undefined> {
  const row = await scope.trx
    .selectFrom('app_user')
    .select('password_hash')
    .where('id', '=', scope.actor.userId)
    .executeTakeFirst();
  return row?.password_hash;
}

/**
 * Locks the actor's own account row until the transaction ends and returns
 * its current credentials. Sign-in uses this to close the gap between
 * verifying a password and creating the session: an administrator's reset or
 * disable either finished before this returns, and is visible here, or waits
 * until the new session exists and then ends it.
 */
export async function lockOwnCredentials(
  scope: ActorScope,
): Promise<{ passwordHash: string; disabled: boolean; verificationPending: boolean } | undefined> {
  const row = await scope.trx
    .selectFrom('app_user')
    .select(['password_hash', 'disabled_at', 'email_verification_pending'])
    .where('id', '=', scope.actor.userId)
    .forShare()
    .executeTakeFirst();
  return (
    row && {
      passwordHash: row.password_hash,
      disabled: row.disabled_at !== null,
      verificationPending: row.email_verification_pending,
    }
  );
}
