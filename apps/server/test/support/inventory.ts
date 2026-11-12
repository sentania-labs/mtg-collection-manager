import { readFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import { expect } from 'vitest';
import type { Client } from './app.js';
import type { SampleCard } from './catalog.js';

/**
 * Shapes and helpers for the inventory and import tests. The shapes are what
 * the API returns, written out here and not imported from the server, so a
 * change to a response is a change to a test.
 */

export interface ErrorBody {
  error: { code: string; message: string; details?: unknown };
}

export interface Location {
  id: string;
  name: string;
  kind: string;
  parentId: string | null;
  path: string[];
  lots: number;
  cards: number;
}

export interface Lot {
  id: string;
  printing: {
    printingId: string;
    oracleId: string;
    name: string;
    set: { code: string; name: string };
    collectorNumber: string;
    lang: string;
    finishes: string[];
    withdrawn: boolean;
  };
  finish: string;
  condition: string;
  language: string;
  location: { id: string; name: string } | null;
  quantity: number;
  copies: number;
  unitPrice: string | null;
  value: string | null;
  lastImport: { id: string; number: number } | null;
  importedQuantity: number | null;
}

export interface Copy {
  id: string;
  lotId: string;
  label: string;
  note: string | null;
}

export interface LedgerEntry {
  id: string;
  delta: number;
  reason: string;
  import: { id: string; number: number | null } | null;
}

export interface CollectionCard {
  oracleId: string;
  name: string;
  typeLine: string;
  quantity: number;
  ownedTotal: number;
  value: string;
  lotCount: number;
  lots: Lot[];
}

export interface Collection {
  pricesAsOf: string | null;
  collection: { cards: number; distinctCards: number; printings: number; value: string };
  matched: {
    rows: number;
    cards: number;
    lots: number;
    copies: number;
    value: string;
    ownedInAll: number;
  };
  group: 'card' | 'printing';
  cards: CollectionCard[];
  lots: Lot[];
  hasMore: boolean;
}

export interface ImportSummary {
  lines: number;
  new: number;
  merge: number;
  unchanged: number;
  combined: number;
  needsPrinting: number;
  problem: number;
  cardsAdded: number;
  cardsRemoved: number;
  delta: number;
  lotsChanged: number;
  collectionBefore: number;
  collectionAfter: number;
  skipped?: number;
  printings?: number;
}

export interface Import {
  id: string;
  number: number | null;
  status: 'preview' | 'committed' | 'undone';
  format: string;
  filename: string | null;
  mode: 'add' | 'set';
  location: { id: string; name: string } | null;
  summary: ImportSummary;
  locations: { toCreate: string[]; created: { id: string; name: string }[]; removed: string[] };
  duplicateOf: { id: string; number: number } | null;
}

export interface ImportRow {
  line: number;
  text: string;
  file: {
    name: string;
    set: string;
    collectorNumber: string;
    quantity: string;
    finish: string;
    location: string;
  };
  destination: {
    id: string | null;
    name: string | null;
    fromFile: boolean;
    willCreate: boolean;
  } | null;
  status: 'new' | 'merge' | 'needs_printing' | 'problem';
  combinedInto: number | null;
  card: { oracleId: string; name: string } | null;
  printing: { printingId: string; set: { code: string }; collectorNumber: string } | null;
  finish: string | null;
  condition: string | null;
  language: string | null;
  quantity: number | null;
  issue: string | null;
  message: string | null;
  suggestion:
    | { kind: 'card'; oracleId: string; name: string }
    | { kind: 'finish'; finish: string }
    | { kind: 'condition'; condition: string }
    | { kind: 'language'; language: string }
    | null;
  fix: Record<string, string>;
  lotId: string | null;
  owned: number | null;
  effectiveQuantity: number | null;
  delta: number;
}

/** A collection export from test/fixtures/imports. */
export function importFixture(name: string): Promise<string> {
  return readFile(fileURLToPath(new URL(`../fixtures/imports/${name}`, import.meta.url)), 'utf8');
}

/** Finds printings in the catalog sample the way a test names them. */
export function printingFinder(cards: readonly SampleCard[]) {
  return (name: string, set: string, number: string): string => {
    const card = cards.find(
      (candidate) =>
        candidate.name === name && candidate.set === set && candidate.collector_number === number,
    );
    if (!card) throw new Error(`no ${name} (${set}) ${number} in the sample`);
    return card.id;
  };
}

/** One account's requests, each checked for the status a test expects. */
export class Api {
  constructor(readonly client: Client) {}

  async call<T>(
    method: 'GET' | 'POST' | 'PATCH' | 'DELETE',
    path: string,
    body?: unknown,
    status = 200,
  ): Promise<T> {
    const response = await this.client.request(method, path, body);
    expect(response.statusCode, `${method} ${path}: ${response.body}`).toBe(status);
    return (response.body === '' ? undefined : response.json<T>()) as T;
  }

  async fails(
    method: 'GET' | 'POST' | 'PATCH' | 'DELETE',
    path: string,
    body: unknown,
    status: number,
  ): Promise<ErrorBody['error']> {
    return (await this.call<ErrorBody>(method, path, body, status)).error;
  }

  async addLocation(name: string, more: Record<string, unknown> = {}): Promise<Location> {
    return (await this.call<{ location: Location }>('POST', '/locations', { name, ...more }, 201))
      .location;
  }

  async locations(): Promise<Location[]> {
    return (await this.call<{ locations: Location[] }>('GET', '/locations')).locations;
  }

  /** Adds cards. 201 when a lot was started, 200 when they joined one. */
  async add(body: Record<string, unknown>, status: 200 | 201 = 201): Promise<Lot> {
    return (await this.call<{ lot: Lot }>('POST', '/collection/lots', body, status)).lot;
  }

  async lot(id: string): Promise<Lot> {
    return (await this.call<{ lot: Lot }>('GET', `/collection/lots/${id}`)).lot;
  }

  async patchLot(id: string, body: Record<string, unknown>): Promise<Lot> {
    return (await this.call<{ lot: Lot }>('PATCH', `/collection/lots/${id}`, body)).lot;
  }

  async ledger(id: string): Promise<LedgerEntry[]> {
    return (await this.call<{ entries: LedgerEntry[] }>('GET', `/collection/lots/${id}/ledger`))
      .entries;
  }

  async collection(query = ''): Promise<Collection> {
    return this.call<Collection>('GET', `/collection${query === '' ? '' : `?${query}`}`);
  }

  async preview(body: Record<string, unknown>): Promise<Import> {
    return (await this.call<{ import: Import }>('POST', '/imports', body, 201)).import;
  }

  async import(id: string): Promise<Import> {
    return (await this.call<{ import: Import }>('GET', `/imports/${id}`)).import;
  }

  /** Every row of an import, across pages. */
  async rows(id: string, show = 'all'): Promise<ImportRow[]> {
    const rows: ImportRow[] = [];
    for (;;) {
      const page = await this.call<{ rows: ImportRow[]; hasMore: boolean }>(
        'GET',
        `/imports/${id}/rows?show=${show}&limit=500&offset=${rows.length}`,
      );
      rows.push(...page.rows);
      if (!page.hasMore) return rows;
    }
  }

  async fix(
    id: string,
    line: number,
    body: Record<string, unknown>,
  ): Promise<{ import: Import; row: ImportRow }> {
    return this.call('PATCH', `/imports/${id}/rows/${line}`, body);
  }

  async commit(id: string, body: Record<string, unknown> = {}): Promise<Import> {
    return (await this.call<{ import: Import }>('POST', `/imports/${id}/commit`, body)).import;
  }

  async undo(id: string): Promise<Import> {
    return (await this.call<{ import: Import }>('POST', `/imports/${id}/undo`)).import;
  }
}
