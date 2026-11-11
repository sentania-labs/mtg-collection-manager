import { sql } from 'kysely';
import type pg from 'pg';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { startWorkerHealthServer } from '../src/platform/worker-health.js';
import { CATALOG_SYNC_QUEUE, startWorker, syncCron, type Worker } from '../src/worker.js';
import { Client, discardLogger, startTestApp, type TestApp } from './support/app.js';
import { asBulkFile, fakeScryfall, sampleCards, type FakeScryfall } from './support/catalog.js';

interface Sync {
  id: string;
  status: string;
  trigger: string;
  counts: Record<string, number>;
  error: string | null;
}

describe('the schedule settings', () => {
  it('become a cron expression in UTC, or no schedule at all', () => {
    const at = (schedule: 'off' | 'daily' | 'weekly', hour: number) =>
      syncCron({ 'catalog.sync_schedule': schedule, 'catalog.sync_hour_utc': hour });
    expect(at('daily', 11)).toBe('0 11 * * *');
    expect(at('daily', 0)).toBe('0 0 * * *');
    expect(at('weekly', 23)).toBe('0 23 * * 0');
    expect(at('off', 11)).toBeUndefined();
  });
});

/**
 * The worker end to end: an administrator presses "sync now" in the API, and
 * the worker, a separate process in a deployment, loads the card data. The
 * server and the worker share nothing here but the database, as in production.
 */
describe('worker', () => {
  let t: TestApp;
  let admin: Client;
  let worker: Worker;
  let scryfall: FakeScryfall;
  let apiStatus = 200;

  const owner = <Row extends pg.QueryResultRow>(text: string, values: unknown[] = []) =>
    t.database.asOwner(async (client) => (await client.query<Row>(text, values)).rows);
  const schedules = () =>
    owner<{ name: string; cron: string; timezone: string }>(
      'SELECT name, cron, timezone FROM pgboss.schedule ORDER BY name',
    );
  const syncs = async () =>
    (await admin.request('GET', '/admin/catalog/syncs')).json<{ syncs: Sync[] }>().syncs;

  /** Waits for the newest sync to leave the queue and finish. */
  const finished = async (): Promise<Sync> => {
    const deadline = Date.now() + 20_000;
    for (;;) {
      const [latest] = await syncs();
      if (latest && latest.status !== 'queued' && latest.status !== 'running') return latest;
      if (Date.now() > deadline) throw new Error(`sync did not finish: ${JSON.stringify(latest)}`);
      await new Promise((resolve) => setTimeout(resolve, 100));
    }
  };

  beforeAll(async () => {
    t = await startTestApp();
    admin = await t.adminClient();
    const cards = await sampleCards();
    scryfall = fakeScryfall({
      bulk: () => asBulkFile(cards),
      updatedAt: () => '2026-11-11T22:07:38.439+00:00',
      apiStatus: () => apiStatus,
    });
    worker = await startWorker({
      databaseUrl: t.database.url,
      logger: discardLogger(),
      scryfall: scryfall.client,
      requestPollMs: 100,
      schedulePollMs: 100,
      queuePollSeconds: 0.5,
    });
  });

  afterAll(async () => {
    await worker.stop();
    await t.close();
  });

  it('schedules the daily sync from the default settings when it starts', async () => {
    expect(await schedules()).toEqual([
      { name: CATALOG_SYNC_QUEUE, cron: '0 11 * * *', timezone: 'UTC' },
    ]);
  });

  it('runs a sync an administrator asks for, and the catalog fills', async () => {
    const before = await admin.request('GET', '/catalog/cards?q=force+of+w');
    expect(before.json<{ cards: unknown[] }>().cards).toEqual([]);

    const requested = await admin.request('POST', '/admin/catalog/syncs');
    expect(requested.statusCode).toBe(202);
    const id = requested.json<{ sync: Sync }>().sync.id;

    const done = await finished();
    expect(done).toMatchObject({ id, status: 'succeeded', trigger: 'manual', error: null });
    expect(done.counts).toMatchObject({ read: 188, printings: 188 });
    expect(scryfall.downloads()).toBe(1);

    const after = await admin.request('GET', '/catalog/cards?q=force+of+w&include=printings');
    const [card] = after.json<{ cards: { name: string; printings: unknown[] }[] }>().cards;
    expect(card?.name).toBe('Force of Will');
    expect(card?.printings).toHaveLength(20);

    const status = (await admin.request('GET', '/catalog/status')).json<{
      syncing: boolean;
      printings: number;
      dataAsOf: string;
    }>();
    expect(status).toMatchObject({
      syncing: false,
      printings: 188,
      dataAsOf: '2026-11-11T22:07:38.439Z',
    });
  });

  it('finds the file unchanged the next time, and does not download it', async () => {
    await admin.request('POST', '/admin/catalog/syncs');
    expect(await finished()).toMatchObject({ status: 'unchanged', trigger: 'manual' });
    expect(scryfall.downloads()).toBe(1);
  });

  it('records a failure where the administrator can read it', async () => {
    apiStatus = 429;
    await admin.request('POST', '/admin/catalog/syncs', { force: true });
    const failed = await finished();
    apiStatus = 200;
    expect(failed.status).toBe('failed');
    expect(failed.error).toMatch(/slow down \(HTTP 429\)/);
    expect(scryfall.downloads()).toBe(1);
  });

  it('follows the schedule settings without a restart', async () => {
    const set = (key: string, value: unknown) =>
      admin.request('PUT', `/admin/settings/${key}`, { value });

    expect((await set('catalog.sync_schedule', 'weekly')).statusCode).toBe(204);
    expect((await set('catalog.sync_hour_utc', 4)).statusCode).toBe(204);
    await worker.tick();
    expect(await schedules()).toEqual([
      { name: CATALOG_SYNC_QUEUE, cron: '0 4 * * 0', timezone: 'UTC' },
    ]);

    expect((await set('catalog.sync_schedule', 'off')).statusCode).toBe(204);
    await worker.tick();
    expect(await schedules()).toEqual([]);

    expect((await set('catalog.sync_schedule', 'hourly')).statusCode).toBe(400);
    expect((await set('catalog.sync_hour_utc', 24)).statusCode).toBe(400);
  });

  it('starts again over the queue and schedule a previous run left', async () => {
    await admin.request('PUT', '/admin/settings/catalog.sync_schedule', { value: 'daily' });
    await worker.stop();
    worker = await startWorker({
      databaseUrl: t.database.url,
      logger: discardLogger(),
      scryfall: scryfall.client,
      requestPollMs: 100,
      schedulePollMs: 100,
      queuePollSeconds: 0.5,
    });
    expect(await schedules()).toEqual([
      { name: CATALOG_SYNC_QUEUE, cron: '0 4 * * *', timezone: 'UTC' },
    ]);
    await admin.request('POST', '/admin/catalog/syncs');
    expect(await finished()).toMatchObject({ status: 'unchanged' });
  });

  const statusOf = async (id: string | undefined) =>
    (
      await owner<{ status: string; error: string | null }>(
        'SELECT status, error FROM catalog_sync WHERE id = $1',
        [id],
      )
    )[0];
  const pause = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

  it('closes a sync a stopped worker left open, so the next request is not lost', async () => {
    // What a killed worker leaves behind. Nothing ticks the worker here: it
    // has to notice on its own, the next time it looks for work.
    const [stale] = await owner<{ id: string }>(
      `INSERT INTO catalog_sync (trigger, status, started_at)
       VALUES ('schedule', 'running', now() - interval '1 hour') RETURNING id`,
    );
    const deadline = Date.now() + 10_000;
    while ((await statusOf(stale?.id))?.status === 'running') {
      if (Date.now() > deadline) throw new Error('the interrupted sync was never closed');
      await pause(50);
    }
    const closed = await statusOf(stale?.id);
    expect(closed?.status).toBe('failed');
    expect(closed?.error).toMatch(/^Interrupted/);

    const asked = await admin.request('POST', '/admin/catalog/syncs');
    expect(asked.json<{ created: boolean }>().created).toBe(true);
    expect(await finished()).toMatchObject({ status: 'unchanged', trigger: 'manual' });
  });

  it('leaves a sync alone while it is really running', async () => {
    let running: string | undefined;
    await t.database.asOwner(async (other) => {
      // Another process holding the sync lock is a sync in progress. The lock
      // comes first, as it does in a real run, so the row is never unguarded.
      await other.query('SELECT pg_advisory_lock(4117230002)');
      const inserted = await other.query<{ id: string }>(
        `INSERT INTO catalog_sync (trigger, status, started_at)
         VALUES ('cli', 'running', now()) RETURNING id`,
      );
      running = inserted.rows[0]?.id;
      // Several of the worker's own checks pass, and one more for good measure.
      await pause(400);
      await worker.tick();
      expect((await statusOf(running))?.status).toBe('running');
    });
    // The connection that held the lock is gone, as when a process dies.
    await worker.tick();
    expect((await statusOf(running))?.status).toBe('failed');
  });

  it('answers health checks: alive always, ready while it is reaching the database', async () => {
    const health = await startWorkerHealthServer(worker, { host: '127.0.0.1', port: 0 });
    const get = async (path: string, method = 'GET') => {
      const response = await fetch(`http://127.0.0.1:${health.port}${path}`, { method });
      return { status: response.status, body: await response.json() };
    };
    try {
      expect(await get('/healthz')).toEqual({ status: 200, body: { status: 'ok' } });
      expect(await get('/readyz')).toEqual({ status: 200, body: { status: 'ready' } });
      expect((await get('/api/v1/me')).status).toBe(404);
      expect((await get('/healthz', 'POST')).status).toBe(404);
    } finally {
      await health.close();
    }

    // A worker that has not managed to look for work lately is alive but not ready.
    const stalled = await startWorkerHealthServer(
      { lastCheckedAt: () => new Date(Date.now() - 120_000) },
      { host: '127.0.0.1', port: 0 },
    );
    const never = await startWorkerHealthServer(
      { lastCheckedAt: () => undefined },
      { host: '127.0.0.1', port: 0 },
    );
    try {
      for (const { port } of [stalled, never]) {
        const ready = await fetch(`http://127.0.0.1:${port}/readyz`);
        expect(ready.status).toBe(503);
        expect(await ready.json()).toEqual({ status: 'unavailable', reason: 'database' });
        expect((await fetch(`http://127.0.0.1:${port}/healthz`)).status).toBe(200);
      }
    } finally {
      await stalled.close();
      await never.close();
    }
  });

  it('keeps the queue out of reach of the application role', async () => {
    await expect(
      t.db.withActor({ userId: '00000000-0000-4000-8000-000000000000' }, (scope) =>
        sql`SELECT count(*) FROM pgboss.job`.execute(scope.trx),
      ),
    ).rejects.toThrow(/permission denied/);
  });
});

describe('worker, when a sync fails', () => {
  let t: TestApp;
  let admin: Client;
  let worker: Worker;
  let apiStatus = 429;

  beforeAll(async () => {
    t = await startTestApp();
    admin = await t.adminClient();
    const cards = await sampleCards();
    const scryfall = fakeScryfall({
      bulk: () => asBulkFile(cards),
      updatedAt: () => '2026-11-11T22:07:38.439+00:00',
      apiStatus: () => apiStatus,
    });
    worker = await startWorker({
      databaseUrl: t.database.url,
      logger: discardLogger(),
      scryfall: scryfall.client,
      requestPollMs: 100,
      queuePollSeconds: 0.5,
      retryDelaySeconds: 1,
    });
  });

  afterAll(async () => {
    await worker.stop();
    await t.close();
  });

  it('tries again later, and an administrator’s request is not lost to one bad moment', async () => {
    const syncs = async () =>
      (await admin.request('GET', '/admin/catalog/syncs')).json<{ syncs: Sync[] }>().syncs;
    const until = async (done: (all: Sync[]) => boolean) => {
      const deadline = Date.now() + 20_000;
      for (;;) {
        const all = await syncs();
        if (done(all)) return all;
        if (Date.now() > deadline) throw new Error(`gave up waiting: ${JSON.stringify(all)}`);
        await new Promise((resolve) => setTimeout(resolve, 100));
      }
    };

    await admin.request('POST', '/admin/catalog/syncs');
    const failed = await until((all) => all[0]?.status === 'failed');
    expect(failed[0]).toMatchObject({ trigger: 'manual' });
    expect(failed[0]?.error).toMatch(/HTTP 429/);

    // Scryfall recovers. Nobody asks again; the queue's own retry does the work.
    apiStatus = 200;
    const retried = await until((all) => all[0]?.status === 'succeeded');
    expect(retried.map((sync) => [sync.trigger, sync.status])).toEqual([
      ['retry', 'succeeded'],
      ['manual', 'failed'],
    ]);
    expect(retried[0]?.counts).toMatchObject({ printings: 188 });
  });
});
