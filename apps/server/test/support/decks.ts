import { readFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import { expect } from 'vitest';
import type { Client } from './app.js';
import type { SampleCard } from './catalog.js';
import type { ErrorBody } from './inventory.js';

/**
 * Shapes and helpers for the deck and revision tests. The shapes are what
 * the API returns, written out here and not imported from the server, so a
 * change to a response is a change to a test.
 */

export interface PrintingRef {
  printingId: string;
  set: { code: string; name: string };
  collectorNumber: string;
  releasedAt: string;
  image: boolean;
  withdrawn: boolean;
}

export interface Revision {
  id: string;
  number: number;
  name: string | null;
  note: string | null;
  kind: 'saved' | 'auto' | 'restore';
  createdAt: string;
  mainCount: number;
  sideCount: number;
  parent: number | null;
  restoredFrom: number | null;
}

export interface RevisionView extends Revision {
  isHead: boolean;
  matchesCurrent: boolean;
}

export interface ZoneSummary {
  from: number;
  to: number;
  added: number;
  removed: number;
  printingChanges: number;
}

export interface ChangeWord {
  zone: 'main' | 'side';
  oracleId: string;
  name: string;
  kind: 'added' | 'removed' | 'changed' | 'printing';
  from: number;
  to: number;
  delta: number;
}

export interface ChangeSummary {
  identical: boolean;
  main: ZoneSummary;
  side: ZoneSummary;
  changes: ChangeWord[];
}

export interface DeckSummary {
  id: string;
  name: string;
  format: string;
  formatName: string;
  mainCount: number;
  sideCount: number;
  revisionCount: number;
  head: Revision | null;
  dirty: boolean;
  createdAt: string;
  updatedAt: string;
  listChangedAt: string;
}

export interface DeckCard {
  oracleId: string;
  name: string;
  typeLine: string;
  manaCost: string | null;
  cmc: number;
  colors: string[];
  layout: string;
  typeGroup: string;
  withdrawn: boolean;
  quantity: number;
  printing: PrintingRef | null;
  displayPrinting: PrintingRef | null;
  legality: string | null;
  unitPrice: string | null;
}

export interface WorkingCard extends DeckCard {
  owned: number;
  needed: number;
  missing: number;
  ownedLots: {
    printingId: string;
    set: { code: string; name: string };
    collectorNumber: string;
    finish: string;
    quantity: number;
  }[];
  change: { kind: 'added' | 'changed' | 'printing'; delta: number } | null;
}

export interface Legality {
  format: string;
  checked: 'deck' | 'cards' | 'none';
  legal: boolean | null;
  problems: { code: string; message: string; oracleId: string | null }[];
}

export interface Deck extends DeckSummary {
  changes: ChangeSummary | null;
  main: WorkingCard[];
  side: WorkingCard[];
  legality: Legality;
  ownership: {
    needed: number;
    owned: number;
    missing: { oracleId: string; name: string; quantity: number }[];
  };
  value: string | null;
  pricesAsOf: string | null;
}

export interface RevisionDetail {
  deck: DeckSummary;
  revision: RevisionView;
  older: number | null;
  newer: number | null;
  changes: ChangeSummary | null;
  main: DeckCard[];
  side: DeckCard[];
  legality: Legality;
}

export interface RevisionList {
  deck: DeckSummary;
  current: {
    dirty: boolean;
    mainCount: number;
    sideCount: number;
    listChangedAt: string;
    changes: ChangeSummary | null;
  };
  revisions: (RevisionView & { changes: ChangeSummary | null })[];
  hasMore: boolean;
}

export interface CompareRow {
  oracleId: string;
  name: string;
  typeLine: string;
  typeGroup: string;
  from: number;
  to: number;
  delta: number;
  kind: 'same' | 'added' | 'removed' | 'changed' | 'printing';
  printingChanged: boolean;
  fromPrinting: PrintingRef | null;
  toPrinting: PrintingRef | null;
  displayPrinting: PrintingRef | null;
}

export interface Comparison {
  deck: DeckSummary;
  from: {
    ref: number | 'current';
    revision: Revision | null;
    at: string;
    mainCount: number;
    sideCount: number;
  };
  to: Comparison['from'];
  direction: 'forward' | 'reversed' | 'same';
  identical: boolean;
  summary: { main: ZoneSummary; side: ZoneSummary };
  main: CompareRow[];
  side: CompareRow[];
}

export interface ImportResult {
  deck: Deck;
  imported: { cards: number; lines: number };
  unrecognised: { line: number; text: string; message: string }[];
  ignored: number;
  autoSaved: Revision | null;
}

/** A deck list from test/fixtures/decks. */
export function deckFixture(name: string): Promise<string> {
  return readFile(fileURLToPath(new URL(`../fixtures/decks/${name}`, import.meta.url)), 'utf8');
}

/** Finds cards in the catalog sample by name. */
export function cardFinder(cards: readonly SampleCard[]) {
  return (name: string): string => {
    const card = cards.find(
      (candidate) => candidate.name === name && candidate.oracle_id !== undefined,
    );
    if (card?.oracle_id === undefined) throw new Error(`no ${name} in the sample`);
    return card.oracle_id;
  };
}

type Method = 'GET' | 'POST' | 'PUT' | 'PATCH' | 'DELETE';

/** One account's deck requests, each checked for the status a test expects. */
export class DeckApi {
  constructor(readonly client: Client) {}

  async call<T>(method: Method, path: string, body?: unknown, status = 200): Promise<T> {
    const response = await this.client.request(method, path, body);
    expect(response.statusCode, `${method} ${path}: ${response.body}`).toBe(status);
    return (response.body === '' ? undefined : response.json<T>()) as T;
  }

  async fails(
    method: Method,
    path: string,
    body: unknown,
    status: number,
  ): Promise<ErrorBody['error']> {
    return (await this.call<ErrorBody>(method, path, body, status)).error;
  }

  async create(name: string, format?: string): Promise<Deck> {
    return (
      await this.call<{ deck: Deck }>(
        'POST',
        '/decks',
        format === undefined ? { name } : { name, format },
        201,
      )
    ).deck;
  }

  async list(): Promise<DeckSummary[]> {
    return (await this.call<{ decks: DeckSummary[] }>('GET', '/decks')).decks;
  }

  async deck(id: string): Promise<Deck> {
    return (await this.call<{ deck: Deck }>('GET', `/decks/${id}`)).deck;
  }

  async add(id: string, body: Record<string, unknown>): Promise<Deck> {
    return (await this.call<{ deck: Deck }>('POST', `/decks/${id}/cards`, body)).deck;
  }

  async set(id: string, oracleId: string, body: Record<string, unknown>): Promise<Deck> {
    return (await this.call<{ deck: Deck }>('PATCH', `/decks/${id}/cards/${oracleId}`, body)).deck;
  }

  async remove(id: string, oracleId: string): Promise<Deck> {
    return (await this.call<{ deck: Deck }>('DELETE', `/decks/${id}/cards/${oracleId}`)).deck;
  }

  async paste(id: string, text: string, mode: 'add' | 'replace' = 'add'): Promise<ImportResult> {
    return this.call<ImportResult>('POST', `/decks/${id}/import`, { text, mode });
  }

  async exportText(id: string, revision?: number): Promise<string> {
    const query = revision === undefined ? '' : `?revision=${revision}`;
    return (await this.call<{ text: string }>('GET', `/decks/${id}/export${query}`)).text;
  }

  async save(id: string, body: Record<string, unknown> = {}): Promise<Revision> {
    return (
      await this.call<{ deck: Deck; revision: Revision }>(
        'POST',
        `/decks/${id}/revisions`,
        body,
        201,
      )
    ).revision;
  }

  async history(id: string, query = ''): Promise<RevisionList> {
    return this.call<RevisionList>('GET', `/decks/${id}/revisions${query}`);
  }

  async revision(id: string, number: number): Promise<RevisionDetail> {
    return this.call<RevisionDetail>('GET', `/decks/${id}/revisions/${number}`);
  }

  async restore(
    id: string,
    number: number,
  ): Promise<{ deck: Deck; revision: Revision; autoSaved: Revision | null }> {
    return this.call('POST', `/decks/${id}/revisions/${number}/restore`);
  }

  async compare(id: string, from: number | 'current', to: number | 'current'): Promise<Comparison> {
    return this.call<Comparison>('GET', `/decks/${id}/compare?from=${from}&to=${to}`);
  }
}

/** A list in a form that compares: one line per card per zone, sorted. */
export function listOf(deck: { main: DeckCard[]; side: DeckCard[] }): string[] {
  const line = (zone: string) => (card: DeckCard) =>
    `${zone} ${card.quantity} ${card.name}${
      card.printing ? ` (${card.printing.set.code}) ${card.printing.collectorNumber}` : ''
    }`;
  return [...deck.main.map(line('main')), ...deck.side.map(line('side'))].sort();
}
