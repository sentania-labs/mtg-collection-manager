import type { LocationKind } from '@arcana/domain';
import { sql } from 'kysely';
import type { ActorScope } from '../db/runtime.js';
import { AppError, conflict, invalid, notFound } from '../platform/errors.js';
import { changeLot, lockInventory } from './lots.js';

/**
 * Storage locations: the binders, boxes and deck boxes an account keeps its
 * cards in. A location may sit inside another.
 *
 * Every query filters by the actor as well as relying on row-level security.
 */

export interface LocationView {
  id: string;
  name: string;
  kind: LocationKind;
  parentId: string | null;
  /** The names from the outermost location down to this one. */
  path: string[];
  /** Lots kept here that hold cards, and how many cards that is. Not counting locations inside. */
  lots: number;
  cards: number;
  createdAt: Date;
  updatedAt: Date;
}

interface LocationRow {
  id: string;
  name: string;
  kind: LocationKind;
  parent_id: string | null;
  created_at: Date;
  updated_at: Date;
  lots: string;
  cards: string;
}

function pgError(error: unknown): { code?: string; constraint?: string } {
  return typeof error === 'object' && error !== null ? error : {};
}

/** Turns the database's refusal of a location into the answer a person can act on. */
function locationError(error: unknown): unknown {
  const { code, constraint } = pgError(error);
  if (code === '23505' && constraint === 'location_sibling_name_key') {
    return conflict('There is already a location with that name there.');
  }
  if (code === '23514' && constraint === 'location_no_cycle') {
    return invalid('A location cannot be put inside itself.');
  }
  return error;
}

export async function listLocations(scope: ActorScope): Promise<LocationView[]> {
  const result = await sql<LocationRow>`
    SELECT loc.id, loc.name, loc.kind, loc.parent_id, loc.created_at, loc.updated_at,
           count(l.id) AS lots, coalesce(sum(l.quantity), 0) AS cards
      FROM location loc
      LEFT JOIN inventory_lot l
        ON l.location_id = loc.id AND l.owner_id = loc.owner_id AND l.quantity > 0
     WHERE loc.owner_id = ${scope.actor.userId}
     GROUP BY loc.id`.execute(scope.trx);

  const byId = new Map(result.rows.map((row) => [row.id, row]));
  const pathOf = (row: LocationRow): string[] => {
    const names = [row.name];
    let at = row.parent_id === null ? undefined : byId.get(row.parent_id);
    // Bounded, although the database does not let a location be inside itself.
    for (let steps = 0; at && steps < 64; steps += 1) {
      names.unshift(at.name);
      at = at.parent_id === null ? undefined : byId.get(at.parent_id);
    }
    return names;
  };
  return result.rows
    .map((row) => ({
      id: row.id,
      name: row.name,
      kind: row.kind,
      parentId: row.parent_id,
      path: pathOf(row),
      lots: Number(row.lots),
      cards: Number(row.cards),
      createdAt: row.created_at,
      updatedAt: row.updated_at,
    }))
    .sort((a, b) => comparePaths(a.path, b.path));
}

function comparePaths(a: string[], b: string[]): number {
  const shared = Math.min(a.length, b.length);
  for (let i = 0; i < shared; i += 1) {
    const order = String(a[i]).localeCompare(String(b[i]), 'en', { sensitivity: 'base' });
    if (order !== 0) return order;
  }
  return a.length - b.length;
}

export async function getLocation(
  scope: ActorScope,
  id: string,
): Promise<LocationView | undefined> {
  return (await listLocations(scope)).find((location) => location.id === id);
}

async function requireLocation(scope: ActorScope, id: string, what = 'Location'): Promise<void> {
  const row = await scope.trx
    .selectFrom('location')
    .select('id')
    .where('owner_id', '=', scope.actor.userId)
    .where('id', '=', id)
    .executeTakeFirst();
  if (!row) throw notFound(what);
}

export async function createLocation(
  scope: ActorScope,
  input: { name: string; kind: LocationKind; parentId: string | null },
): Promise<LocationView> {
  // Locations change one at a time too. The check that a location is not
  // inside itself reads the others, and two moves at once could each pass it
  // and together make a loop; a parent could be removed under a new child.
  await lockInventory(scope);
  if (input.parentId !== null) await requireLocation(scope, input.parentId, 'Parent location');
  let id: string;
  try {
    const row = await scope.trx
      .insertInto('location')
      .values({
        owner_id: scope.actor.userId,
        name: input.name,
        kind: input.kind,
        parent_id: input.parentId,
      })
      .returning('id')
      .executeTakeFirstOrThrow();
    id = row.id;
  } catch (error) {
    throw locationError(error);
  }
  const created = await getLocation(scope, id);
  if (!created) throw notFound('Location');
  return created;
}

export async function updateLocation(
  scope: ActorScope,
  id: string,
  change: {
    name?: string | undefined;
    kind?: LocationKind | undefined;
    parentId?: string | null | undefined;
  },
): Promise<LocationView> {
  await lockInventory(scope);
  await requireLocation(scope, id);
  if (change.parentId !== undefined && change.parentId !== null) {
    if (change.parentId === id) throw invalid('A location cannot be put inside itself.');
    await requireLocation(scope, change.parentId, 'Parent location');
  }
  try {
    await scope.trx
      .updateTable('location')
      .set({
        ...(change.name === undefined ? {} : { name: change.name }),
        ...(change.kind === undefined ? {} : { kind: change.kind }),
        ...(change.parentId === undefined ? {} : { parent_id: change.parentId }),
        updated_at: sql<Date>`now()`,
      })
      .where('owner_id', '=', scope.actor.userId)
      .where('id', '=', id)
      .execute();
  } catch (error) {
    throw locationError(error);
  }
  const updated = await getLocation(scope, id);
  if (!updated) throw notFound('Location');
  return updated;
}

/**
 * Removes a location. One that still holds cards is removed only when the
 * caller says where the cards go: `moveLotsTo` is another location, or null
 * for nowhere in particular. Left undefined, a location with cards in it is
 * refused, and the answer says how many.
 */
export async function deleteLocation(
  scope: ActorScope,
  id: string,
  moveLotsTo: string | null | undefined,
): Promise<void> {
  await lockInventory(scope);
  await requireLocation(scope, id);
  if (moveLotsTo === id) throw invalid('Cards cannot be moved to the location being removed.');
  if (moveLotsTo !== undefined && moveLotsTo !== null) {
    await requireLocation(scope, moveLotsTo, 'Destination location');
  }

  const inside = await scope.trx
    .selectFrom('location')
    .select((eb) => eb.fn.countAll<string>().as('count'))
    .where('owner_id', '=', scope.actor.userId)
    .where('parent_id', '=', id)
    .executeTakeFirstOrThrow();
  if (Number(inside.count) > 0) {
    throw conflict('That location has other locations inside it. Move or remove those first.');
  }

  const lots = await scope.trx
    .selectFrom('inventory_lot')
    .select(['id', 'quantity'])
    .where('owner_id', '=', scope.actor.userId)
    .where('location_id', '=', id)
    .where('quantity', '>', 0)
    .execute();
  if (lots.length > 0 && moveLotsTo === undefined) {
    const cards = lots.reduce((sum, lot) => sum + lot.quantity, 0);
    throw new AppError(
      409,
      'location_in_use',
      `That location holds ${cards} card${cards === 1 ? '' : 's'}. Say where they should go.`,
      { lots: lots.length, cards },
    );
  }
  for (const lot of lots) {
    await changeLot(scope, lot.id, { locationId: moveLotsTo ?? null });
  }

  // Emptied lots are history. They no longer need to say where they were.
  await scope.trx
    .updateTable('inventory_lot')
    .set({ location_id: null })
    .where('owner_id', '=', scope.actor.userId)
    .where('location_id', '=', id)
    .where('quantity', '=', 0)
    .execute();
  await scope.trx
    .deleteFrom('location')
    .where('owner_id', '=', scope.actor.userId)
    .where('id', '=', id)
    .execute();
}
