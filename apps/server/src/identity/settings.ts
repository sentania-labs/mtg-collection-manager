import { sql, type Kysely, type Transaction } from 'kysely';
import { z } from 'zod';
import type { ActorScope } from '../db/runtime.js';
import type { Database, GlobalTables } from '../db/schema.js';
import { invalid, notFound } from '../platform/errors.js';

/**
 * Installation-wide settings an administrator can change at runtime. This
 * registry is the complete list: each has a type, a default, and a
 * description. Only values that differ from the default are stored.
 *
 * A setting belongs here, not in an environment variable, unless the server
 * cannot start without it.
 */
export const SETTINGS = {
  'registration.enabled': {
    description: 'Allow new accounts to register.',
    schema: z.boolean(),
    default: true,
  },
  'registration.require_verification': {
    description: 'Require email verification for newly registered accounts.',
    schema: z.boolean(),
    default: false,
  },
  'session.lifetime_hours': {
    description: 'How long a sign-in lasts before the user has to sign in again.',
    schema: z.number().int().min(1).max(8760),
    default: 720,
  },
  'log.level': {
    description: 'How much the server logs. Applies immediately on this server process.',
    schema: z.enum(['debug', 'info', 'warn', 'error']),
    default: 'info',
  },
  'network.trusted_proxy_hops': {
    description:
      'How many reverse proxies sit in front of Arcana and append to X-Forwarded-For, counting from the one nearest the server. 0 when clients reach the server directly: they could forge those headers. The client address is the entry the outermost trusted proxy appended, never one the client wrote. Starts from the TRUSTED_PROXY_HOPS environment variable; a value saved here wins. Applies immediately on this server process.',
    schema: z.number().int().min(0).max(10),
    default: 0,
  },
  'catalog.sync_schedule': {
    description:
      'How often card data is refreshed from Scryfall: daily, weekly (on Sundays), or off. Scryfall rebuilds its data once or twice a day, and prices are a day old at best, so daily is as fresh as it gets. Off leaves refreshing to "sync now". The worker picks a change up within a minute.',
    schema: z.enum(['off', 'daily', 'weekly']),
    default: 'daily',
  },
  'catalog.sync_hour_utc': {
    description:
      'The hour of the day, in UTC, at which the scheduled card data refresh runs. Scryfall publishes new data around 10:00 and 22:00 UTC.',
    schema: z.number().int().min(0).max(23),
    default: 11,
  },
  'catalog.image_cache_max_mb': {
    description:
      'How much disk the card image cache may use, in megabytes. Images are fetched from Scryfall the first time they are viewed and kept; past this limit the ones viewed longest ago are removed. Applies immediately on this server process.',
    schema: z.number().int().min(50).max(1_000_000),
    default: 2048,
  },
  'decks.auto_revision_idle_minutes': {
    description:
      'How long a deck is left alone, with changes that are not in a revision yet, before a revision is saved for it automatically. Edits are always kept; this only decides when they become a point in the deck’s history. The worker picks a change up within a minute.',
    schema: z.number().int().min(1).max(1440),
    default: 30,
  },
} as const;

export type SettingKey = keyof typeof SETTINGS;
export type SettingValues = { [K in SettingKey]: z.infer<(typeof SETTINGS)[K]['schema']> };

export function isSettingKey(key: string): key is SettingKey {
  return Object.hasOwn(SETTINGS, key);
}

function defaults(): SettingValues {
  return Object.fromEntries(
    Object.entries(SETTINGS).map(([key, definition]) => [key, definition.default]),
  ) as SettingValues;
}

/**
 * Reads every setting. One that is unset, or whose stored value no longer
 * passes validation, takes its startup value if the server was started with
 * one, and otherwise its default. A stored value always wins.
 */
export async function readSettings(
  db: Kysely<GlobalTables> | Transaction<Database>,
  startup: Partial<SettingValues> = {},
): Promise<SettingValues> {
  const rows = await (db as Kysely<GlobalTables>)
    .selectFrom('app_setting')
    .select(['key', 'value'])
    .execute();
  const values: Record<string, unknown> = { ...defaults(), ...startup };
  for (const row of rows) {
    if (!isSettingKey(row.key)) continue;
    const parsed = SETTINGS[row.key].schema.safeParse(row.value);
    if (parsed.success) values[row.key] = parsed.data;
  }
  return values as SettingValues;
}

/** Validates and stores one setting. The database lets only administrators write. */
export async function writeSetting(scope: ActorScope, key: string, value: unknown): Promise<void> {
  if (!isSettingKey(key)) throw notFound('Setting');
  const parsed = SETTINGS[key].schema.safeParse(value);
  if (!parsed.success) {
    throw invalid(`Invalid value for ${key}: ${z.prettifyError(parsed.error)}`);
  }
  const json = JSON.stringify(parsed.data);
  await scope.trx
    .insertInto('app_setting')
    .values({ key, value: json, updated_by: scope.actor.userId })
    .onConflict((oc) =>
      oc.column('key').doUpdateSet({
        value: json,
        updated_by: scope.actor.userId,
        updated_at: sql<Date>`now()`,
      }),
    )
    .execute();
}
