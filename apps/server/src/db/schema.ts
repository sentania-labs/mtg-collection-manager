import type {
  Condition,
  DeckZone,
  Finish,
  ImportFormat,
  ImportIssue,
  ImportMode,
  ImportRowStatus,
  ImportSuggestion,
  ImportSummary,
  LedgerReason,
  LegalityStatus,
  LineFix,
  LocationKind,
  ParsedLine,
  RevisionKind,
  UserRole,
} from '@arcana/domain';
import type { ColumnType, Generated } from 'kysely';

type Timestamp = ColumnType<Date, Date | undefined, Date>;
type NullableTimestamp = ColumnType<Date | null, Date | null | undefined, Date | null>;

export interface AppUserTable {
  id: Generated<string>;
  username: string;
  role: UserRole;
  password_hash: string;
  disabled_at: NullableTimestamp;
  email_verified_at: NullableTimestamp;
  email_verification_pending: ColumnType<boolean, boolean | undefined, boolean>;
  owned_data_count: ColumnType<string, never, never>;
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

// ---------------------------------------------------------------------------
// Inventory. Owner-scoped: every table has owner_id and is only ever reached
// through an ActorScope.
// ---------------------------------------------------------------------------

export interface LocationTable {
  id: Generated<string>;
  owner_id: string;
  name: string;
  kind: ColumnType<LocationKind, LocationKind | undefined, LocationKind>;
  parent_id: string | null;
  created_at: Timestamp;
  updated_at: Timestamp;
}

export interface InventoryLotTable {
  id: Generated<string>;
  owner_id: string;
  printing_id: string;
  finish: Finish;
  condition: Condition;
  language: string;
  location_id: string | null;
  quantity: number;
  created_at: Timestamp;
  updated_at: Timestamp;
}

export interface PhysicalCopyTable {
  id: Generated<string>;
  owner_id: string;
  lot_id: string;
  label: string;
  note: string | null;
  created_at: Timestamp;
  updated_at: Timestamp;
}

export interface InventoryLedgerTable {
  id: Generated<string>;
  owner_id: string;
  lot_id: string;
  delta: number;
  reason: LedgerReason;
  import_batch_id: string | null;
  created_at: Timestamp;
}

export type ImportBatchStatus = 'preview' | 'committed' | 'undone';

/** What a committed import did, kept with the counts of its last preview. */
export interface ImportBatchSummary extends ImportSummary {
  /** Cards in the collection before and after, as the preview showed them. */
  collectionBefore: number;
  collectionAfter: number;
  /** Lines left out when the batch was committed. Absent on a preview. */
  skipped?: number;
  /** Distinct printings the commit touched. Absent on a preview. */
  printings?: number;
  /**
   * Where the cards were going when this was worked out. Kept to notice, at
   * commit, a location removed since. Not part of what the API returns.
   */
  locationId?: string | null;
  /**
   * Names of the locations a preview would make, because the file names them
   * and the account has none of that name. Absent on imports from before
   * files could name a location.
   */
  locationsToCreate?: string[];
  /** The locations a committed import made. */
  createdLocations?: { id: string; name: string }[];
}

export interface ImportBatchTable {
  id: Generated<string>;
  owner_id: string;
  number: number | null;
  source_format: ImportFormat;
  filename: string | null;
  file_sha256: string;
  mode: ImportMode;
  location_id: string | null;
  status: ColumnType<ImportBatchStatus, ImportBatchStatus | undefined, ImportBatchStatus>;
  /** jsonb. Written as a JSON string, read back as the parsed value. */
  summary: ColumnType<ImportBatchSummary, string | undefined, string>;
  created_at: Timestamp;
  committed_at: NullableTimestamp;
  undone_at: NullableTimestamp;
}

export interface ImportRowTable {
  id: Generated<string>;
  owner_id: string;
  batch_id: string;
  line_no: number;
  raw: ColumnType<ParsedLine, string, never>;
  fix: ColumnType<LineFix, string | undefined, string>;
  oracle_id: string | null;
  candidates: ColumnType<string[], string[] | undefined, string[]>;
  printing_id: string | null;
  finish: Finish | null;
  condition: Condition | null;
  language: string | null;
  quantity: number | null;
  issue: ImportIssue | null;
  message: string | null;
  suggestion: ColumnType<ImportSuggestion | null, string | null, string | null>;
  status: ImportRowStatus;
  combined_into: number | null;
  lot_id: string | null;
  lot_quantity_before: number | null;
  effective_quantity: number | null;
  delta: ColumnType<number, number | undefined, number>;
  /** The location name the file gave this line, as it will be shown. Null: the file gave none. */
  place_name: string | null;
  /** The account's location of that name. Null while it is yet to be made. */
  place_id: string | null;
  /** The location of that name does not exist yet; committing makes it. */
  place_new: ColumnType<boolean, boolean | undefined, boolean>;
}

// ---------------------------------------------------------------------------
// Decks and their history. Owner-scoped, like inventory.
// ---------------------------------------------------------------------------

export interface DeckTable {
  id: Generated<string>;
  owner_id: string;
  name: string;
  /** Scryfall's key for the format: legacy, modern, commander. */
  format: string;
  head_revision_id: string | null;
  revision_count: ColumnType<number, number | undefined, number>;
  list_changed_at: Timestamp;
  created_at: Timestamp;
  updated_at: Timestamp;
  deleted_at: NullableTimestamp;
}

export interface DeckEntryTable {
  id: Generated<string>;
  owner_id: string;
  deck_id: string;
  zone: DeckZone;
  oracle_id: string;
  printing_id: string | null;
  quantity: number;
}

/** Written once. Only `name` and `note` can change afterwards. */
export interface DeckRevisionTable {
  id: Generated<string>;
  owner_id: ColumnType<string, string, never>;
  deck_id: ColumnType<string, string, never>;
  number: ColumnType<number, number, never>;
  parent_id: ColumnType<string | null, string | null, never>;
  kind: ColumnType<RevisionKind, RevisionKind, never>;
  name: string | null;
  note: string | null;
  restored_from_id: ColumnType<string | null, string | null | undefined, never>;
  content_hash: ColumnType<string, string, never>;
  main_count: ColumnType<number, number, never>;
  side_count: ColumnType<number, number, never>;
  created_at: ColumnType<Date, never, never>;
}

/** Written once, with its revision, and never changed. */
export interface DeckRevisionEntryTable {
  id: Generated<string>;
  owner_id: ColumnType<string, string, never>;
  revision_id: ColumnType<string, string, never>;
  zone: ColumnType<DeckZone, DeckZone, never>;
  oracle_id: ColumnType<string, string, never>;
  printing_id: ColumnType<string | null, string | null, never>;
  quantity: ColumnType<number, number, never>;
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
  location: LocationTable;
  inventory_lot: InventoryLotTable;
  physical_copy: PhysicalCopyTable;
  inventory_ledger: InventoryLedgerTable;
  import_batch: ImportBatchTable;
  import_row: ImportRowTable;
  deck: DeckTable;
  deck_entry: DeckEntryTable;
  deck_revision: DeckRevisionTable;
  deck_revision_entry: DeckRevisionEntryTable;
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
