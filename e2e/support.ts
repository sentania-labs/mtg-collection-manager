import type { Page } from '@playwright/test';

export const SAMPLE_USER = {
  id: '018f1a23-4567-789a-bcde-f0123456789a',
  username: 'sentania',
  role: 'admin',
  disabled: false,
};

export const SAMPLE_CATALOG_STATUS = {
  dataAsOf: '2026-11-10T00:00:00Z',
  lastCheckedAt: '2026-11-10T12:00:00Z',
  syncing: false,
  sets: 780,
  cards: 74,
  printings: 113,
  attribution: {
    source: 'Scryfall',
    sourceUrl: 'https://scryfall.com',
    notice:
      'Card data, prices and images are provided by Scryfall. Arcana is not affiliated with or endorsed by Scryfall. Prices are an estimate and may be a day or more old.',
    fanContentNotice:
      'Arcana is unofficial Fan Content permitted under the Fan Content Policy. Not approved/endorsed by Wizards. Portions of the materials used are property of Wizards of the Coast. © Wizards of the Coast LLC.',
  },
};

export const SAMPLE_CARDS = [
  {
    oracleId: '956381ba-0000-0000-0000-000000000001',
    name: 'Force of Will',
    typeLine: 'Instant',
    manaCost: '{3}{U}{U}',
    cmc: 5,
    colors: ['U'],
    colorIdentity: ['U'],
    layout: 'normal',
    extra: false,
    printingCount: 4,
    printings: [
      {
        printingId: '956381ba-pr01-0000-0000-000000000001',
        oracleId: '956381ba-0000-0000-0000-000000000001',
        name: 'Force of Will',
        set: { code: 'ALL', name: 'Alliances' },
        collectorNumber: '28',
        lang: 'en',
        releasedAt: '1996-06-10',
        rarity: 'uncommon',
        finishes: ['nonfoil'],
        games: ['paper'],
        digital: false,
        promo: false,
        promoTypes: [],
        border: 'black',
        frame: '1993',
        frameEffects: [],
        fullArt: false,
        imageStatus: 'highres_scan',
        faces: [{ name: 'Force of Will', artist: 'Terese Nielsen', image: true }],
        prices: { usd: '68.50', usdFoil: null, usdEtched: null, asOf: '2026-11-10T00:00:00Z' },
        withdrawn: false,
        replacedBy: null,
      },
      {
        printingId: '956381ba-pr02-0000-0000-000000000002',
        oracleId: '956381ba-0000-0000-0000-000000000001',
        name: 'Force of Will',
        set: { code: 'EMA', name: 'Eternal Masters' },
        collectorNumber: '49',
        lang: 'en',
        releasedAt: '2016-06-10',
        rarity: 'mythic',
        finishes: ['nonfoil', 'foil'],
        games: ['paper'],
        digital: false,
        promo: false,
        promoTypes: [],
        border: 'black',
        frame: '2015',
        frameEffects: [],
        fullArt: false,
        imageStatus: 'highres_scan',
        faces: [{ name: 'Force of Will', artist: 'Matt Stewart', image: true }],
        prices: { usd: '74.20', usdFoil: '145.00', usdEtched: null, asOf: '2026-11-10T00:00:00Z' },
        withdrawn: false,
        replacedBy: null,
      },
    ],
  },
  {
    oracleId: 'dcb9c2a7-0000-0000-0000-000000000002',
    name: 'Solitude',
    typeLine: 'Creature — Elemental Incarnation',
    manaCost: '{3}{W}{W}',
    cmc: 5,
    colors: ['W'],
    colorIdentity: ['W'],
    layout: 'normal',
    extra: false,
    printingCount: 3,
    printings: [
      {
        printingId: 'dcb9c2a7-pr01-0000-0000-000000000001',
        oracleId: 'dcb9c2a7-0000-0000-0000-000000000002',
        name: 'Solitude',
        set: { code: 'MH2', name: 'Modern Horizons 2' },
        collectorNumber: '32',
        lang: 'en',
        releasedAt: '2021-06-18',
        rarity: 'mythic',
        finishes: ['nonfoil', 'foil'],
        games: ['paper'],
        digital: false,
        promo: false,
        promoTypes: [],
        border: 'black',
        frame: '2015',
        frameEffects: [],
        fullArt: false,
        imageStatus: 'highres_scan',
        faces: [{ name: 'Solitude', artist: 'Evan Cagle', image: true }],
        prices: { usd: '38.00', usdFoil: '48.50', usdEtched: null, asOf: '2026-11-10T00:00:00Z' },
        withdrawn: false,
        replacedBy: null,
      },
    ],
  },
];

export async function setupMockApi(page: Page, authed = true): Promise<void> {
  let isSignedIn = authed;

  await page.route('**/api/v1/**', async (route) => {
    const url = new URL(route.request().url());
    const path = url.pathname;
    const method = route.request().method();

    if (path === '/api/v1/auth/setup') {
      if (method === 'GET') {
        return route.fulfill({
          status: 200,
          contentType: 'application/json',
          body: JSON.stringify({ needsSetup: false }),
        });
      }
      return route.fulfill({
        status: 409,
        contentType: 'application/json',
        body: JSON.stringify({
          error: {
            code: 'already_configured',
            message: 'An administrator account already exists.',
          },
        }),
      });
    }

    if (path === '/api/v1/auth/login') {
      const data = JSON.parse(route.request().postData() || '{}') as Record<string, unknown>;
      if (data['username'] === 'sentania' && data['password'] === 'secret123') {
        isSignedIn = true;
        return route.fulfill({
          status: 200,
          contentType: 'application/json',
          body: JSON.stringify({ user: SAMPLE_USER }),
        });
      }
      return route.fulfill({
        status: 401,
        contentType: 'application/json',
        body: JSON.stringify({
          error: { code: 'invalid_credentials', message: 'Incorrect username or password.' },
        }),
      });
    }

    if (path === '/api/v1/auth/logout') {
      isSignedIn = false;
      return route.fulfill({ status: 204 });
    }

    if (path === '/api/v1/me') {
      if (isSignedIn) {
        return route.fulfill({
          status: 200,
          contentType: 'application/json',
          body: JSON.stringify({ user: SAMPLE_USER }),
        });
      }
      return route.fulfill({
        status: 401,
        contentType: 'application/json',
        body: JSON.stringify({
          error: { code: 'unauthenticated', message: 'Sign in to continue.' },
        }),
      });
    }

    if (path === '/api/v1/me/password') {
      return route.fulfill({ status: 204 });
    }

    if (path === '/api/v1/admin/settings') {
      return route.fulfill({
        status: 200,
        contentType: 'application/json',
        body: JSON.stringify({
          settings: [
            {
              key: 'session.lifetime_hours',
              description: 'How long a sign-in lasts.',
              value: 720,
              default: 720,
            },
            {
              key: 'log.level',
              description: 'Server log level.',
              value: 'info',
              default: 'info',
            },
          ],
        }),
      });
    }

    if (path.startsWith('/api/v1/admin/settings/')) {
      return route.fulfill({ status: 204 });
    }

    if (path === '/api/v1/catalog/status') {
      return route.fulfill({
        status: 200,
        contentType: 'application/json',
        body: JSON.stringify(SAMPLE_CATALOG_STATUS),
      });
    }

    if (path === '/api/v1/catalog/formats') {
      return route.fulfill({
        status: 200,
        contentType: 'application/json',
        body: JSON.stringify({
          formats: ['legacy', 'vintage', 'commander', 'modern', 'standard'],
        }),
      });
    }

    if (path === '/api/v1/catalog/cards') {
      const q = url.searchParams.get('q')?.toLowerCase() ?? '';
      const filtered = q
        ? SAMPLE_CARDS.filter((c) => c.name.toLowerCase().includes(q))
        : SAMPLE_CARDS;
      return route.fulfill({
        status: 200,
        contentType: 'application/json',
        body: JSON.stringify({ cards: filtered, hasMore: false, fuzzy: false }),
      });
    }

    if (path.startsWith('/api/v1/catalog/cards/')) {
      const oracleId = path.split('/')[5];
      const card = SAMPLE_CARDS.find((c) => c.oracleId === oracleId) ?? SAMPLE_CARDS[0];
      const oracleText =
        card?.name === 'Solitude'
          ? 'Flash\nLifelink\nWhen Solitude enters the battlefield, exile up to one other target creature.'
          : 'You may pay 1 life and exile a blue card from your hand rather than pay this spell’s mana cost.\nCounter target spell.';
      return route.fulfill({
        status: 200,
        contentType: 'application/json',
        body: JSON.stringify({
          card: {
            ...card,
            oracleText,
            faces: [],
            legalities: {
              legacy: 'legal',
              vintage: 'legal',
              commander: 'legal',
              modern: card?.name === 'Solitude' ? 'legal' : 'not_legal',
            },
            withdrawn: false,
          },
        }),
      });
    }

    if (path.includes('/image')) {
      // 1x1 transparent png
      const png = Buffer.from(
        'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNkYAAAAAYAAjCB0C8AAAAASUVORK5CYII=',
        'base64',
      );
      return route.fulfill({
        status: 200,
        contentType: 'image/png',
        body: png,
      });
    }

    return route.continue();
  });
}
