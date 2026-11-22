import type { ActorScope } from '../db/runtime.js';

export interface AuditEntry {
  readonly action: string;
  readonly targetType?: string;
  readonly targetId?: string;
  readonly detail?: Record<string, unknown>;
}

export interface AuditEvent {
  readonly id: string;
  readonly occurredAt: Date;
  readonly actorId: string;
  readonly action: string;
  readonly targetType: string | null;
  readonly targetId: string | null;
  readonly detail: unknown;
}

/**
 * Appends an event in the caller's transaction, so the record and the change
 * it describes commit or roll back together. Never put a password, token or
 * other secret in `detail`.
 */
export async function recordAudit(scope: ActorScope, entry: AuditEntry): Promise<void> {
  await scope.trx
    .insertInto('audit_event')
    .values({
      actor_id: scope.actor.userId,
      action: entry.action,
      target_type: entry.targetType ?? null,
      target_id: entry.targetId ?? null,
      detail: JSON.stringify(entry.detail ?? {}),
    })
    .execute();
}

/** Newest first. The database returns rows only to administrators. */
export async function listAuditEvents(
  scope: ActorScope,
  page: {
    limit: number;
    before?: string | undefined;
    actorId?: string | undefined;
    action?: string | undefined;
  },
): Promise<AuditEvent[]> {
  let query = scope.trx
    .selectFrom('audit_event')
    .select(['id', 'occurred_at', 'actor_id', 'action', 'target_type', 'target_id', 'detail'])
    .orderBy('id', 'desc')
    .limit(page.limit);
  if (page.before !== undefined) query = query.where('id', '<', page.before);
  if (page.actorId !== undefined) query = query.where('actor_id', '=', page.actorId);
  if (page.action !== undefined) query = query.where('action', '=', page.action);
  const rows = await query.execute();
  return rows.map((row) => ({
    id: row.id,
    occurredAt: row.occurred_at,
    actorId: row.actor_id,
    action: row.action,
    targetType: row.target_type,
    targetId: row.target_id,
    detail: row.detail,
  }));
}
