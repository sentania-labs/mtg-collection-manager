import type { LegalityStatus, UserRole } from '@arcana/domain';
import type { ColumnType, Generated } from 'kysely';

type Timestamp = ColumnType<Date, Date | undefined, Date>;
type NullableTimestamp = ColumnType<Date | null, Date | null | undefined, Date | null>;

export interface AppUserTable {
  id: Generated<string>;
  username: string;
  role: UserRole;
  password_hash: string;
  disabled_at: NullableTimestamp;
  sessions_valid_after: Timestamp;
  created_at: Timestamp;
  updated_at: Timestamp;
}

export interface SessionTable {
  id: Generated<string>;
  owner_id: string;
  token_hash: Buffer;
  created_at: Timestamp;
  expires_at: Date;
}

export interface AppSettingTable {
  key: string;
  /** jsonb. Written as a JSON string, read back as the parsed value. */
  value: ColumnType<unknown, string, string>;
  updated_at: Timestamp;
  updated_by: string;
}

export interface AuditEventTable {
  id: Generated<string>;
  occurred_at: Timestamp;
  actor_id: string;
  action: string;
  target_type: string | null;
  target_id: string | null;
  detail: ColumnType<unknown, string | undefined, never>;
}

export interface SchemaMigrationTable {
  version: number;
  name: string;
  checksum: string;
  applied_at: Timestamp;
}

// ---------------------------------------------------------------------------
// Card catalog. Global, and read-only to the application role: the sync
// writes these tables as the owning role, with its own SQL.
// ---------------------------------------------------------------------------

/** jsonb the application only ever reads. */
type ReadOnlyJson<T> = ColumnType<T, never, never>;

/** One face of a card as the rules describe it. */
export interface OracleFace {
  name: string;
  manaCost: string | null;
  typeLine: string | null;
  oracleText: string | null;
  power: string | null;
  toughness: string | null;
  loyalty: string | null;
  defense: string | null;
}

/** Where Scryfall keeps each size of one side's picture. Never sent to a client. */
export interface FaceImages {
  small: string;
  normal: string;
  large: string;
}

/** One side of a printed card that has its own picture. */
export interface PrintingFace {
  name: string;
  artist: string | null;
  images: FaceImages | null;
}

export interface CardSetTable {
  set_code: string;
  name: string;
  set_type: string;
  released_at: ColumnType<Date | null, never, never>;
  updated_at: Timestamp;
}

export interface OracleCardTable {
  oracle_id: string;
  name: string;
  name_search: string;
  type_line: string;
  mana_cost: string | null;
  cmc: number;
  colors: string[];
  color_identity: string[];
  oracle_text: string | null;
  layout: string;
  legalities: ReadOnlyJson<Record<string, LegalityStatus>>;
  faces: ReadOnlyJson<OracleFace[]>;
  extra: ColumnType<boolean, never, never>;
  text_search: ColumnType<string, never, never>;
  withdrawn_at: NullableTimestamp;
  updated_at: Timestamp;
}

export interface PrintingTable {
  printing_id: string;
  oracle_id: string;
  set_code: string;
  collector_number: string;
  lang: string;
  released_at: ColumnType<Date, never, never>;
  rarity: string;
  finishes: string[];
  games: string[];
  border: string;
  frame: string;
  frame_effects: string[];
  promo: boolean;
  promo_types: string[];
  digital: boolean;
  full_art: boolean;
  image_status: string;
  faces: ReadOnlyJson<PrintingFace[]>;
  /** numeric(10,2): PostgreSQL returns it as text, which is how it is passed on. */
  price_usd: string | null;
  price_usd_foil: string | null;
  price_usd_etched: string | null;
  withdrawn_at: NullableTimestamp;
  updated_at: Timestamp;
}

export interface PrintingMigrationTable {
  migration_id: string;
  old_printing_id: string;
  new_printing_id: string | null;
  strategy: 'merge' | 'delete';
  performed_at: ColumnType<Date, never, never>;
  note: string | null;
  recorded_at: Timestamp;
  applied_at: NullableTimestamp;
}

export type CatalogSyncTrigger = 'manual' | 'schedule' | 'retry' | 'cli';
export type CatalogSyncStatus = 'queued' | 'running' | 'succeeded' | 'unchanged' | 'failed';

export interface CatalogSyncTable {
  id: Generated<string>;
  trigger: CatalogSyncTrigger;
  status: CatalogSyncStatus;
  requested_by: string | null;
  force: ColumnType<boolean, boolean | undefined, never>;
  bulk_type: ColumnType<string, never, never>;
  bulk_updated_at: ColumnType<Date | null, never, never>;
  source: ColumnType<string | null, never, never>;
  requested_at: ColumnType<Date, never, never>;
  started_at: ColumnType<Date | null, never, never>;
  finished_at: ColumnType<Date | null, never, never>;
  counts: ReadOnlyJson<Record<string, number>>;
  error: ColumnType<string | null, never, never>;
}

export interface Database {
  app_user: AppUserTable;
  session: SessionTable;
  app_setting: AppSettingTable;
  audit_event: AuditEventTable;
  schema_migration: SchemaMigrationTable;
  card_set: CardSetTable;
  oracle_card: OracleCardTable;
  printing: PrintingTable;
  printing_migration: PrintingMigrationTable;
  catalog_sync: CatalogSyncTable;
}

/** Tables that hold no account's data and may be read without an actor. */
export type GlobalTables = Pick<
  Database,
  | 'app_setting'
  | 'schema_migration'
  | 'card_set'
  | 'oracle_card'
  | 'printing'
  | 'printing_migration'
  | 'catalog_sync'
>;

/** The role every request runs as. Created by migration 0001. */
export const APP_ROLE = 'arcana_app';
