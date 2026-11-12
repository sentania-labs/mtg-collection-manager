import { z } from 'zod';

/**
 * The only code that talks to Scryfall's API.
 *
 * What Scryfall asks of an application (https://scryfall.com/docs/api, read
 * 2026-11-11), and how it is met here:
 *
 * - Every request names the application in User-Agent and sends Accept.
 * - "If you need to rapidly look up card names, prices, or resolve a large
 *   number of card images, you must use the bulk data files." Card data comes
 *   only from the daily bulk file. Nothing here searches or looks up a card.
 * - The API allows ten requests a second on the methods used here. Calls are
 *   spaced well under that, and there are only a handful per sync: the bulk
 *   data listing and one or more pages of migrations.
 * - "It is not acceptable to ignore HTTP 429 responses." A 429 ends the sync;
 *   the worker tries again minutes later, not seconds.
 * - The file hosts at *.scryfall.io have no rate limit. The bulk file is
 *   fetched from there once per sync, and only when it has changed.
 */

export const SCRYFALL_API = 'https://api.scryfall.com';

export class ScryfallError extends Error {
  override readonly name = 'ScryfallError';

  constructor(
    message: string,
    readonly rateLimited = false,
  ) {
    super(message);
  }
}

export interface BulkItem {
  readonly type: string;
  /** When Scryfall last rebuilt the file. */
  readonly updatedAt: Date;
  readonly downloadUri: string;
}

export interface ScryfallMigration {
  readonly id: string;
  readonly strategy: 'merge' | 'delete';
  readonly oldPrintingId: string;
  readonly newPrintingId: string | null;
  /** YYYY-MM-DD. */
  readonly performedAt: string;
  readonly note: string | null;
}

export type FetchLike = (url: string, init?: RequestInit) => Promise<Response>;

export interface ScryfallClientOptions {
  /** The application's name and version, for example `Arcana/0.1.0`. */
  readonly userAgent: string;
  readonly fetch?: FetchLike;
  /** Least time between two API calls. */
  readonly minIntervalMs?: number;
  /** How long a download may go without delivering any bytes. */
  readonly downloadIdleMs?: number;
}

const bulkListSchema = z.object({
  data: z.array(
    z.object({
      type: z.string(),
      updated_at: z.iso.datetime({ offset: true }),
      jsonl_download_uri: z.string().optional(),
    }),
  ),
});

const migrationSchema = z.object({
  id: z.guid(),
  migration_strategy: z.enum(['merge', 'delete']),
  old_scryfall_id: z.guid(),
  new_scryfall_id: z.guid().nullish(),
  performed_at: z.string().regex(/^\d{4}-\d{2}-\d{2}$/),
  note: z.string().nullish(),
});

const migrationListSchema = z.object({
  has_more: z.boolean().optional(),
  data: z.array(z.unknown()),
});

/** Bulk files are only ever fetched from Scryfall's own file hosts. */
function isScryfallFileUrl(value: string): boolean {
  try {
    const url = new URL(value);
    return url.protocol === 'https:' && url.hostname.endsWith('.scryfall.io');
  } catch {
    return false;
  }
}

export class ScryfallClient {
  readonly #userAgent: string;
  readonly #fetch: FetchLike;
  readonly #minIntervalMs: number;
  readonly #downloadIdleMs: number;
  #nextCallAt = 0;

  constructor(options: ScryfallClientOptions) {
    this.#userAgent = options.userAgent;
    this.#fetch = options.fetch ?? ((url, init) => fetch(url, init));
    this.#minIntervalMs = options.minIntervalMs ?? 250;
    this.#downloadIdleMs = options.downloadIdleMs ?? 60_000;
  }

  /** The current file of one bulk data type, such as `default_cards`. */
  async bulkItem(type: string): Promise<BulkItem> {
    const list = bulkListSchema.safeParse(await this.#api('/bulk-data'));
    if (!list.success) throw new ScryfallError('Scryfall’s bulk data listing was not understood.');
    const item = list.data.data.find((entry) => entry.type === type);
    if (!item) throw new ScryfallError(`Scryfall’s bulk data listing has no ${type} file.`);
    if (item.jsonl_download_uri === undefined || !isScryfallFileUrl(item.jsonl_download_uri)) {
      throw new ScryfallError(`Scryfall’s bulk data listing gave no usable download for ${type}.`);
    }
    return {
      type: item.type,
      updatedAt: new Date(item.updated_at),
      downloadUri: item.jsonl_download_uri,
    };
  }

  /** One page of card migrations, newest first. Pages are numbered from 1. */
  async migrationsPage(
    page: number,
  ): Promise<{ migrations: ScryfallMigration[]; hasMore: boolean }> {
    const list = migrationListSchema.safeParse(await this.#api(`/migrations?page=${page}`));
    if (!list.success) throw new ScryfallError('Scryfall’s migrations list was not understood.');
    const migrations: ScryfallMigration[] = [];
    for (const entry of list.data.data) {
      const parsed = migrationSchema.safeParse(entry);
      if (!parsed.success) continue;
      const newPrintingId = parsed.data.new_scryfall_id ?? null;
      // A merge names its replacement and a delete has none. Anything else is
      // not a migration this catalog can act on.
      if ((parsed.data.migration_strategy === 'merge') !== (newPrintingId !== null)) continue;
      migrations.push({
        id: parsed.data.id,
        strategy: parsed.data.migration_strategy,
        oldPrintingId: parsed.data.old_scryfall_id,
        newPrintingId,
        performedAt: parsed.data.performed_at,
        note: parsed.data.note ?? null,
      });
    }
    return { migrations, hasMore: list.data.has_more === true };
  }

  /** The bytes of a bulk file, as they arrive. */
  async *download(uri: string): AsyncGenerator<Uint8Array> {
    if (!isScryfallFileUrl(uri)) {
      throw new ScryfallError('Refusing to download a bulk file from outside scryfall.io.');
    }
    const abort = new AbortController();
    let idle: NodeJS.Timeout | undefined;
    const arm = () => {
      clearTimeout(idle);
      idle = setTimeout(() => {
        abort.abort(new ScryfallError('The bulk file download stalled.'));
      }, this.#downloadIdleMs);
    };
    arm();
    try {
      const response = await this.#fetch(uri, {
        headers: { 'user-agent': this.#userAgent, accept: '*/*' },
        signal: abort.signal,
      });
      if (!response.ok || !response.body) {
        throw new ScryfallError(
          `Downloading the bulk file failed with HTTP ${response.status}.`,
          response.status === 429,
        );
      }
      for await (const chunk of response.body as unknown as AsyncIterable<Uint8Array>) {
        arm();
        yield chunk;
      }
    } catch (error) {
      if (abort.signal.aborted) throw abort.signal.reason;
      throw error;
    } finally {
      clearTimeout(idle);
      abort.abort();
    }
  }

  async #api(path: string): Promise<unknown> {
    const wait = this.#nextCallAt - Date.now();
    if (wait > 0) await new Promise((resolve) => setTimeout(resolve, wait));
    this.#nextCallAt = Date.now() + this.#minIntervalMs;

    let response: Response;
    try {
      response = await this.#fetch(`${SCRYFALL_API}${path}`, {
        headers: { 'user-agent': this.#userAgent, accept: 'application/json' },
        signal: AbortSignal.timeout(30_000),
      });
    } catch (error) {
      throw new ScryfallError(`Scryfall could not be reached: ${(error as Error).message}`);
    }
    if (response.status === 429) {
      throw new ScryfallError('Scryfall asked this application to slow down (HTTP 429).', true);
    }
    if (!response.ok) {
      throw new ScryfallError(`Scryfall answered ${path} with HTTP ${response.status}.`);
    }
    try {
      return await response.json();
    } catch {
      throw new ScryfallError(`Scryfall’s answer to ${path} was not JSON.`);
    }
  }
}
