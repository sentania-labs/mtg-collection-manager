import type { UserRole } from '@arcana/domain';
import { sql } from 'kysely';
import type { ActorScope } from '../db/runtime.js';

export interface Session {
  readonly id: string;
  readonly createdAt: Date;
  readonly expiresAt: Date;
  readonly userAgent: string | null;
}

export interface ResolvedSession {
  readonly sessionId: string;
  readonly user: { readonly id: string; readonly username: string; readonly role: UserRole };
}

const SESSION_COLUMNS = ['id', 'created_at', 'expires_at', 'user_agent'] as const;

function toSession(row: {
  id: string;
  created_at: Date;
  expires_at: Date;
  user_agent: string | null;
}): Session {
  return {
    id: row.id,
    createdAt: row.created_at,
    expiresAt: row.expires_at,
    userAgent: row.user_agent,
  };
}

// Every query below filters by the actor as well as relying on row-level
// security. The filter is the application's layer; the policy is the backstop.

export async function createSession(
  scope: ActorScope,
  input: { tokenHash: Buffer; lifetimeHours: number; userAgent: string | null },
): Promise<Session> {
  const row = await scope.trx
    .insertInto('session')
    .values({
      owner_id: scope.actor.userId,
      token_hash: input.tokenHash,
      expires_at: sql<Date>`now() + make_interval(hours => ${input.lifetimeHours})`,
      user_agent: input.userAgent?.slice(0, 255) ?? null,
    })
    .returning(SESSION_COLUMNS)
    .executeTakeFirstOrThrow();
  return toSession(row);
}

/**
 * Finds the live session for a token. A session is live when it has not
 * expired, its account is enabled, and it was created after the account's
 * sessions were last ended.
 */
export async function resolveSession(
  scope: ActorScope,
  tokenHash: Buffer,
): Promise<ResolvedSession | undefined> {
  const row = await scope.trx
    .selectFrom('session')
    .innerJoin('app_user', 'app_user.id', 'session.owner_id')
    .select(['session.id as session_id', 'app_user.id', 'app_user.username', 'app_user.role'])
    .where('session.owner_id', '=', scope.actor.userId)
    .where('session.token_hash', '=', tokenHash)
    .where('session.expires_at', '>', sql<Date>`now()`)
    .where('app_user.disabled_at', 'is', null)
    .whereRef('session.created_at', '>=', 'app_user.sessions_valid_after')
    .executeTakeFirst();
  return (
    row && {
      sessionId: row.session_id,
      user: { id: row.id, username: row.username, role: row.role },
    }
  );
}

export async function listSessions(scope: ActorScope): Promise<Session[]> {
  const rows = await scope.trx
    .selectFrom('session')
    .select(SESSION_COLUMNS)
    .where('owner_id', '=', scope.actor.userId)
    .where('expires_at', '>', sql<Date>`now()`)
    .orderBy('created_at', 'desc')
    .execute();
  return rows.map(toSession);
}

/** Returns false when the actor has no such session, including when it is someone else's. */
export async function deleteSession(scope: ActorScope, id: string): Promise<boolean> {
  const result = await scope.trx
    .deleteFrom('session')
    .where('owner_id', '=', scope.actor.userId)
    .where('id', '=', id)
    .executeTakeFirst();
  return result.numDeletedRows > 0n;
}

export async function deleteOtherSessions(scope: ActorScope, keepId: string): Promise<void> {
  await scope.trx
    .deleteFrom('session')
    .where('owner_id', '=', scope.actor.userId)
    .where('id', '<>', keepId)
    .execute();
}

export async function deleteExpiredSessions(scope: ActorScope): Promise<void> {
  await scope.trx
    .deleteFrom('session')
    .where('owner_id', '=', scope.actor.userId)
    .where('expires_at', '<=', sql<Date>`now()`)
    .execute();
}
