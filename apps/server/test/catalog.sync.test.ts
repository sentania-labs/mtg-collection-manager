import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type pg from 'pg';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import {
  asBulkFile,
  fakeScryfall,
  runSync,
  sampleCards,
  SAMPLE_DOWNLOAD_URI,
  type FakeScryfall,
  type SampleCard,
} from './support/catalog.js';
import { createTestDatabase, type TestDatabase } from './support/database.js';

/**
 * The sync from Scryfall: what it asks Scryfall for, when it downloads, and
 * how it handles migrations and refusals. Scryfall is played by a stand-in
 * that answers from memory, so these tests make no network requests and
 * record every request the sync would have made.
 */
describe('catalog sync from Scryfall', () => {
  let database: TestDatabase;
  let cards: SampleCard[];
  let scryfall: FakeScryfall;

  // What "Scryfall" currently publishes. Tests change these between syncs.
  let published: SampleCard[];
  let updatedAt = '2026-11-11T22:07:38.439+00:00';
  let migrationPages: object[][] = [];
  let apiStatus = 200;
  let failingMigrationPage: number | undefined;

  const query = <Row extends pg.QueryResultRow>(text: string, values: unknown[] = []) =>
    database.asOwner(async (client) => (await client.query<Row>(text, values)).rows);
  const lastRun = async () =>
    (
      await query<{
        status: string;
        trigger: string;
        source: string | null;
        error: string | null;
        bulk_updated_at: Date | null;
        counts: Record<string, number>;
      }>(
        'SELECT status, trigger, source, error, bulk_updated_at, counts FROM catalog_sync ORDER BY id DESC LIMIT 1',
      )
    )[0];
  const sync = (force = false) => runSync(database, { kind: 'cli', force }, scryfall.client);

  beforeAll(async () => {
    database = await createTestDatabase();
    cards = await sampleCards();
    published = cards;
    scryfall = fakeScryfall({
      bulk: () => asBulkFile(published),
      updatedAt: () => updatedAt,
      migrationPages: () => migrationPages,
      apiStatus: () => apiStatus,
      failingMigrationPage: () => failingMigrationPage,
    });
  });

  afterAll(async () => {
    await database.drop();
  });

  it('loads the Default Cards file on the first sync', async () => {
    const outcome = await sync();
    expect(outcome).toMatchObject({ outcome: 'succeeded', counts: { read: 188, printings: 188 } });
    expect(await lastRun()).toMatchObject({
      status: 'succeeded',
      trigger: 'cli',
      source: SAMPLE_DOWNLOAD_URI,
      bulk_updated_at: new Date(updatedAt),
    });
  });

  it('asks Scryfall for only three things: migrations, the bulk listing, and the file', () => {
    expect(scryfall.requests).toEqual([
      'GET https://api.scryfall.com/migrations?page=1',
      'GET https://api.scryfall.com/bulk-data',
      `GET ${SAMPLE_DOWNLOAD_URI}`,
    ]);
  });

  it('names itself and sends Accept on every request, as Scryfall requires', () => {
    for (const headers of scryfall.headers) {
      expect(headers.get('user-agent')).toBe('ArcanaTest/1.0');
      expect(headers.get('accept')).toBeTruthy();
    }
  });

  it('does not download the file again while Scryfall has not rebuilt it', async () => {
    const outcome = await sync();
    expect(outcome.outcome).toBe('unchanged');
    expect(scryfall.downloads()).toBe(1);
    expect(await lastRun()).toMatchObject({
      status: 'unchanged',
      bulk_updated_at: new Date(updatedAt),
    });
  });

  it('downloads it again when forced', async () => {
    const outcome = await sync(true);
    expect(outcome).toMatchObject({
      outcome: 'succeeded',
      counts: { printingsAdded: 0, printingsChanged: 0, cardsChanged: 0 },
    });
    expect(scryfall.downloads()).toBe(2);
  });

  it('downloads it again once Scryfall publishes a newer one', async () => {
    updatedAt = '2026-11-12T10:06:12.000+00:00';
    const outcome = await sync();
    expect(outcome.outcome).toBe('succeeded');
    expect(scryfall.downloads()).toBe(3);
    expect((await lastRun())?.bulk_updated_at).toEqual(new Date(updatedAt));
  });

  describe('migrations', () => {
    let merged: SampleCard;
    let survivor: SampleCard;
    let deleted: SampleCard;

    beforeAll(() => {
      const rods = cards.filter((card) => card.name === 'Null Rod');
      const emblems = cards.filter((card) => card.name.endsWith('Emblem'));
      if (!rods[0] || !rods[1] || !emblems[0]) throw new Error('sample is missing cards');
      [merged, survivor] = rods;
      [deleted] = emblems;
    });

    it('records them, and applies each once its printing has left the bulk file', async () => {
      // The shape is Scryfall's, copied from /migrations on 2026-11-11.
      migrationPages = [
        [
          {
            object: 'migration',
            id: 'a9aaee84-a65a-491c-a7b2-76b2254359f4',
            uri: 'https://api.scryfall.com/migrations/a9aaee84-a65a-491c-a7b2-76b2254359f4',
            performed_at: '2026-10-28',
            migration_strategy: 'merge',
            old_scryfall_id: merged.id,
            new_scryfall_id: survivor.id,
            note: 'Accidental duplicate',
            metadata: { id: merged.id, lang: 'en', name: 'Null Rod' },
          },
          {
            object: 'migration',
            id: '6b2dcab0-4b32-476a-a961-557f40bb6dbf',
            performed_at: '2026-10-27',
            migration_strategy: 'delete',
            old_scryfall_id: deleted.id,
            new_scryfall_id: null,
            note: null,
            metadata: null,
          },
          // Not usable: a merge that names no replacement. Skipped, not fatal.
          {
            object: 'migration',
            id: '11111111-2222-4333-8444-555555555555',
            performed_at: '2026-10-26',
            migration_strategy: 'merge',
            old_scryfall_id: deleted.id,
            new_scryfall_id: null,
          },
        ],
      ];
      // Scryfall announces the migration before the next bulk file reflects it.
      updatedAt = '2026-11-12T22:06:00.000+00:00';
      const early = await sync();
      expect(early).toMatchObject({
        outcome: 'succeeded',
        counts: { migrationsRecorded: 2, migrationsApplied: 0, printingsWithdrawn: 0 },
      });

      published = cards.filter((card) => card.id !== merged.id && card.id !== deleted.id);
      updatedAt = '2026-11-13T10:06:00.000+00:00';
      const later = await sync();
      expect(later).toMatchObject({
        outcome: 'succeeded',
        counts: { migrationsRecorded: 0, migrationsApplied: 2, printingsWithdrawn: 2 },
      });

      const rows = await query<{
        strategy: string;
        old_printing_id: string;
        new_printing_id: string | null;
        applied: boolean;
      }>(`SELECT strategy, old_printing_id, new_printing_id, applied_at IS NOT NULL AS applied
            FROM printing_migration ORDER BY performed_at DESC`);
      expect(rows).toEqual([
        {
          strategy: 'merge',
          old_printing_id: merged.id,
          new_printing_id: survivor.id,
          applied: true,
        },
        { strategy: 'delete', old_printing_id: deleted.id, new_printing_id: null, applied: true },
      ]);
    });

    it('stops reading pages at the first one with nothing new', async () => {
      migrationPages = [migrationPages[0] ?? [], [{ object: 'migration', id: 'never-read' }]];
      const before = scryfall.requests.length;
      await sync();
      const asked = scryfall.requests.slice(before);
      expect(asked).toEqual([
        'GET https://api.scryfall.com/migrations?page=1',
        'GET https://api.scryfall.com/bulk-data',
      ]);
    });

    it('reads further pages while they hold migrations it has not seen', async () => {
      const older = (n: number) => ({
        object: 'migration',
        id: `0000000${n}-0000-4000-8000-000000000000`,
        performed_at: `2026-09-0${n}`,
        migration_strategy: 'delete',
        old_scryfall_id: `9999999${n}-0000-4000-8000-000000000000`,
        new_scryfall_id: null,
      });
      migrationPages = [[older(1)], [older(2)], [older(3)]];
      const before = scryfall.requests.length;
      const outcome = await sync();
      // Nothing was loaded, and these three concern printings the catalog never
      // had, so there is nothing left to do about them.
      expect(outcome).toMatchObject({
        outcome: 'unchanged',
        counts: { migrationsRecorded: 3, migrationsApplied: 3 },
      });
      expect(scryfall.requests.slice(before)).toEqual([
        'GET https://api.scryfall.com/migrations?page=1',
        'GET https://api.scryfall.com/migrations?page=2',
        'GET https://api.scryfall.com/migrations?page=3',
        'GET https://api.scryfall.com/bulk-data',
      ]);
    });

    it('records nothing from a list it could not read to the end, and reads it all next time', async () => {
      const later = (n: number) => ({
        object: 'migration',
        id: `0000001${n}-0000-4000-8000-000000000000`,
        performed_at: `2026-11-1${n}`,
        migration_strategy: 'delete',
        old_scryfall_id: `8888888${n}-0000-4000-8000-000000000000`,
        new_scryfall_id: null,
      });
      migrationPages = [[later(3)], [later(2)], [later(1)]];
      const count = async () =>
        Number((await query<{ n: string }>('SELECT count(*) AS n FROM printing_migration'))[0]?.n);
      const before = await count();

      failingMigrationPage = 2;
      expect((await sync()).outcome).toBe('failed');
      // Page 1 was new and was read, but page 2 was not: recording page 1 alone
      // would make the next sync stop there and never see pages 2 and 3.
      expect(await count()).toBe(before);

      failingMigrationPage = undefined;
      expect(await sync()).toMatchObject({ counts: { migrationsRecorded: 3 } });
      expect(await count()).toBe(before + 3);
    });
  });

  describe('when Scryfall does not cooperate', () => {
    it('stops at once on HTTP 429 and says so', async () => {
      apiStatus = 429;
      const before = scryfall.requests.length;
      const outcome = await sync();
      apiStatus = 200;
      expect(outcome.outcome).toBe('failed');
      expect((await lastRun())?.error).toMatch(/slow down \(HTTP 429\)/);
      // One request, no retry, no download.
      expect(scryfall.requests.slice(before)).toHaveLength(1);
    });

    it('fails cleanly when the API is down', async () => {
      apiStatus = 503;
      const outcome = await sync();
      apiStatus = 200;
      expect(outcome.outcome).toBe('failed');
      expect((await lastRun())?.error).toMatch(/HTTP 503/);
    });

    it('refuses a download address that is not on scryfall.io', async () => {
      const elsewhere = fakeScryfall({
        bulk: () => asBulkFile(cards),
        updatedAt: () => '2027-01-01T00:00:00.000+00:00',
        downloadUri: 'https://example.com/default-cards.jsonl.gz',
      });
      const outcome = await runSync(database, { kind: 'cli' }, elsewhere.client);
      expect(outcome.outcome).toBe('failed');
      expect((await lastRun())?.error).toMatch(/no usable download/);
      expect(elsewhere.downloads()).toBe(0);
    });

    it('leaves the catalog as it was after every one of those', async () => {
      const [row] = await query<{ live: string }>(
        'SELECT count(*) AS live FROM printing WHERE withdrawn_at IS NULL',
      );
      expect(Number(row?.live)).toBe(186);
    });
  });

  describe('after a file was loaded by hand', () => {
    it('does not download the same file from Scryfall', async () => {
      // The name is Scryfall's; the time in it is the file's timestamp, to the second.
      const dir = await mkdtemp(join(tmpdir(), 'arcana-bulk-'));
      const file = join(dir, 'default-cards-20261114100612.jsonl.gz');
      await writeFile(file, asBulkFile(published));
      try {
        const loaded = await runSync(database, { kind: 'cli', file });
        expect(loaded.outcome).toBe('succeeded');
        expect((await lastRun())?.bulk_updated_at).toEqual(new Date('2026-11-14T10:06:12Z'));
      } finally {
        await rm(dir, { recursive: true, force: true });
      }

      updatedAt = '2026-11-14T10:06:12.439+00:00';
      const downloads = scryfall.downloads();
      expect((await sync()).outcome).toBe('unchanged');
      expect(scryfall.downloads()).toBe(downloads);
    });
  });

  describe('a requested sync', () => {
    it('does nothing when no request is waiting', async () => {
      expect(await runSync(database, { kind: 'request' }, scryfall.client)).toEqual({
        outcome: 'idle',
      });
    });

    it('runs the waiting request, under that request’s own row', async () => {
      const [admin] = await query<{ id: string }>(
        `INSERT INTO app_user (username, role, password_hash) VALUES ('syncer', 'admin', 'x')
         RETURNING id`,
      );
      const [request] = await query<{ id: string }>(
        `INSERT INTO catalog_sync (trigger, status, requested_by, force)
         VALUES ('manual', 'queued', $1, true) RETURNING id`,
        [admin?.id],
      );
      const downloads = scryfall.downloads();
      const outcome = await runSync(database, { kind: 'request' }, scryfall.client);
      expect(outcome).toMatchObject({ outcome: 'succeeded', syncId: request?.id });
      // The request asked for force, so the unchanged file was loaded again.
      expect(scryfall.downloads()).toBe(downloads + 1);
      const [row] = await query<{ status: string; trigger: string; requested_by: string }>(
        'SELECT status, trigger, requested_by FROM catalog_sync WHERE id = $1',
        [request?.id],
      );
      expect(row).toEqual({ status: 'succeeded', trigger: 'manual', requested_by: admin?.id });
    });

    it('is picked up by a scheduled run instead of starting a second one', async () => {
      const [request] = await query<{ id: string }>(
        `INSERT INTO catalog_sync (trigger, status) VALUES ('manual', 'queued') RETURNING id`,
      );
      const outcome = await runSync(database, { kind: 'schedule' }, scryfall.client);
      expect(outcome).toMatchObject({ outcome: 'unchanged', syncId: request?.id });
    });

    it('is tried again as a run of its own after it fails, forced if the request was', async () => {
      await query(
        `INSERT INTO catalog_sync (trigger, status, force) VALUES ('manual', 'queued', true)`,
      );
      apiStatus = 503;
      expect((await runSync(database, { kind: 'request' }, scryfall.client)).outcome).toBe(
        'failed',
      );
      apiStatus = 200;
      // The request is spent: it is recorded as failed, so there is nothing queued.
      expect(await runSync(database, { kind: 'request' }, scryfall.client)).toEqual({
        outcome: 'idle',
      });

      const downloads = scryfall.downloads();
      const retried = await runSync(database, { kind: 'retry' }, scryfall.client);
      expect(retried.outcome).toBe('succeeded');
      expect(scryfall.downloads()).toBe(downloads + 1);
      expect(await lastRun()).toMatchObject({ status: 'succeeded', trigger: 'retry' });

      // A retry after a run that was not forced does not force either.
      const [last] = await query<{ id: string }>(
        `INSERT INTO catalog_sync (trigger, status, finished_at, error)
         VALUES ('schedule', 'failed', now(), 'for the test') RETURNING id`,
      );
      expect(last?.id).toBeDefined();
      expect((await runSync(database, { kind: 'retry' }, scryfall.client)).outcome).toBe(
        'unchanged',
      );
    });

    it('cannot be queued twice', async () => {
      await query(`INSERT INTO catalog_sync (trigger, status) VALUES ('manual', 'queued')`);
      await expect(
        query(`INSERT INTO catalog_sync (trigger, status) VALUES ('manual', 'queued')`),
      ).rejects.toThrow(/catalog_sync_one_outstanding/);
      await runSync(database, { kind: 'request' }, scryfall.client);
    });
  });
});
