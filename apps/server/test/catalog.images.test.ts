import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { FetchLike } from '../src/catalog/scryfall-client.js';
import { Client, startTestApp, type TestApp } from './support/app.js';
import { loadSample, sampleCards, type SampleCard } from './support/catalog.js';

/** Card images over HTTP: fetched from Scryfall once, then served from Arcana's cache. */
describe('catalog images', () => {
  let t: TestApp;
  let cards: SampleCard[];
  let user: Client;
  let admin: Client;
  const upstream: { url: string; headers: Headers }[] = [];
  let upstreamStatus = 200;

  // Stands in for cards.scryfall.io. The "image" is the address it was asked for.
  const imageFetch: FetchLike = (url, init) => {
    upstream.push({ url, headers: new Headers(init?.headers) });
    if (upstreamStatus !== 200)
      return Promise.resolve(new Response('', { status: upstreamStatus }));
    return Promise.resolve(
      new Response(`image at ${url}`, { status: 200, headers: { 'content-type': 'image/webp' } }),
    );
  };

  const image = (printingId: string, query = '', headers: Record<string, string> = {}) =>
    user.request('GET', `/catalog/printings/${printingId}/image${query}`, undefined, { headers });
  const card = (predicate: (card: SampleCard) => boolean) => {
    const found = cards.find(predicate);
    if (!found) throw new Error('the sample does not contain the card this test needs');
    return found;
  };

  beforeAll(async () => {
    t = await startTestApp({ imageFetch });
    cards = await sampleCards();
    await loadSample(t.database);
    user = (await t.createUser('viewer')).client;
    admin = await t.adminClient();
  });

  afterAll(async () => {
    await t.close();
  });

  it('fetches a picture from Scryfall the first time, and not again', async () => {
    const force = card((c) => c.name === 'Force of Will' && c.set === 'all');
    const first = await image(force.id);
    expect(first.statusCode).toBe(200);
    expect(first.headers['content-type']).toBe('image/webp');
    expect(first.headers['cache-control']).toBe('private, max-age=86400');
    expect(first.headers['x-content-type-options']).toBe('nosniff');
    expect(first.body).toMatch(
      /^image at https:\/\/cards\.scryfall\.io\/grid\/front\/.+\.webp\?\d+$/,
    );

    const second = await image(force.id);
    expect(second.statusCode).toBe(200);
    expect(second.body).toBe(first.body);
    expect(second.headers.etag).toBe(first.headers.etag);
    expect(upstream).toHaveLength(1);
    expect(upstream[0]?.headers.get('user-agent')).toMatch(/^Arcana\/\d+\.\d+\.\d+$/);
    expect(upstream[0]?.headers.get('accept')).toBe('image/*');
  });

  it('answers 304 to a browser that already has the picture', async () => {
    const force = card((c) => c.name === 'Force of Will' && c.set === 'all');
    const etag = String((await image(force.id)).headers.etag);
    const revalidated = await image(force.id, '', { 'if-none-match': etag });
    expect(revalidated.statusCode).toBe(304);
    expect(revalidated.body).toBe('');
  });

  it('serves each size from the matching whole-card image', async () => {
    const force = card((c) => c.name === 'Force of Will' && c.set === 'all');
    expect((await image(force.id, '?size=small')).body).toContain('/thumb/front/');
    expect((await image(force.id, '?size=large')).body).toContain('/display/front/');
    // Never a crop: those would hide the artist and copyright line.
    expect(upstream.map((request) => request.url).join(' ')).not.toMatch(
      /art_crop|\/art\/|\/crop\//,
    );
  });

  it('serves the back of a double-faced card', async () => {
    const delver = card((c) => c.layout === 'transform');
    expect((await image(delver.id, '?face=0')).body).toContain('/front/');
    expect((await image(delver.id, '?face=1')).body).toContain('/back/');
    expect((await image(delver.id, '?face=2')).statusCode).toBe(404);
  });

  it('answers 404 for a card that has no picture, without asking Scryfall', async () => {
    const before = upstream.length;
    const missing = card((c) => c.image_status === 'missing');
    const response = await image(missing.id);
    expect(response.statusCode).toBe(404);
    expect(response.json<{ error: { code: string } }>().error.code).toBe('not_found');
    expect(upstream).toHaveLength(before);
  });

  it('rejects a size or face that does not exist', async () => {
    const force = card((c) => c.name === 'Force of Will' && c.set === 'all');
    for (const query of ['?size=art_crop', '?size=png', '?face=-1', '?face=front']) {
      expect((await image(force.id, query)).statusCode, query).toBe(400);
    }
  });

  it('answers 503 with Retry-After when Scryfall cannot be reached, and does not hammer it', async () => {
    const oko = card((c) => c.name === 'Oko, Thief of Crowns');
    upstreamStatus = 502;
    const before = upstream.length;
    const failed = await image(oko.id);
    expect(failed.statusCode).toBe(503);
    expect(failed.headers['retry-after']).toBe('60');
    expect(failed.json<{ error: { code: string } }>().error.code).toBe('image_unavailable');
    expect((await image(oko.id)).statusCode).toBe(503);
    expect(upstream).toHaveLength(before + 1);
    upstreamStatus = 200;
  });

  describe('administration', () => {
    interface CacheStats {
      files: number;
      bytes: number;
      maxBytes: number;
    }

    it('reports what the cache holds against its limit', async () => {
      const stats = (await admin.request('GET', '/admin/catalog/image-cache')).json<CacheStats>();
      expect(stats.files).toBe(5);
      expect(stats.bytes).toBeGreaterThan(0);
      expect(stats.maxBytes).toBe(2048 * 1024 * 1024);
    });

    it('takes its limit from a setting, which applies at once', async () => {
      const changed = await admin.request('PUT', '/admin/settings/catalog.image_cache_max_mb', {
        value: 100,
      });
      expect(changed.statusCode).toBe(204);
      const stats = (await admin.request('GET', '/admin/catalog/image-cache')).json<CacheStats>();
      expect(stats.maxBytes).toBe(100 * 1024 * 1024);
      const tooSmall = await admin.request('PUT', '/admin/settings/catalog.image_cache_max_mb', {
        value: 1,
      });
      expect(tooSmall.statusCode).toBe(400);
    });

    it('clears the cache, records who did, and fetches again afterwards', async () => {
      const cleared = await admin.request('DELETE', '/admin/catalog/image-cache');
      expect(cleared.statusCode).toBe(200);
      expect(cleared.json<{ removed: { files: number } }>().removed.files).toBe(5);
      const stats = (await admin.request('GET', '/admin/catalog/image-cache')).json<CacheStats>();
      expect(stats).toMatchObject({ files: 0, bytes: 0 });

      const before = upstream.length;
      const force = card((c) => c.name === 'Force of Will' && c.set === 'all');
      expect((await image(force.id)).statusCode).toBe(200);
      expect(upstream).toHaveLength(before + 1);

      const audit = (await admin.request('GET', '/admin/audit-events?limit=5')).json<{
        events: { action: string; detail: { files?: number } }[];
      }>().events;
      expect(
        audit.find((event) => event.action === 'catalog.image_cache_cleared')?.detail,
      ).toMatchObject({ files: 5 });
    });
  });
});
