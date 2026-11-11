import { checkPassword, normalizeUsername } from '@arcana/domain';
import type pg from 'pg';
import { APP_ROLE } from '../db/schema.js';
import { hashPassword } from './passwords.js';

export class BootstrapError extends Error {
  override readonly name = 'BootstrapError';
}

export type BootstrapResult =
  | { readonly outcome: 'created'; readonly userId: string; readonly username: string }
  | { readonly outcome: 'exists'; readonly credentialsIgnored: boolean };

/**
 * First-start provisioning. There is no self sign-up, so an installation with
 * no administrator is unusable: when none exists, one is created from
 * ADMIN_USERNAME and ADMIN_PASSWORD. Once any administrator exists those
 * variables are never read again and can be removed.
 *
 * Runs on the owning role's connection, under the migration lock, before the
 * server accepts requests.
 */
export async function ensureAdministrator(
  client: pg.Client,
  credentials: { username: string | undefined; password: string | undefined },
): Promise<BootstrapResult> {
  const existing = await client.query<{ count: string }>(
    "SELECT count(*) AS count FROM app_user WHERE role = 'admin'",
  );
  const supplied = credentials.username !== undefined || credentials.password !== undefined;
  if (Number(existing.rows[0]?.count ?? 0) > 0) {
    return { outcome: 'exists', credentialsIgnored: supplied };
  }

  if (credentials.username === undefined || credentials.password === undefined) {
    throw new BootstrapError(
      'No administrator account exists yet. Set ADMIN_USERNAME and ADMIN_PASSWORD for the first start.',
    );
  }
  const username = normalizeUsername(credentials.username);
  if (!username.ok) throw new BootstrapError(`ADMIN_USERNAME is not usable. ${username.reason}`);
  const password = checkPassword(credentials.password);
  if (!password.ok) throw new BootstrapError(`ADMIN_PASSWORD is not usable. ${password.reason}`);

  const passwordHash = await hashPassword(password.value);
  await client.query('BEGIN');
  try {
    const created = await client.query<{ id: string }>(
      "INSERT INTO app_user (username, role, password_hash) VALUES ($1, 'admin', $2) RETURNING id",
      [username.value, passwordHash],
    );
    const userId = created.rows[0]?.id;
    if (userId === undefined)
      throw new BootstrapError('Creating the administrator returned no row.');

    // The audit table accepts events only from the application role acting as
    // the account in question, so record this one as the new administrator.
    await client.query(`SET LOCAL ROLE ${APP_ROLE}`);
    await client.query("SELECT set_config('app.user_id', $1, true)", [userId]);
    await client.query(
      "INSERT INTO audit_event (actor_id, action, target_type, target_id) VALUES ($1, 'admin.bootstrap', 'user', $2)",
      [userId, userId],
    );
    await client.query('COMMIT');
    return { outcome: 'created', userId, username: username.value };
  } catch (error) {
    await client.query('ROLLBACK');
    throw error;
  }
}
