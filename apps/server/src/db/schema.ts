import type { UserRole } from '@arcana/domain';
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
  user_agent: string | null;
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

export interface Database {
  app_user: AppUserTable;
  session: SessionTable;
  app_setting: AppSettingTable;
  audit_event: AuditEventTable;
  schema_migration: SchemaMigrationTable;
}

/** Tables that hold no account's data and may be read without an actor. */
export type GlobalTables = Pick<Database, 'app_setting' | 'schema_migration'>;

/** The role every request runs as. Created by migration 0001. */
export const APP_ROLE = 'arcana_app';
