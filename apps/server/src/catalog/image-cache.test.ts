import { mkdir, mkdtemp, readdir, rm, utimes, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { pino } from 'pino';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { ImageCache, ImageUnavailableError, type ImageKey } from './image-cache.js';
import type { FetchLike } from './scryfall-client.js';

const KB = 1024;

/** Stands in for Scryfall's image host: every image is `size` bytes of its own address. */
function imageHost(size: number) {
  const requests: string[] = [];
  let status = 200;
  let contentType = 'image/webp';
  const fetch: FetchLike = (url) => {
    requests.push(url);
    if (status !== 200) return Promise.resolve(new Response('no', { status }));
    return Promise.resolve(
      new Response(new Uint8Array(Buffer.alloc(size, url)), {
        status: 200,
        headers: { 'content-type': contentType },
      }),
    );
  };
  return {
    fetch,
    requests,
    answer(next: number) {
      status = next;
    },
    serve(type: string) {
      contentType = type;
    },
  };
}

const key = (n: number, extra: Partial<ImageKey> = {}): ImageKey => ({
  printingId: `${String(n).padStart(8, '0')}-0000-4000-8000-000000000000`,
  face: 0,
  size: 'normal',
  url: `https://cards.scryfall.io/grid/front/0/0/${n}.webp?1`,
  ...extra,
});

async function filesIn(dir: string): Promise<string[]> {
  const names: string[] = [];
  for (const shard of await readdir(dir).catch(() => [])) {
    for (const name of await readdir(join(dir, shard))) names.push(name);
  }
  return names.sort();
}

describe('ImageCache', () => {
  let dir: string;
  let host: ReturnType<typeof imageHost>;
  let maxBytes: number;
  let cache: ImageCache;

  const settle = () => new Promise((resolve) => setTimeout(resolve, 50));

  beforeEach(async () => {
    dir = await mkdtemp(join(tmpdir(), 'arcana-images-'));
    host = imageHost(10 * KB);
    maxBytes = 1024 * KB;
    cache = new ImageCache({
      dir,
      maxBytes: () => maxBytes,
      userAgent: 'ArcanaTest/1.0',
      log: pino({ level: 'silent' }),
      fetch: host.fetch,
    });
  });

  afterEach(async () => {
    await rm(dir, { recursive: true, force: true });
  });

  it('fetches an image once and serves it from disk after that', async () => {
    const first = await cache.get(key(1));
    const second = await cache.get(key(1));
    expect(host.requests).toHaveLength(1);
    expect(first.bytes.equals(second.bytes)).toBe(true);
    expect(first.bytes).toHaveLength(10 * KB);
    expect(first.contentType).toBe('image/webp');
    expect(second.etag).toBe(first.etag);
    expect(await cache.stats()).toEqual({ files: 1, bytes: 10 * KB, maxBytes });
  });

  it('shares one download between viewers who ask at the same moment', async () => {
    const images = await Promise.all([cache.get(key(1)), cache.get(key(1)), cache.get(key(1))]);
    expect(host.requests).toHaveLength(1);
    expect(new Set(images.map((image) => image.etag)).size).toBe(1);
  });

  it('survives a restart: a new cache over the same directory finds the files', async () => {
    await cache.get(key(1));
    const restarted = new ImageCache({
      dir,
      maxBytes: () => maxBytes,
      userAgent: 'ArcanaTest/1.0',
      log: pino({ level: 'silent' }),
      fetch: host.fetch,
    });
    await restarted.get(key(1));
    expect(host.requests).toHaveLength(1);
    expect(await restarted.stats()).toMatchObject({ files: 1, bytes: 10 * KB });
  });

  it('treats an id as the same printing however its letters are cased', async () => {
    const lower = key(1, { printingId: 'abcdef01-0000-4000-8000-00000000000a' });
    const upper = { ...lower, printingId: lower.printingId.toUpperCase() };
    const first = await cache.get(upper);
    const second = await cache.get(lower);
    expect(host.requests).toHaveLength(1);
    expect(second.etag).toBe(first.etag);

    // One file, in a lower-case directory, and the cache knows it is there:
    // it is counted against the limit and removed when the cache is cleared.
    expect(await readdir(dir)).toEqual(['ab']);
    expect(await filesIn(dir)).toHaveLength(1);
    expect(await cache.stats()).toMatchObject({ files: 1, bytes: 10 * KB });
    expect(await cache.clear()).toEqual({ files: 1, bytes: 10 * KB });
    expect(await readdir(dir)).toEqual([]);
  });

  it('counts and evicts images that were asked for by an upper-case id', async () => {
    maxBytes = 30 * KB;
    for (let n = 1; n <= 5; n += 1) {
      await cache.get(key(n, { printingId: `AB00000${n}-0000-4000-8000-000000000000` }));
    }
    await settle();
    // Everything on disk is in lower-case directories the cache knows about,
    // so what it counts is what is there, and it has been trimmed.
    const stats = await cache.stats();
    const onDisk = await filesIn(dir);
    expect(await readdir(dir)).toEqual(['ab']);
    expect(onDisk).toHaveLength(stats.files);
    expect(stats.bytes).toBe(onDisk.length * 10 * KB);
    expect(onDisk.length).toBeLessThan(5);
  });

  it('keeps sizes and faces apart', async () => {
    await cache.get(key(1));
    await cache.get(
      key(1, { size: 'small', url: 'https://cards.scryfall.io/thumb/front/0/0/1.webp?1' }),
    );
    await cache.get(key(1, { face: 1, url: 'https://cards.scryfall.io/grid/back/0/0/1.webp?1' }));
    expect(host.requests).toHaveLength(3);
    expect(await filesIn(dir)).toHaveLength(3);
  });

  it('replaces the old picture when Scryfall publishes a new scan', async () => {
    const old = await cache.get(key(1));
    const rescanned = key(1, { url: 'https://cards.scryfall.io/grid/front/0/0/1.webp?2' });
    const fresh = await cache.get(rescanned);
    expect(fresh.etag).not.toBe(old.etag);
    expect(host.requests).toHaveLength(2);
    expect(await filesIn(dir)).toHaveLength(1);
    expect(await cache.stats()).toMatchObject({ files: 1, bytes: 10 * KB });
  });

  it('removes the images viewed longest ago once the limit is passed', async () => {
    maxBytes = 100 * KB;
    for (let n = 1; n <= 10; n += 1) {
      const image = key(n);
      await cache.get(image);
      // Viewed n days ago, in reverse: image 1 most recently.
      const viewed = new Date(Date.now() - n * 86_400_000);
      const [name] = (await filesIn(dir)).filter((file) => file.startsWith(image.printingId));
      await utimes(join(dir, image.printingId.slice(0, 2), name ?? ''), viewed, viewed);
    }
    expect(await cache.stats()).toMatchObject({ files: 10, bytes: 100 * KB });

    await cache.get(key(11));
    await settle();
    const stats = await cache.stats();
    expect(stats.bytes).toBeLessThanOrEqual(90 * KB);
    expect(stats.files).toBe(9);
    const left = (await filesIn(dir)).map((name) => Number(name.slice(0, 8)));
    // The newest file and the most recently viewed stay; the two viewed longest ago go.
    expect(left).toEqual([1, 2, 3, 4, 5, 6, 7, 8, 11]);
  });

  it('applies a lowered limit the next time something is stored', async () => {
    for (let n = 1; n <= 5; n += 1) await cache.get(key(n));
    maxBytes = 30 * KB;
    await cache.get(key(6));
    await settle();
    expect((await cache.stats()).bytes).toBeLessThanOrEqual(27 * KB);
  });

  it('clears everything and keeps working', async () => {
    await cache.get(key(1));
    await cache.get(key(2));
    expect(await cache.clear()).toEqual({ files: 2, bytes: 20 * KB });
    expect(await cache.stats()).toMatchObject({ files: 0, bytes: 0 });
    expect(await filesIn(dir)).toEqual([]);
    await cache.get(key(1));
    expect(host.requests).toHaveLength(3);
    expect(await cache.stats()).toMatchObject({ files: 1 });
  });

  it('leaves what is not its own in the directory alone, and does not count it', async () => {
    await mkdir(join(dir, 'lost+found'));
    await writeFile(join(dir, 'lost+found', 'keep'), 'not an image');
    await writeFile(join(dir, 'README'), 'not an image');
    await cache.get(key(1));
    expect(await cache.stats()).toMatchObject({ files: 1, bytes: 10 * KB });
    expect(await cache.clear()).toEqual({ files: 1, bytes: 10 * KB });
    expect((await readdir(dir)).sort()).toEqual(['README', 'lost+found']);
    expect(await readdir(join(dir, 'lost+found'))).toEqual(['keep']);
  });

  it('does not ask Scryfall again straight after a failure', async () => {
    host.answer(500);
    await expect(cache.get(key(1))).rejects.toThrow(ImageUnavailableError);
    await expect(cache.get(key(1))).rejects.toThrow(ImageUnavailableError);
    expect(host.requests).toHaveLength(1);
    // Another image is unaffected.
    host.answer(200);
    await cache.get(key(2));
    expect(host.requests).toHaveLength(2);
    expect(await filesIn(dir)).toHaveLength(1);
  });

  it('stops fetching altogether for a while when Scryfall says to slow down', async () => {
    host.answer(429);
    await expect(cache.get(key(1))).rejects.toThrow(/slow down/);
    host.answer(200);
    await expect(cache.get(key(2))).rejects.toThrow(ImageUnavailableError);
    expect(host.requests).toHaveLength(1);
  });

  it('refuses an answer that is not an image, and caches nothing', async () => {
    host.serve('text/html');
    await expect(cache.get(key(1))).rejects.toThrow(ImageUnavailableError);
    expect(await filesIn(dir)).toEqual([]);
  });

  it.each([
    'https://example.com/grid/front/0/0/1.webp',
    'http://cards.scryfall.io/grid/front/0/0/1.webp',
    'https://cards.scryfall.io/grid/front/0/0/1.svg',
    'file:///etc/passwd',
    'not a url',
  ])('never fetches %s', async (url) => {
    await expect(cache.get(key(1, { url }))).rejects.toThrow(ImageUnavailableError);
    expect(host.requests).toEqual([]);
  });

  it('still serves the image when it cannot be written to disk', async () => {
    // A directory cannot be made inside a file.
    await writeFile(join(dir, 'a-file'), 'not a directory');
    const unwritable = new ImageCache({
      dir: join(dir, 'a-file', 'images'),
      maxBytes: () => maxBytes,
      userAgent: 'ArcanaTest/1.0',
      log: pino({ level: 'silent' }),
      fetch: host.fetch,
    });
    const image = await unwritable.get(key(1));
    expect(image.bytes).toHaveLength(10 * KB);
  });
});
