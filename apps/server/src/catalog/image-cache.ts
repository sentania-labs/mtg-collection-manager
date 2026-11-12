import { createHash, randomBytes } from 'node:crypto';
import { mkdir, readdir, readFile, rename, rm, stat, utimes, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import type { ImageSize } from '@arcana/domain';
import type { Logger } from '../platform/logger.js';
import { isScryfallImageUrl } from './scryfall-card.js';
import type { FetchLike } from './scryfall-client.js';

/**
 * Card images, kept on disk.
 *
 * Scryfall asks applications to cache what they download and not to lean on
 * it for every view. An image is fetched from Scryfall's image host the first
 * time someone looks at it, stored under IMAGE_CACHE_DIR, and served from
 * there afterwards. The bytes are passed through untouched: never resized,
 * cropped, recompressed or marked.
 *
 * The cache is bounded. When it grows past the limit an administrator set,
 * the images that have gone longest without being viewed are removed until it
 * is comfortably under again. Losing an image costs one more download later.
 */

export class ImageUnavailableError extends Error {
  override readonly name = 'ImageUnavailableError';
}

export interface CachedImage {
  readonly bytes: Buffer;
  readonly contentType: string;
  /** Changes whenever the picture does. */
  readonly etag: string;
}

export interface ImageCacheOptions {
  readonly dir: string;
  /** The size limit in bytes, read each time it is needed so a changed setting applies at once. */
  readonly maxBytes: () => number;
  readonly userAgent: string;
  readonly log: Logger;
  readonly fetch?: FetchLike;
}

export interface ImageKey {
  readonly printingId: string;
  readonly face: number;
  readonly size: ImageSize;
  /** Where Scryfall keeps the picture. Includes a version, so a new scan is a new address. */
  readonly url: string;
}

const CONTENT_TYPES: Record<string, string> = {
  webp: 'image/webp',
  jpg: 'image/jpeg',
  png: 'image/png',
};

/** No card image is anywhere near this size. A larger answer is not a card image. */
const MAX_IMAGE_BYTES = 8 * 1024 * 1024;
const FETCH_TIMEOUT_MS = 20_000;
/** How many images are fetched from Scryfall at once. */
const MAX_CONCURRENT_FETCHES = 4;
/** After a failed fetch, how long before the same image is tried again. */
const FAILURE_BACKOFF_MS = 60_000;
/** After Scryfall says to slow down, how long before any image is fetched. */
const RATE_LIMIT_BACKOFF_MS = 60_000;
/** A viewed image has its timestamp refreshed at most this often. */
const TOUCH_INTERVAL_MS = 24 * 60 * 60 * 1000;
/** The cache keeps images in directories named for the first two hex digits of the printing id. */
const SHARD_NAME = /^[0-9a-f]{2}$/;
/** Eviction stops once the cache is this far under its limit. */
const EVICT_TO_SHARE = 0.9;

export class ImageCache {
  readonly #options: ImageCacheOptions;
  readonly #fetch: FetchLike;
  readonly #inFlight = new Map<string, Promise<CachedImage>>();
  readonly #failedUntil = new Map<string, number>();
  readonly #waiting: (() => void)[] = [];
  #active = 0;
  #pausedUntil = 0;
  /** Bytes on disk, counted once and kept current after that. */
  #usage: Promise<{ files: number; bytes: number }> | undefined;
  #evicting = false;

  constructor(options: ImageCacheOptions) {
    this.#options = options;
    this.#fetch = options.fetch ?? ((url, init) => fetch(url, init));
  }

  /** The image, from disk if it is there and from Scryfall if it is not. */
  async get(requested: ImageKey): Promise<CachedImage> {
    // An id is the same printing however its letters are cased, and the
    // directories and file names this cache makes are always lower case.
    // Otherwise "AB..." would get a directory of its own that the size count,
    // eviction and clearing, which only know lower-case names, never see.
    const key = { ...requested, printingId: requested.printingId.toLowerCase() };
    const file = this.#fileFor(key);
    const cached = await this.#read(file);
    if (cached) return cached;

    // Several viewers asking for the same picture share one download.
    const running = this.#inFlight.get(file.name);
    if (running) return running;
    const download = this.#download(key, file).finally(() => this.#inFlight.delete(file.name));
    this.#inFlight.set(file.name, download);
    return download;
  }

  async stats(): Promise<{ files: number; bytes: number; maxBytes: number }> {
    return { ...(await this.#measure()), maxBytes: this.#options.maxBytes() };
  }

  /** Removes every cached image. Returns what was removed. */
  async clear(): Promise<{ files: number; bytes: number }> {
    const before = await this.#measure();
    // The directory itself stays: it is usually where a volume is mounted.
    for (const shard of await this.#shards()) {
      try {
        await rm(join(this.#options.dir, shard), { recursive: true, force: true });
      } catch (error) {
        this.#options.log.warn({ err: error, shard }, 'catalog: image cache directory not removed');
      }
    }
    this.#usage = undefined;
    return { ...before };
  }

  #fileFor(key: ImageKey): { name: string; dir: string; path: string; contentType: string } {
    // Checked here as well as when the catalog is loaded: this is the one
    // place the server fetches an address it read from a table.
    const extension = isScryfallImageUrl(key.url)
      ? (/\.([a-z0-9]+)$/.exec(new URL(key.url).pathname)?.[1] ?? '')
      : '';
    const contentType = CONTENT_TYPES[extension];
    if (contentType === undefined) {
      throw new ImageUnavailableError('This printing’s image address is not one Arcana fetches.');
    }
    const version = createHash('sha256').update(key.url).digest('hex').slice(0, 16);
    const name = `${key.printingId}-${key.face}-${key.size}-${version}.${extension}`;
    const dir = join(this.#options.dir, key.printingId.slice(0, 2));
    return { name, dir, path: join(dir, name), contentType };
  }

  async #read(file: { name: string; path: string; contentType: string }) {
    let bytes: Buffer;
    try {
      bytes = await readFile(file.path);
    } catch {
      return undefined;
    }
    // Recently viewed images are the ones worth keeping when space runs out.
    void stat(file.path)
      .then((info) => {
        if (Date.now() - info.mtimeMs > TOUCH_INTERVAL_MS) {
          const now = new Date();
          return utimes(file.path, now, now);
        }
        return undefined;
      })
      .catch(() => undefined);
    return { bytes, contentType: file.contentType, etag: `"${file.name}"` };
  }

  async #download(
    key: ImageKey,
    file: { name: string; dir: string; path: string; contentType: string },
  ): Promise<CachedImage> {
    const now = Date.now();
    if (now < this.#pausedUntil || now < (this.#failedUntil.get(file.name) ?? 0)) {
      throw new ImageUnavailableError(
        'The image could not be fetched a moment ago. Try again shortly.',
      );
    }

    await this.#acquire();
    let bytes: Buffer;
    try {
      bytes = await this.#fetchBytes(key.url);
    } catch (error) {
      this.#failedUntil.set(file.name, Date.now() + FAILURE_BACKOFF_MS);
      if (this.#failedUntil.size > 10_000) this.#failedUntil.clear();
      this.#options.log.warn(
        { printingId: key.printingId, err: error },
        'catalog: image fetch failed',
      );
      throw error instanceof ImageUnavailableError
        ? error
        : new ImageUnavailableError('The image could not be fetched from Scryfall.');
    } finally {
      this.#release();
    }
    this.#failedUntil.delete(file.name);

    try {
      await this.#store(key, file, bytes);
    } catch (error) {
      // A full or read-only volume must not stop the image being shown.
      this.#options.log.warn({ err: error }, 'catalog: image could not be cached');
    }
    return { bytes, contentType: file.contentType, etag: `"${file.name}"` };
  }

  async #fetchBytes(url: string): Promise<Buffer> {
    const response = await this.#fetch(url, {
      headers: { 'user-agent': this.#options.userAgent, accept: 'image/*' },
      signal: AbortSignal.timeout(FETCH_TIMEOUT_MS),
      redirect: 'error',
    });
    if (response.status === 429) {
      this.#pausedUntil = Date.now() + RATE_LIMIT_BACKOFF_MS;
      throw new ImageUnavailableError('Scryfall asked Arcana to slow down. Try again shortly.');
    }
    if (!response.ok) throw new Error(`HTTP ${response.status}`);
    const type = response.headers.get('content-type') ?? '';
    if (!type.startsWith('image/')) throw new Error(`unexpected content type ${type}`);
    if (Number(response.headers.get('content-length') ?? 0) > MAX_IMAGE_BYTES) {
      throw new Error('image too large');
    }
    const bytes = Buffer.from(await response.arrayBuffer());
    if (bytes.length === 0 || bytes.length > MAX_IMAGE_BYTES)
      throw new Error('image size not usable');
    return bytes;
  }

  async #store(
    key: ImageKey,
    file: { name: string; dir: string; path: string },
    bytes: Buffer,
  ): Promise<void> {
    // Counted before anything is written, so the first count does not already
    // include the file being stored.
    const usage = await this.#measure();
    await mkdir(file.dir, { recursive: true });
    // An older scan of the same side and size is replaced, not kept beside the new one.
    const prefix = `${key.printingId}-${key.face}-${key.size}-`;
    let freed = 0;
    let removed = 0;
    for (const name of await readdir(file.dir)) {
      if (!name.startsWith(prefix) || name === file.name) continue;
      const old = join(file.dir, name);
      const size = await stat(old).then(
        (info) => info.size,
        () => 0,
      );
      await rm(old, { force: true });
      freed += size;
      removed += 1;
    }

    // Written beside its final name and moved into place, so a reader never sees half a file.
    const temporary = join(file.dir, `.${randomBytes(6).toString('hex')}.tmp`);
    await writeFile(temporary, bytes);
    await rename(temporary, file.path);

    usage.files += 1 - removed;
    usage.bytes += bytes.length - freed;
    if (usage.bytes > this.#options.maxBytes()) void this.#evict();
  }

  /** The directories this cache made. Anything else in the directory is not the cache's. */
  async #shards(): Promise<string[]> {
    try {
      return (await readdir(this.#options.dir)).filter((name) => SHARD_NAME.test(name));
    } catch {
      return [];
    }
  }

  /** Counts what is on disk, once. */
  #measure(): Promise<{ files: number; bytes: number }> {
    this.#usage ??= this.#scan().then((files) => ({
      files: files.length,
      bytes: files.reduce((total, file) => total + file.size, 0),
    }));
    return this.#usage;
  }

  async #scan(): Promise<{ path: string; size: number; mtimeMs: number }[]> {
    const files: { path: string; size: number; mtimeMs: number }[] = [];
    for (const shard of await this.#shards()) {
      const dir = join(this.#options.dir, shard);
      let names: string[];
      try {
        names = await readdir(dir);
      } catch {
        continue;
      }
      for (const name of names) {
        if (name.startsWith('.')) continue;
        const path = join(dir, name);
        try {
          const info = await stat(path);
          if (info.isFile()) files.push({ path, size: info.size, mtimeMs: info.mtimeMs });
        } catch {
          // Removed while being counted.
        }
      }
    }
    return files;
  }

  /** Removes the images viewed longest ago until the cache is under its limit again. */
  async #evict(): Promise<void> {
    if (this.#evicting) return;
    this.#evicting = true;
    try {
      const target = this.#options.maxBytes() * EVICT_TO_SHARE;
      // The running count is adjusted for each file removed, never replaced
      // by a total taken from the scan: an image stored while this runs is
      // already in the count and must stay in it.
      const usage = await this.#measure();
      const files = (await this.#scan()).sort((a, b) => a.mtimeMs - b.mtimeMs);
      let removed = 0;
      for (const file of files) {
        if (usage.bytes <= target) break;
        await rm(file.path, { force: true });
        usage.bytes -= file.size;
        usage.files -= 1;
        removed += 1;
      }
      if (removed > 0) {
        this.#options.log.info(
          { removed, bytes: usage.bytes },
          'catalog: image cache trimmed to its limit',
        );
      }
    } catch (error) {
      this.#options.log.warn({ err: error }, 'catalog: image cache could not be trimmed');
    } finally {
      this.#evicting = false;
    }
  }

  async #acquire(): Promise<void> {
    if (this.#active < MAX_CONCURRENT_FETCHES) {
      this.#active += 1;
      return;
    }
    await new Promise<void>((resolve) => this.#waiting.push(resolve));
  }

  #release(): void {
    const next = this.#waiting.shift();
    if (next) next();
    else this.#active -= 1;
  }
}
