export interface User {
  id: string;
  username: string;
  role: 'admin' | 'user';
  disabled: boolean;
  emailVerified: boolean;
}

export interface CatalogStatus {
  dataAsOf: string | null;
  lastCheckedAt: string | null;
  syncing: boolean;
  sets: number;
  cards: number;
  printings: number;
  attribution: {
    source: string;
    sourceUrl: string;
    notice: string;
    fanContentNotice: string;
  };
}

export interface Printing {
  printingId: string;
  oracleId: string;
  name: string;
  set: { code: string; name: string };
  collectorNumber: string;
  lang: string;
  releasedAt: string;
  rarity: string;
  finishes: string[];
  games: string[];
  digital: boolean;
  promo: boolean;
  promoTypes: string[];
  border: string;
  frame: string;
  frameEffects: string[];
  fullArt: boolean;
  imageStatus: string;
  faces: Array<{ name: string; artist: string | null; image: boolean }>;
  prices: {
    usd: string | null;
    usdFoil: string | null;
    usdEtched: string | null;
    asOf: string | null;
  };
  withdrawn: boolean;
  replacedBy: string | null;
}

export interface CardSummary {
  oracleId: string;
  name: string;
  typeLine: string;
  manaCost: string | null;
  cmc: number;
  colors: string[];
  colorIdentity: string[];
  layout: string;
  extra: boolean;
  printingCount: number;
  printings?: Printing[];
}

export interface CardDetail extends CardSummary {
  oracleText: string | null;
  faces: Array<{
    name: string;
    manaCost: string | null;
    typeLine: string | null;
    oracleText: string | null;
    power: string | null;
    toughness: string | null;
    loyalty: string | null;
    defense: string | null;
  }>;
  legalities: Record<string, string>;
  withdrawn: boolean;
}

export interface SettingItem {
  key: string;
  description: string;
  value: unknown;
  default: unknown;
}

export interface LocationItem {
  id: string;
  name: string;
  kind: 'binder' | 'box' | 'deck_box' | 'other';
  parentId: string | null;
  path: string[];
  lots: number;
  cards: number;
  createdAt: string;
  updatedAt: string;
}

export interface CollectionLot {
  id: string;
  printing: {
    printingId: string;
    oracleId: string;
    name: string;
    set: { code: string; name: string };
    collectorNumber: string;
    lang: string;
    releasedAt: string;
    rarity: string;
    finishes: string[];
    withdrawn: boolean;
  };
  finish: 'nonfoil' | 'foil' | 'etched';
  condition: 'NM' | 'LP' | 'MP' | 'HP' | 'DMG';
  language: string;
  location: { id: string; name: string } | null;
  quantity: number;
  copies: number;
  unitPrice: string | null;
  value: string | null;
  lastImport: { id: string; number: number } | null;
  importedQuantity: number | null;
  createdAt: string;
  updatedAt: string;
}

export interface CollectionCard {
  oracleId: string;
  name: string;
  typeLine: string;
  manaCost: string | null;
  cmc: number;
  colors: string[];
  quantity: number;
  ownedTotal: number;
  value: string;
  lotCount: number;
  lots: CollectionLot[];
}

export interface CollectionTotals {
  cards: number;
  distinctCards: number;
  printings: number;
  value: string;
}

export interface CollectionMatched {
  rows: number;
  cards: number;
  lots: number;
  copies: number;
  value: string;
  ownedInAll: number;
}

export interface CollectionResponse {
  pricesAsOf: string | null;
  collection: CollectionTotals;
  matched: CollectionMatched;
  group: 'card' | 'printing';
  cards: CollectionCard[];
  lots: CollectionLot[];
  hasMore: boolean;
}

export interface CollectionSet {
  code: string;
  name: string;
  cards: number;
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

export interface ImportItem {
  id: string;
  number: number | null;
  status: 'preview' | 'committed' | 'undone';
  format: 'manabox_csv' | 'moxfield_csv' | 'archidekt_csv' | 'plain_list';
  filename: string | null;
  mode: 'add' | 'set';
  location: { id: string; name: string } | null;
  summary: ImportSummary;
  /** Locations the file's own lines named that you did not have. */
  locations: {
    toCreate: string[];
    created: { id: string; name: string }[];
  };
  duplicateOf: { id: string; number: number; committedAt: string } | null;
  createdAt: string;
  committedAt: string | null;
  undoneAt: string | null;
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
    condition: string;
    language: string;
    location: string;
  };
  /** Where the line's cards go; null for a line that is skipped. A null name is nowhere in particular. */
  destination: {
    id: string | null;
    name: string | null;
    fromFile: boolean;
    willCreate: boolean;
  } | null;
  status: 'new' | 'merge' | 'unchanged' | 'combined' | 'needs_printing' | 'problem';
  combinedInto: number | null;
  card: { oracleId: string; name: string } | null;
  printing: {
    printingId: string;
    set: { code: string; name: string };
    collectorNumber: string;
    lang: string;
    releasedAt: string;
    finishes: string[];
  } | null;
  finish: 'nonfoil' | 'foil' | 'etched' | null;
  condition: 'NM' | 'LP' | 'MP' | 'HP' | 'DMG' | null;
  language: string | null;
  quantity: number | null;
  issue: string | null;
  message: string | null;
  suggestion:
    | { kind: 'card'; oracleId: string; name: string }
    | { kind: 'finish'; finish: 'nonfoil' | 'foil' | 'etched' }
    | { kind: 'condition'; condition: 'NM' | 'LP' | 'MP' | 'HP' | 'DMG' }
    | { kind: 'language'; language: string }
    | null;
  fix: {
    oracleId?: string;
    printingId?: string;
    finish?: 'nonfoil' | 'foil' | 'etched';
    condition?: 'NM' | 'LP' | 'MP' | 'HP' | 'DMG';
    language?: string;
  };
  lotId: string | null;
  owned: number | null;
  effectiveQuantity: number | null;
  delta: number;
}

interface ApiErrorPayload {
  error?: {
    code?: string;
    message?: string;
  };
}

export class ApiError extends Error {
  constructor(
    public readonly statusCode: number,
    public readonly code: string,
    message: string,
    public readonly retryAfterSeconds?: number,
  ) {
    super(message);
    this.name = 'ApiError';
  }
}

async function request<T>(path: string, options: RequestInit = {}): Promise<T> {
  const headers = new Headers(options.headers);
  if (options.body && typeof options.body === 'string' && !headers.has('content-type')) {
    headers.set('content-type', 'application/json');
  }

  const res = await fetch(path, { credentials: 'same-origin', ...options, headers });
  if (res.status === 204) {
    return null as T;
  }

  const rawJson: unknown = await res.json().catch(() => null);

  if (!res.ok) {
    const payload = rawJson as ApiErrorPayload | null;
    const err = payload?.error;
    const retryAfter = res.headers.get('retry-after');
    const retrySec = retryAfter ? Number(retryAfter) : undefined;
    throw new ApiError(
      res.status,
      err?.code ?? 'unknown_error',
      err?.message ?? `Request failed with status ${res.status}`,
      retrySec,
    );
  }

  return rawJson as T;
}

export interface SmtpSettings {
  host: string;
  port: number;
  security: 'tls' | 'starttls' | 'none';
  username: string;
  password?: string | undefined;
  from: string;
  baseUrl: string;
  tested?: boolean;
  passwordSet?: boolean;
}
export interface AuditEvent {
  id: string;
  occurredAt: string;
  action: string;
  actorId: string;
  targetType: string | null;
  targetId: string | null;
  detail: unknown;
}
export const api = {
  registration: () =>
    request<{ enabled: boolean; verificationRequired: boolean; mailConfigured: boolean }>(
      '/api/v1/auth/registration',
    ),
  register: (email: string, password: string) =>
    request<{ ok: boolean; verificationRequired: boolean }>('/api/v1/auth/register', {
      method: 'POST',
      body: JSON.stringify({ email, password }),
    }),
  requestLink: (email: string, purpose: 'verify' | 'reset') =>
    request('/api/v1/auth/request-link', {
      method: 'POST',
      body: JSON.stringify({ email, purpose }),
    }),
  consumeLink: (token: string, purpose: 'verify' | 'reset', password?: string) =>
    request('/api/v1/auth/consume-link', {
      method: 'POST',
      body: JSON.stringify({ token, purpose, password }),
    }),
  listUsers: () => request<{ users: User[] }>('/api/v1/admin/users'),
  createUser: (username: string, password: string, role: 'admin' | 'user') =>
    request('/api/v1/admin/users', {
      method: 'POST',
      body: JSON.stringify({ username, password, role }),
    }),
  updateUser: (id: string, body: { role?: 'admin' | 'user'; disabled?: boolean }) =>
    request(`/api/v1/admin/users/${id}`, { method: 'PATCH', body: JSON.stringify(body) }),
  resetUserPassword: (id: string, password: string) =>
    request(`/api/v1/admin/users/${id}/password`, {
      method: 'POST',
      body: JSON.stringify({ password }),
    }),
  sendUserReset: (id: string) =>
    request(`/api/v1/admin/users/${id}/send-password-reset`, { method: 'POST' }),
  markUserVerified: (id: string) => request(`/api/v1/admin/users/${id}/verify`, { method: 'POST' }),
  resendVerification: (id: string) =>
    request(`/api/v1/admin/users/${id}/resend-verification`, { method: 'POST' }),
  getSmtp: () => request<{ smtp: SmtpSettings | null }>('/api/v1/admin/smtp'),
  saveSmtp: (smtp: SmtpSettings) =>
    request('/api/v1/admin/smtp', { method: 'PUT', body: JSON.stringify(smtp) }),
  testSmtp: (to: string) =>
    request('/api/v1/admin/smtp/test', { method: 'POST', body: JSON.stringify({ to }) }),
  getAudit: (
    params: {
      before?: string | undefined;
      actorId?: string | undefined;
      action?: string | undefined;
    } = {},
  ) => {
    const query = new URLSearchParams({ limit: '21' });
    if (params.before) query.set('before', params.before);
    if (params.actorId) query.set('actorId', params.actorId);
    if (params.action) query.set('action', params.action);
    return request<{ events: AuditEvent[] }>(`/api/v1/admin/audit-events?${query.toString()}`);
  },
  async getMe(): Promise<{ user: User } | null> {
    try {
      return await request<{ user: User }>('/api/v1/me');
    } catch (e) {
      if (e instanceof ApiError && e.statusCode === 401) {
        return null;
      }
      throw e;
    }
  },

  async login(credentials: { username: string; password: string }): Promise<{ user: User }> {
    return request<{ user: User }>('/api/v1/auth/login', {
      method: 'POST',
      body: JSON.stringify(credentials),
    });
  },

  async logout(): Promise<void> {
    await request<null>('/api/v1/auth/logout', { method: 'POST' });
  },

  async changePassword(currentPassword: string, newPassword: string): Promise<void> {
    await request<null>('/api/v1/me/password', {
      method: 'POST',
      body: JSON.stringify({ currentPassword, newPassword }),
    });
  },

  async getCatalogStatus(): Promise<CatalogStatus> {
    return request<CatalogStatus>('/api/v1/catalog/status');
  },

  async getFormats(): Promise<string[]> {
    const res = await request<{ formats: string[] }>('/api/v1/catalog/formats');
    return res.formats;
  },

  async searchCards(
    params: {
      q?: string | undefined;
      format?: string | undefined;
      extras?: boolean | undefined;
      limit?: number | undefined;
      offset?: number | undefined;
      include?: 'printings' | undefined;
    },
    options?: { signal?: AbortSignal },
  ): Promise<{ cards: CardSummary[]; hasMore: boolean; fuzzy: boolean }> {
    const sp = new URLSearchParams();
    if (params.q) sp.set('q', params.q);
    if (params.format) sp.set('format', params.format);
    if (params.extras !== undefined) sp.set('extras', String(params.extras));
    if (params.include) sp.set('include', params.include);
    if (params.limit) sp.set('limit', String(params.limit));
    if (params.offset !== undefined) sp.set('offset', String(params.offset));

    return request<{ cards: CardSummary[]; hasMore: boolean; fuzzy: boolean }>(
      `/api/v1/catalog/cards?${sp.toString()}`,
      options,
    );
  },

  async getCard(
    oracleId: string,
    options?: { signal?: AbortSignal },
  ): Promise<{ card: CardDetail }> {
    return request<{ card: CardDetail }>(`/api/v1/catalog/cards/${oracleId}`, options);
  },

  async getPrintings(oracleId: string): Promise<{ printings: Printing[] }> {
    return request<{ printings: Printing[] }>(`/api/v1/catalog/cards/${oracleId}/printings`);
  },

  async getAdminSettings(): Promise<SettingItem[]> {
    const res = await request<{ settings: SettingItem[] }>('/api/v1/admin/settings');
    return res.settings;
  },

  async updateAdminSetting(key: string, value: unknown): Promise<void> {
    await request<null>(`/api/v1/admin/settings/${key}`, {
      method: 'PUT',
      body: JSON.stringify({ value }),
    });
  },

  async getCollection(
    params: {
      q?: string | undefined;
      set?: string | undefined;
      colors?: string | undefined;
      finish?: string | undefined;
      condition?: string | undefined;
      language?: string | undefined;
      location?: string | undefined;
      import?: string | undefined;
      card?: string | undefined;
      group?: 'card' | 'printing' | undefined;
      sort?: string | undefined;
      dir?: 'asc' | 'desc' | undefined;
      limit?: number | undefined;
      offset?: number | undefined;
    },
    options?: { signal?: AbortSignal },
  ): Promise<CollectionResponse> {
    const sp = new URLSearchParams();
    if (params.q) sp.set('q', params.q);
    if (params.set) sp.set('set', params.set);
    if (params.colors) sp.set('colors', params.colors);
    if (params.finish) sp.set('finish', params.finish);
    if (params.condition) sp.set('condition', params.condition);
    if (params.language) sp.set('language', params.language);
    if (params.location) sp.set('location', params.location);
    if (params.import) sp.set('import', params.import);
    if (params.card) sp.set('card', params.card);
    if (params.group) sp.set('group', params.group);
    if (params.sort) sp.set('sort', params.sort);
    if (params.dir) sp.set('dir', params.dir);
    if (params.limit !== undefined) sp.set('limit', String(params.limit));
    if (params.offset !== undefined) sp.set('offset', String(params.offset));

    return request<CollectionResponse>(`/api/v1/collection?${sp.toString()}`, options);
  },

  async getCollectionSets(): Promise<CollectionSet[]> {
    const res = await request<{ sets: CollectionSet[] }>('/api/v1/collection/sets');
    return res.sets;
  },

  async addCollectionLot(body: {
    printingId: string;
    finish: 'nonfoil' | 'foil' | 'etched';
    condition?: 'NM' | 'LP' | 'MP' | 'HP' | 'DMG';
    language?: string;
    locationId?: string | null;
    quantity?: number;
  }): Promise<{ lot: CollectionLot }> {
    return request<{ lot: CollectionLot }>('/api/v1/collection/lots', {
      method: 'POST',
      body: JSON.stringify(body),
    });
  },

  async updateCollectionLot(
    id: string,
    body: {
      quantity?: number;
      finish?: 'nonfoil' | 'foil' | 'etched';
      condition?: 'NM' | 'LP' | 'MP' | 'HP' | 'DMG';
      language?: string;
      locationId?: string | null;
    },
  ): Promise<{ lot: CollectionLot }> {
    return request<{ lot: CollectionLot }>(`/api/v1/collection/lots/${id}`, {
      method: 'PATCH',
      body: JSON.stringify(body),
    });
  },

  async getLocations(): Promise<LocationItem[]> {
    const res = await request<{ locations: LocationItem[] }>('/api/v1/locations');
    return res.locations;
  },

  async createLocation(body: {
    name: string;
    kind?: 'binder' | 'box' | 'deck_box' | 'other';
    parentId?: string | null;
  }): Promise<{ location: LocationItem }> {
    return request<{ location: LocationItem }>('/api/v1/locations', {
      method: 'POST',
      body: JSON.stringify(body),
    });
  },

  async updateLocation(
    id: string,
    body: {
      name?: string;
      kind?: 'binder' | 'box' | 'deck_box' | 'other';
      parentId?: string | null;
    },
  ): Promise<{ location: LocationItem }> {
    return request<{ location: LocationItem }>(`/api/v1/locations/${id}`, {
      method: 'PATCH',
      body: JSON.stringify(body),
    });
  },

  async deleteLocation(id: string, moveLotsTo?: string): Promise<void> {
    const sp = new URLSearchParams();
    if (moveLotsTo) sp.set('moveLotsTo', moveLotsTo);
    const qs = sp.toString() ? `?${sp.toString()}` : '';
    await request<null>(`/api/v1/locations/${id}${qs}`, { method: 'DELETE' });
  },

  async listImports(params?: {
    previews?: boolean | undefined;
    limit?: number | undefined;
  }): Promise<ImportItem[]> {
    const sp = new URLSearchParams();
    if (params?.previews !== undefined) sp.set('previews', String(params.previews));
    if (params?.limit !== undefined) sp.set('limit', String(params.limit));
    const qs = sp.toString() ? `?${sp.toString()}` : '';
    const res = await request<{ imports: ImportItem[] }>(`/api/v1/imports${qs}`);
    return res.imports;
  },

  async previewImport(body: {
    text: string;
    format?: string | undefined;
    filename?: string | null | undefined;
    mode?: 'add' | 'set' | undefined;
    locationId?: string | null | undefined;
  }): Promise<{ import: ImportItem }> {
    return request<{ import: ImportItem }>('/api/v1/imports', {
      method: 'POST',
      body: JSON.stringify(body),
    });
  },

  async getImport(id: string): Promise<{ import: ImportItem }> {
    return request<{ import: ImportItem }>(`/api/v1/imports/${id}`);
  },

  async updateImport(
    id: string,
    body: {
      mode?: 'add' | 'set' | undefined;
      locationId?: string | null | undefined;
    },
  ): Promise<{ import: ImportItem }> {
    return request<{ import: ImportItem }>(`/api/v1/imports/${id}`, {
      method: 'PATCH',
      body: JSON.stringify(body),
    });
  },

  async discardImport(id: string): Promise<void> {
    await request<null>(`/api/v1/imports/${id}`, { method: 'DELETE' });
  },

  async listImportRows(
    id: string,
    params?: {
      show?: 'all' | 'ready' | 'attention' | 'combined' | undefined;
      limit?: number | undefined;
      offset?: number | undefined;
    },
  ): Promise<{ rows: ImportRow[]; hasMore: boolean }> {
    const sp = new URLSearchParams();
    if (params?.show) sp.set('show', params.show);
    if (params?.limit !== undefined) sp.set('limit', String(params.limit));
    if (params?.offset !== undefined) sp.set('offset', String(params.offset));
    const qs = sp.toString() ? `?${sp.toString()}` : '';
    return request<{ rows: ImportRow[]; hasMore: boolean }>(`/api/v1/imports/${id}/rows${qs}`);
  },

  async fixImportRow(
    id: string,
    line: number,
    body: {
      oracleId?: string | null;
      printingId?: string | null;
      finish?: 'nonfoil' | 'foil' | 'etched' | null;
      condition?: 'NM' | 'LP' | 'MP' | 'HP' | 'DMG' | null;
      language?: string | null;
    },
  ): Promise<{ import: ImportItem; row: ImportRow }> {
    return request<{ import: ImportItem; row: ImportRow }>(`/api/v1/imports/${id}/rows/${line}`, {
      method: 'PATCH',
      body: JSON.stringify(body),
    });
  },

  async getRowPrintings(id: string, line: number): Promise<Printing[]> {
    const res = await request<{ printings: Printing[] }>(
      `/api/v1/imports/${id}/rows/${line}/printings`,
    );
    return res.printings;
  },

  async commitImport(
    id: string,
    body?: { confirmDuplicate?: boolean },
  ): Promise<{ import: ImportItem }> {
    return request<{ import: ImportItem }>(`/api/v1/imports/${id}/commit`, {
      method: 'POST',
      body: JSON.stringify(body ?? {}),
    });
  },

  async undoImport(id: string): Promise<{ import: ImportItem }> {
    return request<{ import: ImportItem }>(`/api/v1/imports/${id}/undo`, {
      method: 'POST',
    });
  },
};
