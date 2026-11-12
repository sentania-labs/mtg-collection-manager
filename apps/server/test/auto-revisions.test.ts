import { sql } from 'kysely';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { sweepAutoRevisions } from '../src/decks/auto-revisions.js';
import { startWorker, type Worker } from '../src/worker.js';
import { Client, discardLogger, startTestApp, type TestApp } from './support/app.js';
import { loadSample, noScryfall, sampleCards } from './support/catalog.js';
import { cardFinder, DeckApi, listOf } from './support/decks.js';

/**
 * The automatic-revision rule, run by the worker as it is in a deployment: a
 * separate process that shares nothing with the server but the database.
 *
 * The rule: a list with changes that are in no revision yet, left alone for
 * half an hour, gets a revision. Never one revision per edit.
 */
describe('automatic revisions', () => {
  let t: TestApp;
  let admin: Client;
  let worker: Worker;
  let alice: { id: string; api: DeckApi };
  let bob: { id: string; api: DeckApi };
  let card: (name: string) => string;

  /** Makes a deck look as if its list last changed some minutes ago. */
  const leftAlone = (who: { id: string }, deckId: string, minutes: number) =>
    t.db.withActor({ userId: who.id }, (scope) =>
      sql`UPDATE deck SET list_changed_at = now() - make_interval(mins => ${minutes}::int)
           WHERE id = ${deckId}`.execute(scope.trx),
    );

  const numbers = async (api: DeckApi, deckId: string) =>
    (await api.history(deckId)).revisions.map((revision) => `r${revision.number} ${revision.kind}`);

  beforeAll(async () => {
    t = await startTestApp();
    await loadSample(t.database);
    card = cardFinder(await sampleCards());
    admin = await t.adminClient();
    const a = await t.createUser('alice');
    const b = await t.createUser('bob');
    alice = { id: a.id, api: new DeckApi(a.client) };
    bob = { id: b.id, api: new DeckApi(b.client) };
    // The timer is left out of it: each test asks for the look it wants.
    worker = await startWorker({
      databaseUrl: t.database.url,
      logger: discardLogger(),
      scryfall: noScryfall(),
      autoRevisionPollMs: 3_600_000,
    });
  });

  afterAll(async () => {
    await worker.stop();
    await t.close();
  });

  it('leaves alone a list that is still being worked on', async () => {
    const deck = await alice.api.create('Being edited');
    await alice.api.paste(deck.id, '4 Force of Will\n\n2 Null Rod');
    expect((await worker.takeAutoRevisions()).revisions).toBe(0);
    await leftAlone(alice, deck.id, 20);
    expect((await worker.takeAutoRevisions()).revisions).toBe(0);
    expect(await numbers(alice.api, deck.id)).toEqual([]);
  });

  it('takes a revision of a list left alone for half an hour with unsaved changes', async () => {
    const deck = await alice.api.create('Left alone');
    await alice.api.paste(deck.id, '4 Force of Will (ALL) 28\n\n2 Null Rod');
    await alice.api.save(deck.id, { name: 'Saved by hand' });
    await alice.api.add(deck.id, { oracleId: card('Dandân'), quantity: 3 });
    await alice.api.remove(deck.id, card('Null Rod'));
    const unsaved = listOf(await alice.api.deck(deck.id));
    await leftAlone(alice, deck.id, 31);

    const swept = await worker.takeAutoRevisions();
    expect(swept.revisions).toBeGreaterThanOrEqual(1);
    expect(swept.failed).toBe(0);
    expect(await numbers(alice.api, deck.id)).toEqual(['r2 auto', 'r1 saved']);
    const auto = await alice.api.revision(deck.id, 2);
    expect(auto.revision).toMatchObject({
      kind: 'auto',
      name: null,
      parent: 1,
      isHead: true,
      matchesCurrent: true,
    });
    expect(listOf(auto)).toEqual(unsaved);
    expect(await alice.api.deck(deck.id)).toMatchObject({ dirty: false, revisionCount: 2 });
    // Never dated before the revision it was made on top of.
    const saved = await alice.api.revision(deck.id, 1);
    expect(Date.parse(auto.revision.createdAt)).toBeGreaterThanOrEqual(
      Date.parse(saved.revision.createdAt),
    );
    // The saved revision is as it was.
    expect(listOf(await alice.api.revision(deck.id, 1))).toEqual([
      'main 4 Force of Will (all) 28',
      'side 2 Null Rod',
    ]);
  });

  it('takes one, not one each time it looks', async () => {
    const deck = await alice.api.create('Once');
    await alice.api.paste(deck.id, '4 Force of Will');
    await leftAlone(alice, deck.id, 45);
    await worker.takeAutoRevisions();
    await worker.takeAutoRevisions();
    await leftAlone(alice, deck.id, 90);
    await worker.takeAutoRevisions();
    expect(await numbers(alice.api, deck.id)).toEqual(['r1 auto']);
  });

  it('dates the revision by the last edit, so the deck as it was since then is found', async () => {
    const deck = await alice.api.create('Dated');
    await alice.api.paste(deck.id, '4 Force of Will');
    await leftAlone(alice, deck.id, 45);
    const edited = (await alice.api.deck(deck.id)).listChangedAt;
    await worker.takeAutoRevisions();

    const { revision } = await alice.api.revision(deck.id, 1);
    expect(revision.kind).toBe('auto');
    // To the millisecond the list last changed, three quarters of an hour ago.
    expect(Date.parse(revision.createdAt)).toBe(Math.floor(Date.parse(edited)));
    const minutesAgo = (Date.now() - Date.parse(revision.createdAt)) / 60_000;
    expect(minutesAgo).toBeGreaterThan(44);
    expect(minutesAgo).toBeLessThan(47);

    // Twenty minutes ago the worker had not looked yet, and the list was already this.
    const at = new Date(Date.now() - 20 * 60_000).toISOString();
    const then = await alice.api.call<{ revision: { number: number } }>(
      'GET',
      `/decks/${deck.id}/revisions/as-of?at=${encodeURIComponent(at)}`,
    );
    expect(then.revision.number).toBe(1);
    // An hour ago it did not exist.
    const earlier = new Date(Date.now() - 60 * 60_000).toISOString();
    await alice.api.fails(
      'GET',
      `/decks/${deck.id}/revisions/as-of?at=${encodeURIComponent(earlier)}`,
      undefined,
      404,
    );
  });

  it('does not restart the idle wait when an edit changes nothing', async () => {
    const deck = await alice.api.create('Repeated');
    await alice.api.paste(deck.id, '4 Force of Will');
    await leftAlone(alice, deck.id, 45);
    const before = (await alice.api.deck(deck.id)).listChangedAt;

    await alice.api.set(deck.id, card('Force of Will'), { main: 4 });
    await alice.api.remove(deck.id, card('Null Rod'));
    expect((await alice.api.deck(deck.id)).listChangedAt).toBe(before);

    await alice.api.set(deck.id, card('Force of Will'), { main: 3 });
    expect((await alice.api.deck(deck.id)).listChangedAt).not.toBe(before);
  });

  it('takes none when nothing is unsaved, however long the deck is left', async () => {
    const saved = await alice.api.create('All saved');
    await alice.api.paste(saved.id, '4 Force of Will');
    await alice.api.save(saved.id);
    await leftAlone(alice, saved.id, 600);

    // Edited and put back: the list is the latest revision's again.
    const undone = await alice.api.create('Edited and undone');
    await alice.api.paste(undone.id, '4 Force of Will');
    await alice.api.save(undone.id);
    await alice.api.add(undone.id, { oracleId: card('Dandân') });
    await alice.api.remove(undone.id, card('Dandân'));
    await leftAlone(alice, undone.id, 600);

    // Never given a card.
    const empty = await alice.api.create('Empty');
    await leftAlone(alice, empty.id, 600);

    await worker.takeAutoRevisions();
    expect(await numbers(alice.api, saved.id)).toEqual(['r1 saved']);
    expect(await numbers(alice.api, undone.id)).toEqual(['r1 saved']);
    expect(await numbers(alice.api, empty.id)).toEqual([]);
  });

  it('makes one revision of an evening’s edits, not one per edit', async () => {
    const deck = await alice.api.create('An evening');
    await alice.api.paste(deck.id, '4 Force of Will');
    await alice.api.save(deck.id);
    // Twenty edits, the worker looking after each. Every edit is recent.
    for (let edit = 1; edit <= 20; edit += 1) {
      await alice.api.set(deck.id, card('Dandân'), { main: edit });
      await worker.takeAutoRevisions();
    }
    expect(await numbers(alice.api, deck.id)).toEqual(['r1 saved']);
    expect((await alice.api.deck(deck.id)).dirty).toBe(true);

    await leftAlone(alice, deck.id, 30);
    await worker.takeAutoRevisions();
    expect(await numbers(alice.api, deck.id)).toEqual(['r2 auto', 'r1 saved']);
    expect(listOf(await alice.api.revision(deck.id, 2))).toEqual([
      'main 20 Dandân',
      'main 4 Force of Will',
    ]);
  });

  it('starts the wait again with every edit', async () => {
    const deck = await alice.api.create('Clock restarts');
    await alice.api.paste(deck.id, '4 Force of Will');
    await leftAlone(alice, deck.id, 45);
    // An edit, just now.
    await alice.api.add(deck.id, { oracleId: card('Null Rod') });
    await worker.takeAutoRevisions();
    expect(await numbers(alice.api, deck.id)).toEqual([]);
    // Renaming the deck is not a change to its list: the wait goes on.
    await leftAlone(alice, deck.id, 45);
    await alice.api.call('PATCH', `/decks/${deck.id}`, { name: 'Clock keeps running' });
    await worker.takeAutoRevisions();
    expect(await numbers(alice.api, deck.id)).toEqual(['r1 auto']);
  });

  it('leaves a deleted deck alone', async () => {
    const deck = await alice.api.create('Deleted with changes');
    await alice.api.paste(deck.id, '4 Force of Will');
    await leftAlone(alice, deck.id, 45);
    await alice.api.call('DELETE', `/decks/${deck.id}`, undefined, 204);
    await worker.takeAutoRevisions();
    await alice.api.call('POST', `/decks/${deck.id}/undelete`);
    expect(await numbers(alice.api, deck.id)).toEqual([]);
    // Back, and still left alone: now it is saved.
    await leftAlone(alice, deck.id, 45);
    await worker.takeAutoRevisions();
    expect(await numbers(alice.api, deck.id)).toEqual(['r1 auto']);
  });

  it('works for every account, each one’s decks staying its own', async () => {
    const hers = await alice.api.create('Hers');
    await alice.api.paste(hers.id, '4 Force of Will');
    const his = await bob.api.create('His');
    await bob.api.paste(his.id, '3 Null Rod');
    await leftAlone(alice, hers.id, 31);
    await leftAlone(bob, his.id, 31);

    const swept = await worker.takeAutoRevisions();
    // The administrator, Alice and Bob.
    expect(swept).toEqual({ accounts: 3, revisions: 2, failed: 0 });
    expect(listOf(await alice.api.revision(hers.id, 1))).toEqual(['main 4 Force of Will']);
    expect(listOf(await bob.api.revision(his.id, 1))).toEqual(['main 3 Null Rod']);
    await bob.api.fails('GET', `/decks/${hers.id}/revisions`, undefined, 404);
    await alice.api.fails('GET', `/decks/${his.id}/revisions`, undefined, 404);
  });

  it('follows the setting an administrator changes, without a restart', async () => {
    const set = (value: unknown) =>
      admin.request('PUT', '/admin/settings/decks.auto_revision_idle_minutes', { value });
    const deck = await alice.api.create('Five minutes');
    await alice.api.paste(deck.id, '4 Force of Will');
    await leftAlone(alice, deck.id, 6);
    await worker.takeAutoRevisions();
    expect(await numbers(alice.api, deck.id)).toEqual([]);

    expect((await set(5)).statusCode).toBe(204);
    await worker.takeAutoRevisions();
    expect(await numbers(alice.api, deck.id)).toEqual(['r1 auto']);

    for (const invalid of [0, 1441, 2.5, '30']) {
      expect((await set(invalid)).statusCode, String(invalid)).toBe(400);
    }
    expect((await set(30)).statusCode).toBe(204);
  });

  it('carries on past an account it cannot work for', async () => {
    const deck = await alice.api.create('Past a failure');
    await alice.api.paste(deck.id, '4 Force of Will');
    await leftAlone(alice, deck.id, 31);
    const swept = await sweepAutoRevisions({
      db: t.db,
      accounts: () => Promise.resolve(['not-an-account-id', alice.id]),
      log: discardLogger(),
    });
    expect(swept).toEqual({ accounts: 2, revisions: 1, failed: 1 });
    expect(await numbers(alice.api, deck.id)).toEqual(['r1 auto']);
  });

  it('looks on its own, on a timer', async () => {
    const timed = await startWorker({
      databaseUrl: t.database.url,
      logger: discardLogger(),
      scryfall: noScryfall(),
      autoRevisionPollMs: 100,
    });
    try {
      const deck = await alice.api.create('Nobody asks');
      await alice.api.paste(deck.id, '4 Force of Will');
      await leftAlone(alice, deck.id, 31);
      const deadline = Date.now() + 10_000;
      while ((await numbers(alice.api, deck.id)).length === 0) {
        if (Date.now() > deadline) throw new Error('the worker never took the revision');
        await new Promise((resolve) => setTimeout(resolve, 50));
      }
      expect(await numbers(alice.api, deck.id)).toEqual(['r1 auto']);
    } finally {
      await timed.stop();
    }
  });
});
