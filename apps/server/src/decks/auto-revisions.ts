import { sql } from 'kysely';
import type { ActorScope, RuntimeDb } from '../db/runtime.js';
import { readSettings } from '../identity/settings.js';
import type { Logger } from '../platform/logger.js';
import { EMPTY_LIST_HASH, lockDeck, takeRevision } from './store.js';

/**
 * Automatic revisions.
 *
 * Every edit to a deck's list is kept as it is made, but an edit is not a
 * revision. When a list has changes that are in no revision yet and has then
 * been left alone for a while (half an hour unless an administrator says
 * otherwise), a revision is taken of it, so that an evening's work becomes a
 * point in the deck's history without anyone pressing Save, and never one
 * revision per edit. The revision is dated by the last edit, not by when the
 * worker got to it: that is when the list became what the revision holds.
 *
 * The worker runs this once a minute. It does the work as each account in
 * turn, through the same transaction helper and the same functions a request
 * uses, so row-level security applies to it exactly as it does to a request:
 * while it works for one account it can see and change only that account's
 * decks.
 */

/**
 * Takes a revision of each of the actor's decks whose list differs from its
 * latest revision and has not changed for `idleMinutes`. Returns how many
 * were taken.
 */
export async function takeDueRevisions(scope: ActorScope, idleMinutes: number): Promise<number> {
  const idle = sql`d.list_changed_at <= now() - make_interval(mins => ${idleMinutes}::int)`;
  const due = await sql<{ id: string }>`
    SELECT d.id
      FROM deck d
      LEFT JOIN deck_revision h ON h.id = d.head_revision_id AND h.owner_id = d.owner_id
     WHERE d.owner_id = ${scope.actor.userId} AND d.deleted_at IS NULL AND ${idle}
       AND deck_list_hash(d.id) <> coalesce(h.content_hash, ${EMPTY_LIST_HASH})
     ORDER BY d.id`.execute(scope.trx);

  let taken = 0;
  for (const { id } of due.rows) {
    await lockDeck(scope, id);
    // Looked at again under the lock: an edit may have landed in between,
    // and a list being edited is not one that has been left alone.
    const still = await sql`
      SELECT 1 FROM deck d
       WHERE d.owner_id = ${scope.actor.userId} AND d.id = ${id} AND ${idle}`.execute(scope.trx);
    if (still.rows.length === 0) continue;
    if (await takeRevision(scope, id, { kind: 'auto', datedByLastEdit: true })) taken += 1;
  }
  return taken;
}

export interface SweepResult {
  accounts: number;
  revisions: number;
  /** Accounts whose decks could not be looked at this time. They are tried again next time. */
  failed: number;
}

/**
 * One pass over every account. `accounts` lists their ids; the worker reads
 * them as the role that owns the tables, which is the one thing here that
 * does not happen as an account.
 */
export async function sweepAutoRevisions(deps: {
  db: RuntimeDb;
  accounts: () => Promise<string[]>;
  log: Logger;
}): Promise<SweepResult> {
  const idleMinutes = (await readSettings(deps.db.global))['decks.auto_revision_idle_minutes'];
  const result: SweepResult = { accounts: 0, revisions: 0, failed: 0 };
  for (const userId of await deps.accounts()) {
    result.accounts += 1;
    try {
      result.revisions += await deps.db.withActor({ userId }, (scope) =>
        takeDueRevisions(scope, idleMinutes),
      );
    } catch (error) {
      // One account's trouble must not hold up everyone else's.
      result.failed += 1;
      deps.log.error({ err: error, userId }, 'worker: automatic revisions failed for an account');
    }
  }
  if (result.revisions > 0) {
    deps.log.info({ revisions: result.revisions }, 'worker: automatic revisions taken');
  }
  return result;
}
