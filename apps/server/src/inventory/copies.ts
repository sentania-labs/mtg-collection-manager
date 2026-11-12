import type { Condition, Finish } from '@arcana/domain';
import { sql } from 'kysely';
import type { ActorScope } from '../db/runtime.js';
import { conflict, notFound } from '../platform/errors.js';
import { getLot, lockInventory, moveOneCard } from './lots.js';

/**
 * Individually identified copies: one particular card out of a lot, with a
 * label of its own. A copy is a member of its lot and never an addition to
 * it. This is what alter images and provenance will attach to.
 *
 * Every query filters by the actor as well as relying on row-level security.
 */

export interface CopyView {
  id: string;
  lotId: string;
  label: string;
  note: string | null;
  createdAt: Date;
  updatedAt: Date;
}

const COPY_COLUMNS = ['id', 'lot_id', 'label', 'note', 'created_at', 'updated_at'] as const;

interface CopyRow {
  id: string;
  lot_id: string;
  label: string;
  note: string | null;
  created_at: Date;
  updated_at: Date;
}

function toCopy(row: CopyRow): CopyView {
  return {
    id: row.id,
    lotId: row.lot_id,
    label: row.label,
    note: row.note,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  };
}

export async function getCopy(scope: ActorScope, id: string): Promise<CopyView | undefined> {
  const row = await scope.trx
    .selectFrom('physical_copy')
    .select(COPY_COLUMNS)
    .where('owner_id', '=', scope.actor.userId)
    .where('id', '=', id)
    .executeTakeFirst();
  return row && toCopy(row);
}

/** A lot's copies, oldest first. Undefined when the actor has no such lot. */
export async function listCopies(
  scope: ActorScope,
  lotId: string,
): Promise<CopyView[] | undefined> {
  if (!(await getLot(scope, lotId))) return undefined;
  const rows = await scope.trx
    .selectFrom('physical_copy')
    .select(COPY_COLUMNS)
    .where('owner_id', '=', scope.actor.userId)
    .where('lot_id', '=', lotId)
    .orderBy('created_at')
    .orderBy('id')
    .execute();
  return rows.map(toCopy);
}

/** Marks one of a lot's cards as a particular copy. The lot's quantity does not change. */
export async function createCopy(
  scope: ActorScope,
  lotId: string,
  input: { label: string; note: string | null },
): Promise<CopyView> {
  await lockInventory(scope);
  const lot = await getLot(scope, lotId);
  if (!lot) throw notFound('Lot');
  if (lot.copies >= lot.quantity) {
    throw conflict(
      lot.quantity === 0
        ? 'That lot is empty: there is no card to identify.'
        : `All ${lot.quantity} of these cards are already individually identified.`,
    );
  }
  const row = await scope.trx
    .insertInto('physical_copy')
    .values({
      owner_id: scope.actor.userId,
      lot_id: lotId,
      label: input.label,
      note: input.note,
    })
    .returning(COPY_COLUMNS)
    .executeTakeFirstOrThrow();
  return toCopy(row);
}

export interface CopyChange {
  label?: string | undefined;
  note?: string | null | undefined;
  finish?: Finish | undefined;
  condition?: Condition | undefined;
  language?: string | undefined;
  locationId?: string | null | undefined;
}

/**
 * Changes a copy. Giving it a finish, condition, language or place of its own
 * takes that one card out of its lot and puts it in the lot for what it now
 * is, which is made if there is none. The copy keeps its id.
 */
export async function updateCopy(
  scope: ActorScope,
  id: string,
  change: CopyChange,
): Promise<CopyView> {
  await lockInventory(scope);
  const copy = await getCopy(scope, id);
  if (!copy) throw notFound('Copy');
  const lot = await getLot(scope, copy.lotId);
  if (!lot) throw notFound('Copy');

  const target = {
    printingId: lot.printing.printingId,
    finish: change.finish ?? lot.finish,
    condition: change.condition ?? lot.condition,
    language: change.language ?? lot.language,
    locationId: change.locationId === undefined ? (lot.location?.id ?? null) : change.locationId,
  };
  const moves =
    target.finish !== lot.finish ||
    target.condition !== lot.condition ||
    target.language !== lot.language ||
    target.locationId !== (lot.location?.id ?? null);
  const lotId = moves ? await moveOneCard(scope, lot.id, target) : lot.id;

  const row = await scope.trx
    .updateTable('physical_copy')
    .set({
      lot_id: lotId,
      ...(change.label === undefined ? {} : { label: change.label }),
      ...(change.note === undefined ? {} : { note: change.note }),
      updated_at: sql<Date>`now()`,
    })
    .where('owner_id', '=', scope.actor.userId)
    .where('id', '=', id)
    .returning(COPY_COLUMNS)
    .executeTakeFirstOrThrow();
  return toCopy(row);
}

/** Stops treating a card as a particular copy. The card stays in its lot. */
export async function deleteCopy(scope: ActorScope, id: string): Promise<boolean> {
  const result = await scope.trx
    .deleteFrom('physical_copy')
    .where('owner_id', '=', scope.actor.userId)
    .where('id', '=', id)
    .executeTakeFirst();
  return result.numDeletedRows > 0n;
}
