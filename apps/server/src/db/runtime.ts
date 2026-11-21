import { CompiledQuery, Kysely, PostgresDialect, sql, type Transaction } from 'kysely';
import pg from 'pg';
import { APP_ROLE, type Database, type GlobalTables } from './schema.js';

/** The account a piece of work is being done for. */
export interface Actor {
  readonly userId: string;
}

const createScope = Symbol('createScope');

/**
 * A transaction that is bound to one actor. Repository functions take an
 * `ActorScope`, and the only way to get one is `RuntimeDb.withActor`, so there
 * is no way to run a repository query without saying whose data it is.
 */
export class ActorScope {
  private constructor(
    readonly actor: Actor,
    readonly trx: Transaction<Database>,
  ) {}

  static [createScope](actor: Actor, trx: Transaction<Database>): ActorScope {
    return new ActorScope(actor, trx);
  }
}

export interface LoginCandidate {
  readonly id: string;
  readonly password_hash: string;
}

/**
 * The database handle the running server uses.
 *
 * Every connection in its pool switches to the `arcana_app` role as soon as it
 * is opened. That role owns no tables and is subject to row-level security, so
 * a query that forgets to filter by owner returns nothing rather than someone
 * else's rows. The raw query builder is private to this class: callers get
 * `withActor` for account data, and a handful of narrow methods for the few
 * things that happen without an actor.
 */
export class RuntimeDb {
  readonly #pool: pg.Pool;
  readonly #kysely: Kysely<Database>;

  constructor(databaseUrl: string, options: { onPoolError?: (error: Error) => void } = {}) {
    this.#pool = new pg.Pool({
      connectionString: databaseUrl,
      max: 10,
      // Bounded, so readiness answers promptly when the database is unreachable.
      connectionTimeoutMillis: 5_000,
    });
    // An idle connection dropped by the server must not crash the process.
    this.#pool.on('error', (error) => options.onPoolError?.(error));
    this.#kysely = new Kysely<Database>({
      dialect: new PostgresDialect({
        pool: this.#pool,
        onCreateConnection: async (connection) => {
          await connection.executeQuery(CompiledQuery.raw(`SET ROLE ${APP_ROLE}`));
        },
      }),
    });
  }

  /**
   * Runs `fn` in one transaction as `actor`. `app.user_id` is set for the
   * transaction only, so it cannot leak to the next user of the connection.
   */
  async withActor<T>(actor: Actor, fn: (scope: ActorScope) => Promise<T>): Promise<T> {
    return this.#kysely.transaction().execute(async (trx) => {
      await sql`SELECT set_config('app.user_id', ${actor.userId}, true)`.execute(trx);
      return fn(ActorScope[createScope](actor, trx));
    });
  }

  /** Sign-in is the one account lookup that happens before there is an actor. */
  async loginLookup(username: string): Promise<LoginCandidate | undefined> {
    const result = await sql<LoginCandidate>`
      SELECT id, password_hash FROM auth_login_lookup(${username})
    `.execute(this.#kysely);
    return result.rows[0];
  }

  async register(
    username: string,
    hash: string,
    tokenHash: Buffer,
    verify: boolean,
  ): Promise<string | null> {
    const result = await sql<{
      id: string | null;
    }>`SELECT auth_register(${username}, ${hash}, ${tokenHash}, ${verify}) AS id`.execute(
      this.#kysely,
    );
    return result.rows[0]?.id ?? null;
  }

  async issueToken(
    username: string,
    purpose: 'verify' | 'reset',
    tokenHash: Buffer,
  ): Promise<boolean> {
    const result = await sql<{
      issued: boolean;
    }>`SELECT auth_issue_token(${username}, ${purpose}, ${tokenHash}) AS issued`.execute(
      this.#kysely,
    );
    return result.rows[0]?.issued ?? false;
  }

  async consumeToken(
    tokenHash: Buffer,
    purpose: 'verify' | 'reset',
    passwordHash: string | null,
  ): Promise<string | null> {
    const result = await sql<{
      consumed: string | null;
    }>`SELECT auth_consume_token(${tokenHash}, ${purpose}, ${passwordHash}) AS consumed`.execute(
      this.#kysely,
    );
    return result.rows[0]?.consumed ?? null;
  }

  /** Read access to the tables that hold no account's data. */
  get global(): Kysely<GlobalTables> {
    return this.#kysely;
  }

  /** The role queries run as. Exposed so tests and readiness can verify it. */
  async currentRole(): Promise<string> {
    const result = await sql<{ role: string }>`SELECT current_user AS role`.execute(this.#kysely);
    return result.rows[0]?.role ?? '';
  }

  async appliedMigrationVersion(): Promise<number> {
    const row = await this.global
      .selectFrom('schema_migration')
      .select((eb) => eb.fn.max('version').as('version'))
      .executeTakeFirst();
    return row?.version ?? 0;
  }

  async destroy(): Promise<void> {
    await this.#kysely.destroy();
  }
}
