import type { Page } from '@playwright/test';

export const SAMPLE_USER = {
  id: '018f1a23-4567-789a-bcde-f0123456789a',
  username: 'sentania',
  role: 'user',
  disabled: false,
  emailVerified: false,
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
  let fixedRow3: Record<string, unknown> | null = null;
  let lastPreviewWasDuplicate = false;
  const lotEdits = new Map<string, { quantity?: number; locationId?: string | null }>();
  const locationNames: Record<string, string> = {
    '018f1a23-loc1-789a-bcde-f0123456789a': 'Legacy binder',
    '018f1a23-loc2-789a-bcde-f0123456789a': 'Bant deck box',
  };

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
          error: {
            code: 'invalid_credentials',
            message:
              'Incorrect details, or your email address is not confirmed yet. Check your email or resend the confirmation.',
          },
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

    if (path.endsWith('/printings')) {
      const oracleId = path.split('/')[5];
      const card = SAMPLE_CARDS.find((c) => c.oracleId === oracleId) ?? SAMPLE_CARDS[0];
      return route.fulfill({
        status: 200,
        contentType: 'application/json',
        body: JSON.stringify({ printings: card?.printings ?? [] }),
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

    if (path === '/api/v1/locations') {
      return route.fulfill({
        status: 200,
        contentType: 'application/json',
        body: JSON.stringify({
          locations: [
            {
              id: '018f1a23-loc1-789a-bcde-f0123456789a',
              name: 'Legacy binder',
              kind: 'binder',
              parentId: null,
              path: ['Legacy binder'],
              lots: 4,
              cards: 4,
              createdAt: '2026-01-01T00:00:00Z',
              updatedAt: '2026-01-01T00:00:00Z',
            },
            {
              id: '018f1a23-loc2-789a-bcde-f0123456789a',
              name: 'Bant deck box',
              kind: 'deck_box',
              parentId: null,
              path: ['Bant deck box'],
              lots: 4,
              cards: 4,
              createdAt: '2026-01-01T00:00:00Z',
              updatedAt: '2026-01-01T00:00:00Z',
            },
          ],
        }),
      });
    }

    if (path === '/api/v1/collection/sets') {
      return route.fulfill({
        status: 200,
        contentType: 'application/json',
        body: JSON.stringify({
          sets: [
            { code: 'ALL', name: 'Alliances', cards: 2 },
            { code: 'EMA', name: 'Eternal Masters', cards: 1 },
            { code: 'MH2', name: 'Modern Horizons 2', cards: 4 },
          ],
        }),
      });
    }

    if (path === '/api/v1/collection') {
      const q = url.searchParams.get('q')?.toLowerCase() ?? '';
      const grp = url.searchParams.get('group') ?? 'card';

      const fowCard = SAMPLE_CARDS[0];
      const fowPr0 = fowCard?.printings[0];
      const fowPr1 = fowCard?.printings[1];
      if (!fowCard || !fowPr0 || !fowPr1) {
        throw new Error('SAMPLE_CARDS fixture missing required printings');
      }

      const fowLots = [
        {
          id: '018f1a23-lot1-789a-bcde-f0123456789a',
          printing: fowPr0,
          finish: 'nonfoil' as const,
          condition: 'NM' as const,
          language: 'en',
          location: { id: '018f1a23-loc1-789a-bcde-f0123456789a', name: 'Legacy binder' },
          quantity: 2,
          copies: 0,
          unitPrice: '68.50',
          value: '137.00',
          lastImport: null,
          importedQuantity: null,
          createdAt: '2026-01-01T00:00:00Z',
          updatedAt: '2026-01-01T00:00:00Z',
        },
        {
          id: '018f1a23-lot2-789a-bcde-f0123456789a',
          printing: fowPr1,
          finish: 'foil' as const,
          condition: 'NM' as const,
          language: 'en',
          location: { id: '018f1a23-loc2-789a-bcde-f0123456789a', name: 'Bant deck box' },
          quantity: 1,
          copies: 0,
          unitPrice: '145.00',
          value: '145.00',
          lastImport: null,
          importedQuantity: null,
          createdAt: '2026-01-01T00:00:00Z',
          updatedAt: '2026-01-01T00:00:00Z',
        },
      ];

      const solitudeLots = [
        {
          id: '018f1a23-lot3-789a-bcde-f0123456789a',
          printing: {
            printingId: 'dcb9c2a7-pr01-0000-0000-000000000002',
            oracleId: 'dcb9c2a7-0000-0000-0000-000000000002',
            name: 'Solitude',
            set: { code: 'MH2', name: 'Modern Horizons 2' },
            collectorNumber: '32',
            lang: 'en',
            releasedAt: '2021-06-18',
            rarity: 'mythic',
            finishes: ['nonfoil'],
            withdrawn: false,
          },
          finish: 'nonfoil',
          condition: 'NM',
          language: 'en',
          location: { id: '018f1a23-loc2-789a-bcde-f0123456789a', name: 'Bant deck box' },
          quantity: 4,
          copies: 0,
          unitPrice: '38.00',
          value: '152.00',
          lastImport: null,
          importedQuantity: null,
          createdAt: '2026-01-01T00:00:00Z',
          updatedAt: '2026-01-01T00:00:00Z',
        },
      ];

      const applyEdits = <L extends { id: string; quantity: number; location: unknown }>(
        lots: L[],
      ): L[] =>
        lots
          .map((l) => {
            const edit = lotEdits.get(l.id);
            if (!edit) return l;
            return {
              ...l,
              quantity: edit.quantity ?? l.quantity,
              location:
                edit.locationId === undefined
                  ? l.location
                  : edit.locationId
                    ? { id: edit.locationId, name: locationNames[edit.locationId] ?? 'Other' }
                    : null,
            };
          })
          .filter((l) => l.quantity > 0);
      const editedFowLots = applyEdits(fowLots);
      const editedSolitudeLots = applyEdits(solitudeLots);
      const sumQty = (lots: { quantity: number }[]) => lots.reduce((a, l) => a + l.quantity, 0);

      const allCollectionCards = [
        {
          oracleId: '956381ba-0000-0000-0000-000000000001',
          name: 'Force of Will',
          typeLine: 'Instant',
          manaCost: '{3}{U}{U}',
          cmc: 5,
          colors: ['U'],
          quantity: sumQty(editedFowLots),
          ownedTotal: sumQty(editedFowLots),
          value: '282.00',
          lotCount: editedFowLots.length,
          lots: editedFowLots,
        },
        {
          oracleId: 'dcb9c2a7-0000-0000-0000-000000000002',
          name: 'Solitude',
          typeLine: 'Creature — Elemental Incarnation',
          manaCost: '{3}{W}{W}',
          cmc: 5,
          colors: ['W'],
          quantity: sumQty(editedSolitudeLots),
          ownedTotal: sumQty(editedSolitudeLots),
          value: '152.00',
          lotCount: editedSolitudeLots.length,
          lots: editedSolitudeLots,
        },
      ];

      const allLots = [...editedFowLots, ...editedSolitudeLots];
      const matchedCards = q
        ? allCollectionCards.filter((c) => c.name.toLowerCase().includes(q))
        : allCollectionCards;
      const matchedLots = q
        ? allLots.filter((l) => l.printing.name.toLowerCase().includes(q))
        : allLots;

      return route.fulfill({
        status: 200,
        contentType: 'application/json',
        body: JSON.stringify({
          pricesAsOf: '2026-11-10T00:00:00Z',
          collection: {
            cards: 7,
            distinctCards: 2,
            printings: 3,
            value: '434.00',
          },
          matched: {
            rows: grp === 'card' ? matchedCards.length : matchedLots.length,
            cards: matchedCards.length,
            lots:
              grp === 'card'
                ? matchedCards.reduce((acc, c) => acc + c.lots.length, 0)
                : matchedLots.length,
            copies:
              grp === 'card'
                ? matchedCards.reduce((acc, c) => acc + c.quantity, 0)
                : matchedLots.reduce((acc, l) => acc + l.quantity, 0),
            value: '434.00',
            ownedInAll: 7,
          },
          group: grp,
          cards: grp === 'card' ? matchedCards : [],
          lots: grp === 'printing' ? matchedLots : [],
          hasMore: false,
        }),
      });
    }

    if (path.startsWith('/api/v1/collection/lots/')) {
      const lotId = path.split('/')[5];
      const data = JSON.parse(route.request().postData() || '{}') as Record<string, unknown>;
      const fowCard = SAMPLE_CARDS[0];
      const fowPr0 = fowCard?.printings[0];
      if (!fowCard || !fowPr0) {
        throw new Error('SAMPLE_CARDS fixture missing required printings');
      }
      const prior = lotEdits.get(lotId ?? '') ?? {};
      if (data['quantity'] !== undefined) prior.quantity = Number(data['quantity']);
      if (data['locationId'] !== undefined) prior.locationId = data['locationId'] as string | null;
      lotEdits.set(lotId ?? '', prior);
      const targetLocId =
        data['locationId'] !== undefined
          ? (data['locationId'] as string | null)
          : '018f1a23-loc1-789a-bcde-f0123456789a';
      const targetLocName =
        targetLocId === '018f1a23-loc2-789a-bcde-f0123456789a' ? 'Bant deck box' : 'Legacy binder';

      return route.fulfill({
        status: 200,
        contentType: 'application/json',
        body: JSON.stringify({
          lot: {
            id: lotId,
            printing: fowPr0,
            finish: 'nonfoil',
            condition: 'NM',
            language: 'en',
            location: targetLocId ? { id: targetLocId, name: targetLocName } : null,
            quantity: data['quantity'] !== undefined ? Number(data['quantity']) : 2,
            copies: 0,
            unitPrice: '68.50',
            value: '137.00',
            lastImport: null,
            importedQuantity: null,
            createdAt: '2026-01-01T00:00:00Z',
            updatedAt: '2026-01-01T00:00:00Z',
          },
        }),
      });
    }

    if (path === '/api/v1/imports') {
      const method = route.request().method();
      if (method === 'POST') {
        const body = JSON.parse(route.request().postData() || '{}') as Record<string, unknown>;
        const isDup =
          body['filename'] === 'duplicate.csv' ||
          (typeof body['text'] === 'string' && body['text'].includes('DUPLICATE'));
        lastPreviewWasDuplicate = isDup;
        return route.fulfill({
          status: 201,
          contentType: 'application/json',
          body: JSON.stringify({
            import: {
              id: '018f1a23-imp1-789a-bcde-f0123456789a',
              number: null,
              status: 'preview',
              format: body['format'] || 'manabox_csv',
              filename: body['filename'] || 'upload.csv',
              mode: body['mode'] || 'add',
              location: null,
              summary: {
                lines: 4,
                new: 2,
                merge: 1,
                unchanged: 0,
                combined: 0,
                needsPrinting: 1,
                problem: 0,
                cardsAdded: 5,
                cardsRemoved: 0,
                delta: 5,
                lotsChanged: 3,
                collectionBefore: 7,
                collectionAfter: 12,
              },
              locations: { toCreate: ['Legacy staples'], created: [] },
              duplicateOf: isDup ? { id: '018f1a23-dup0-789a-bcde-f0123456789a', number: 1 } : null,
              createdAt: '2026-01-01T00:00:00Z',
              committedAt: null,
              undoneAt: null,
            },
          }),
        });
      }

      return route.fulfill({
        status: 200,
        contentType: 'application/json',
        body: JSON.stringify({ imports: [] }),
      });
    }

    if (/^\/api\/v1\/imports\/[^/]+\/rows\/3$/.test(path) && method === 'PATCH') {
      const fixed = {
        import: {
          id: '018f1a23-imp1-789a-bcde-f0123456789a',
          number: null,
          status: 'preview',
          format: 'manabox_csv',
          filename: 'upload.csv',
          mode: 'add',
          location: null,
          summary: {
            lines: 4,
            new: 3,
            merge: 1,
            unchanged: 0,
            combined: 0,
            needsPrinting: 0,
            problem: 0,
            cardsAdded: 6,
            cardsRemoved: 0,
            delta: 6,
            lotsChanged: 4,
            collectionBefore: 7,
            collectionAfter: 13,
          },
          locations: { toCreate: [], created: [] },
          duplicateOf: null,
          createdAt: '2026-01-01T00:00:00Z',
          committedAt: null,
          undoneAt: null,
        },
        row: {
          line: 3,
          text: 'Force of Will,,,normal,1,near_mint,en',
          file: {
            name: 'Force of Will',
            set: '',
            collectorNumber: '',
            quantity: '1',
            finish: 'normal',
            condition: 'near_mint',
            language: 'en',
            location: '',
          },
          destination: null,
          status: 'new',
          combinedInto: null,
          card: { oracleId: '956381ba-0000-0000-0000-000000000001', name: 'Force of Will' },
          printing: {
            printingId: '956381ba-pr01-0000-0000-000000000001',
            set: { code: 'ALL', name: 'Alliances' },
            collectorNumber: '28',
            lang: 'en',
            releasedAt: '1996-06-10',
            finishes: ['nonfoil'],
          },
          finish: 'nonfoil',
          condition: 'NM',
          language: 'en',
          quantity: 1,
          issue: null,
          message: null,
          suggestion: null,
          fix: { printingId: '956381ba-pr01-0000-0000-000000000001' },
          lotId: null,
          owned: 0,
          effectiveQuantity: 1,
          delta: 1,
        },
      } as { import: unknown; row: Record<string, unknown> };
      fixedRow3 = fixed.row;
      return route.fulfill({
        status: 200,
        contentType: 'application/json',
        body: JSON.stringify(fixed),
      });
    }

    if (path === '/api/v1/imports/018f1a23-imp1-789a-bcde-f0123456789a/rows') {
      const fowCard = SAMPLE_CARDS[0];
      const fowPr0 = fowCard?.printings[0];
      const fowPr1 = fowCard?.printings[1];
      if (!fowCard || !fowPr0 || !fowPr1) {
        throw new Error('SAMPLE_CARDS fixture missing required printings');
      }

      return route.fulfill({
        status: 200,
        contentType: 'application/json',
        body: JSON.stringify({
          rows: [
            {
              line: 1,
              text: 'Force of Will,ALL,28,normal,2,near_mint,en',
              file: {
                name: 'Force of Will',
                set: 'ALL',
                collectorNumber: '28',
                quantity: '2',
                finish: 'normal',
                condition: 'near_mint',
                language: 'en',
                location: 'Legacy staples',
              },
              destination: { id: null, name: 'Legacy staples', fromFile: true, willCreate: true },
              status: 'merge',
              combinedInto: null,
              card: { oracleId: '956381ba-0000-0000-0000-000000000001', name: 'Force of Will' },
              printing: fowPr0,
              finish: 'nonfoil',
              condition: 'NM',
              language: 'en',
              quantity: 2,
              issue: null,
              message: null,
              suggestion: null,
              fix: {},
              lotId: '018f1a23-lot1-789a-bcde-f0123456789a',
              owned: 2,
              effectiveQuantity: 2,
              delta: 2,
            },
            {
              line: 2,
              text: 'Force of Will,EMA,49,normal,1,near_mint,en',
              file: {
                name: 'Force of Will',
                set: 'EMA',
                collectorNumber: '49',
                quantity: '1',
                finish: 'normal',
                condition: 'near_mint',
                language: 'en',
                location: '',
              },
              destination: null,
              status: 'new',
              combinedInto: null,
              card: { oracleId: '956381ba-0000-0000-0000-000000000001', name: 'Force of Will' },
              printing: fowPr1,
              finish: 'nonfoil',
              condition: 'NM',
              language: 'en',
              quantity: 1,
              issue: null,
              message: null,
              suggestion: null,
              fix: {},
              lotId: null,
              owned: 0,
              effectiveQuantity: 1,
              delta: 1,
            },
            {
              line: 3,
              text: 'Force of Will,,,normal,1,near_mint,en',
              file: {
                name: 'Force of Will',
                set: '',
                collectorNumber: '',
                quantity: '1',
                finish: 'normal',
                condition: 'near_mint',
                language: 'en',
                location: '',
              },
              destination: null,
              status: 'needs_printing',
              combinedInto: null,
              card: { oracleId: '956381ba-0000-0000-0000-000000000001', name: 'Force of Will' },
              printing: null,
              finish: 'nonfoil',
              condition: 'NM',
              language: 'en',
              quantity: 1,
              issue: 'missing_printing',
              message: 'Card has multiple printings',
              suggestion: null,
              fix: {},
              lotId: null,
              owned: null,
              effectiveQuantity: 1,
              delta: 0,
            },
          ].map((r) => (fixedRow3 && r.line === fixedRow3['line'] ? fixedRow3 : r)),
          hasMore: false,
        }),
      });
    }

    if (path.includes('/rows/3/printings')) {
      const fowCard = SAMPLE_CARDS[0];
      return route.fulfill({
        status: 200,
        contentType: 'application/json',
        body: JSON.stringify({ printings: fowCard?.printings ?? [] }),
      });
    }

    if (path.includes('/commit')) {
      const commitBody = JSON.parse(route.request().postData() || '{}') as Record<string, unknown>;
      if (lastPreviewWasDuplicate && !commitBody['confirmDuplicate']) {
        return route.fulfill({
          status: 409,
          contentType: 'application/json',
          body: JSON.stringify({
            code: 'duplicate_import',
            message:
              'This exact file was already imported. Set confirmDuplicate to true to add it again.',
          }),
        });
      }
      return route.fulfill({
        status: 200,
        contentType: 'application/json',
        body: JSON.stringify({
          import: {
            id: '018f1a23-imp1-789a-bcde-f0123456789a',
            number: 1,
            status: 'committed',
            format: 'manabox_csv',
            filename: 'upload.csv',
            mode: 'add',
            location: null,
            summary: {
              lines: 4,
              new: 2,
              merge: 1,
              unchanged: 0,
              combined: 0,
              needsPrinting: 1,
              problem: 0,
              cardsAdded: 3,
              cardsRemoved: 0,
              delta: 3,
              lotsChanged: 2,
              collectionBefore: 7,
              collectionAfter: 10,
              skipped: 1,
              printings: 2,
            },
            locations: { toCreate: [], created: [] },
            duplicateOf: null,
            createdAt: '2026-01-01T00:00:00Z',
            committedAt: '2026-01-01T00:01:00Z',
            undoneAt: null,
          },
        }),
      });
    }

    if (path.includes('/undo')) {
      return route.fulfill({
        status: 200,
        contentType: 'application/json',
        body: JSON.stringify({
          import: {
            id: '018f1a23-imp1-789a-bcde-f0123456789a',
            number: 1,
            status: 'undone',
            format: 'manabox_csv',
            filename: 'upload.csv',
            mode: 'add',
            location: null,
            summary: {
              lines: 4,
              new: 2,
              merge: 1,
              unchanged: 0,
              combined: 0,
              needsPrinting: 1,
              problem: 0,
              cardsAdded: 0,
              cardsRemoved: 0,
              delta: 0,
              lotsChanged: 0,
              collectionBefore: 7,
              collectionAfter: 7,
            },
            locations: { toCreate: [], created: [] },
            duplicateOf: null,
            createdAt: '2026-01-01T00:00:00Z',
            committedAt: '2026-01-01T00:01:00Z',
            undoneAt: '2026-01-01T00:02:00Z',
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
