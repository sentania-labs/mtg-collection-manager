import { readFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import { gunzipSync, gzipSync } from 'node:zlib';
import pg from 'pg';
import { ScryfallClient, SCRYFALL_API, type FetchLike } from '../../src/catalog/scryfall-client.js';
import { runCatalogSync, type SyncOutcome, type SyncRequest } from '../../src/catalog/sync.js';
import { discardLogger } from './app.js';
import type { TestDatabase } from './database.js';

/**
 * Real card data for the catalog tests: 188 printings copied unedited from a
 * Scryfall Default Cards file, chosen by fixtures/make-sample.ts. Force of
 * Will is there in all 20 of its printings.
 */
export const SAMPLE_FILE = fileURLToPath(
  new URL('../fixtures/default-cards-sample.jsonl.gz', import.meta.url),
);

/** Scryfall card objects are only inspected by the few fields a test needs. */
export interface SampleCard {
  id: string;
  oracle_id?: string;
  name: string;
  set: string;
  collector_number: string;
  lang: string;
  layout: string;
  [field: string]: unknown;
}

let sample: Promise<SampleCard[]> | undefined;

/** The sample, parsed. */
export function sampleCards(): Promise<SampleCard[]> {
  sample ??= readFile(SAMPLE_FILE).then((bytes) =>
    gunzipSync(bytes)
      .toString('utf8')
      .split('\n')
      .filter((line) => line !== '')
      .map((line) => JSON.parse(line) as SampleCard),
  );
  return sample;
}

/** Card objects as the bytes of a bulk file: gzipped JSON Lines. */
export function asBulkFile(cards: readonly object[]): Buffer {
  return gzipSync(cards.map((card) => `${JSON.stringify(card)}\n`).join(''));
}

export interface FakeScryfallOptions {
  /** The bulk file's bytes. Called for each download, so a test can change it between syncs. */
  bulk: () => Buffer;
  /** Scryfall's timestamp on the bulk file. */
  updatedAt: () => string;
  /** Pages of migration objects, newest first. */
  migrationPages?: () => object[][];
  /** Status to answer API calls with instead of 200. */
  apiStatus?: () => number;
  /** A page of migrations to answer with HTTP 500, as a failure part way through the list. */
  failingMigrationPage?: () => number | undefined;
  downloadUri?: string;
}

export interface FakeScryfall {
  readonly client: ScryfallClient;
  /** Every request made, in order: "GET <url>". */
  readonly requests: string[];
  /** The headers of every request, in the same order. */
  readonly headers: Headers[];
  readonly downloads: () => number;
}

export const SAMPLE_DOWNLOAD_URI =
  'https://data.scryfall.io/default-cards/default-cards-20261111220738.jsonl.gz';

/**
 * Stands in for Scryfall. Nothing in the test suite touches the network: the
 * client is given a fetch that answers from memory, in the shapes Scryfall's
 * API returned on 2026-11-11.
 */
export function fakeScryfall(options: FakeScryfallOptions): FakeScryfall {
  const requests: string[] = [];
  const headers: Headers[] = [];
  const downloadUri = options.downloadUri ?? SAMPLE_DOWNLOAD_URI;
  const json = (body: unknown, status = 200) =>
    new Response(JSON.stringify(body), {
      status,
      headers: { 'content-type': 'application/json' },
    });

  const fetch: FetchLike = (url, init) => {
    requests.push(`GET ${url}`);
    headers.push(new Headers(init?.headers));
    const apiStatus = options.apiStatus?.() ?? 200;
    if (url.startsWith(SCRYFALL_API) && apiStatus !== 200) {
      return Promise.resolve(json({ object: 'error', status: apiStatus }, apiStatus));
    }
    if (url === `${SCRYFALL_API}/bulk-data`) {
      return Promise.resolve(
        json({
          object: 'list',
          has_more: false,
          data: [
            {
              object: 'bulk_data',
              type: 'oracle_cards',
              updated_at: options.updatedAt(),
              jsonl_download_uri: 'https://data.scryfall.io/oracle-cards/not-this-one.jsonl.gz',
              compressed_size: 1,
            },
            {
              object: 'bulk_data',
              type: 'default_cards',
              updated_at: options.updatedAt(),
              jsonl_download_uri: downloadUri,
              compressed_size: options.bulk().length,
            },
          ],
        }),
      );
    }
    const migrations = /\/migrations\?page=(\d+)$/.exec(url);
    if (migrations) {
      const pages = options.migrationPages?.() ?? [];
      const page = Number(migrations[1]);
      if (options.failingMigrationPage?.() === page) {
        return Promise.resolve(json({ object: 'error', status: 500 }, 500));
      }
      return Promise.resolve(
        json({ object: 'list', has_more: page < pages.length, data: pages[page - 1] ?? [] }),
      );
    }
    if (url === downloadUri) {
      return Promise.resolve(
        new Response(new Uint8Array(options.bulk()), {
          status: 200,
          headers: { 'content-type': 'application/gzip' },
        }),
      );
    }
    return Promise.resolve(new Response('not found', { status: 404 }));
  };

  return {
    client: new ScryfallClient({ userAgent: 'ArcanaTest/1.0', fetch, minIntervalMs: 0 }),
    requests,
    headers,
    downloads: () => requests.filter((request) => request === `GET ${downloadUri}`).length,
  };
}

/** A Scryfall stand-in that fails the test if anything asks it for anything. */
export function noScryfall(): ScryfallClient {
  return new ScryfallClient({
    userAgent: 'ArcanaTest/1.0',
    fetch: (url) => Promise.reject(new Error(`unexpected request to ${url}`)),
  });
}

/** Runs one sync as the owning role, the way the worker and the command line do. */
export async function runSync(
  database: TestDatabase,
  request: SyncRequest,
  scryfall: ScryfallClient = noScryfall(),
): Promise<SyncOutcome> {
  const pool = new pg.Pool({ connectionString: database.url, max: 1 });
  try {
    return await runCatalogSync({ pool, scryfall, log: discardLogger() }, request);
  } finally {
    await pool.end();
  }
}

/** Loads the sample from disk, as `arcana catalog load --file` does. */
export async function loadSample(database: TestDatabase): Promise<SyncOutcome> {
  const outcome = await runSync(database, { kind: 'cli', file: SAMPLE_FILE });
  if (outcome.outcome !== 'succeeded') {
    throw new Error(`loading the sample failed: ${JSON.stringify(outcome)}`);
  }
  return outcome;
}
