export interface User {
  id: string;
  username: string;
  role: 'admin' | 'user';
  disabled: boolean;
}

export interface SetupStatus {
  needsSetup: boolean;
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

export const api = {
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

  async getSetupStatus(): Promise<SetupStatus> {
    return request<SetupStatus>('/api/v1/auth/setup');
  },

  async setup(credentials: { username: string; password: string }): Promise<{ user: User }> {
    return request<{ user: User }>('/api/v1/auth/setup', {
      method: 'POST',
      body: JSON.stringify(credentials),
    });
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
};
