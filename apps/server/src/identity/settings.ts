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
  'network.trust_proxy': {
    description:
      'Whether a reverse proxy sits in front of Arcana and sets X-Forwarded-For, X-Forwarded-Proto and X-Forwarded-Host. Starts from the TRUST_PROXY environment variable; a value saved here wins. Leave off when clients reach the server directly: they could forge those headers. Applies immediately on this server process.',
    schema: z.boolean(),
    default: false,
  },
} as const;

export type SettingKey = keyof typeof SETTINGS;
export type SettingValues = { [K in SettingKey]: z.infer<(typeof SETTINGS)[K]['schema']> };

export function isSettingKey(key: string): key is SettingKey {
  return Object.hasOwn(SETTINGS, key);
}

function defaults(): SettingValues {
  return {
    'session.lifetime_hours': SETTINGS['session.lifetime_hours'].default,
    'log.level': SETTINGS['log.level'].default,
    'network.trust_proxy': SETTINGS['network.trust_proxy'].default,
  };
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
