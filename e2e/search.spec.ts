import { test, expect } from '@playwright/test';
import AxeBuilder from '@axe-core/playwright';
import { SAMPLE_CARDS, setupMockApi } from './support.js';

// The Cards page is hidden from the menu and its route (#/cards) is unreachable for now,
// so these specs are skipped. Re-enable them when the page returns.
test.describe.skip('Card Search & Catalog', () => {
  test('card catalog renders dense table and passes accessibility checks', async ({ page }) => {
    await setupMockApi(page, true);
    await page.goto('/#/cards');

    // Title and search toolbar are visible
    await expect(page.getByRole('heading', { name: /card catalog/i })).toBeVisible();
    await expect(page.getByRole('search')).toBeVisible();
    await expect(page.getByLabel(/search cards/i)).toBeVisible();

    // Cards table is populated
    await expect(page.getByRole('button', { name: 'Force of Will', exact: true })).toBeVisible();
    await expect(page.getByRole('button', { name: 'Solitude', exact: true })).toBeVisible();

    // Footer attribution is present
    await expect(page.locator('footer')).toContainText(/scryfall/i);
    await expect(page.locator('footer')).toContainText(/fan content policy/i);

    // Axe accessibility analysis
    const results = await new AxeBuilder({ page }).analyze();
    expect(results.violations).toEqual([]);
  });

  test('filters cards by query in search box', async ({ page }) => {
    await setupMockApi(page, true);
    await page.goto('/#/cards');

    const searchInput = page.getByLabel(/search cards/i);
    await searchInput.fill('Force');

    // Should only show Force of Will
    await expect(page.getByRole('button', { name: 'Force of Will', exact: true })).toBeVisible();
    await expect(page.getByRole('button', { name: 'Solitude', exact: true })).not.toBeVisible();
  });

  test('expands card printings with set, finishes, price, and legality', async ({ page }) => {
    await setupMockApi(page, true);
    await page.goto('/#/cards');

    // Click on Force of Will to expand details
    await page.getByRole('button', { name: 'Force of Will', exact: true }).click();

    // Detail section opens
    await expect(page.locator('.card-oracle')).toContainText(/counter target spell/i);

    // Format legalities are shown in plain words
    await expect(page.locator('.legality-grid')).toContainText('Legacy: Legal');
    await expect(page.locator('.legality-grid')).toContainText('Modern: Not legal');

    // Printings table is displayed
    const printingsTable = page.locator('.card-detail table');
    await expect(printingsTable.getByRole('cell', { name: /ALL/i })).toBeVisible();
    await expect(printingsTable.getByRole('cell', { name: /EMA/i })).toBeVisible();
    await expect(printingsTable.getByRole('cell', { name: '#28' })).toBeVisible();
    await expect(printingsTable.getByRole('cell', { name: '$68.50' })).toBeVisible();

    // Accessibility check on expanded row
    const results = await new AxeBuilder({ page }).analyze();
    expect(results.violations).toEqual([]);
  });

  test('supports pagination with load more cards button', async ({ page }) => {
    await setupMockApi(page, true);

    await page.route('**/api/v1/catalog/cards?*', async (route) => {
      const url = new URL(route.request().url());
      const offset = Number(url.searchParams.get('offset') ?? '0');
      if (offset === 0) {
        return route.fulfill({
          status: 200,
          contentType: 'application/json',
          body: JSON.stringify({
            cards: Array.from({ length: 10 }, (_, i) => ({
              oracleId: `test-card-${i}`,
              name: `Test Card ${i + 1}`,
              typeLine: 'Instant',
              manaCost: '{U}',
              cmc: 1,
              colors: ['U'],
              colorIdentity: ['U'],
              layout: 'normal',
              extra: false,
              printingCount: 1,
              printings: [],
            })),
            hasMore: true,
            fuzzy: false,
          }),
        });
      } else {
        return route.fulfill({
          status: 200,
          contentType: 'application/json',
          body: JSON.stringify({
            cards: [
              {
                oracleId: 'test-card-10',
                name: 'Test Card 11',
                typeLine: 'Sorcery',
                manaCost: '{R}',
                cmc: 1,
                colors: ['R'],
                colorIdentity: ['R'],
                layout: 'normal',
                extra: false,
                printingCount: 1,
                printings: [],
              },
            ],
            hasMore: false,
            fuzzy: false,
          }),
        });
      }
    });

    await page.goto('/#/cards');

    // Page 1 loaded
    await expect(page.locator('.meta')).toContainText('10+ cards found');
    await expect(page.getByRole('button', { name: 'Test Card 1', exact: true })).toBeVisible();
    await expect(page.getByRole('button', { name: 'Test Card 10', exact: true })).toBeVisible();
    await expect(page.getByRole('button', { name: 'Test Card 11', exact: true })).not.toBeVisible();

    // Click "Load more cards"
    const loadMoreBtn = page.getByRole('button', { name: /load more cards/i });
    await expect(loadMoreBtn).toBeVisible();
    await loadMoreBtn.click();

    // Page 2 appended
    await expect(page.locator('.meta')).toContainText('11 cards found');
    await expect(page.getByRole('button', { name: 'Test Card 11', exact: true })).toBeVisible();
    await expect(loadMoreBtn).not.toBeVisible();
  });

  test('ignores superseded search responses when queries resolve out of order', async ({
    page,
  }) => {
    await setupMockApi(page, true);

    await page.route('**/api/v1/catalog/cards?*', async (route) => {
      const url = new URL(route.request().url());
      const q = url.searchParams.get('q') ?? '';

      if (q === 'slow') {
        await new Promise((resolve) => setTimeout(resolve, 400));
        return route.fulfill({
          status: 200,
          contentType: 'application/json',
          body: JSON.stringify({
            cards: [
              {
                oracleId: 'slow-id',
                name: 'Slow Response Card',
                typeLine: 'Sorcery',
                manaCost: '{1}',
                cmc: 1,
                colors: [],
                colorIdentity: [],
                layout: 'normal',
                extra: false,
                printingCount: 1,
                printings: [],
              },
            ],
            hasMore: false,
            fuzzy: false,
          }),
        });
      }

      if (q === 'fast') {
        return route.fulfill({
          status: 200,
          contentType: 'application/json',
          body: JSON.stringify({
            cards: [
              {
                oracleId: 'fast-id',
                name: 'Fast Response Card',
                typeLine: 'Instant',
                manaCost: '{U}',
                cmc: 1,
                colors: ['U'],
                colorIdentity: ['U'],
                layout: 'normal',
                extra: false,
                printingCount: 1,
                printings: [],
              },
            ],
            hasMore: false,
            fuzzy: false,
          }),
        });
      }

      return route.fulfill({
        status: 200,
        contentType: 'application/json',
        body: JSON.stringify({ cards: [], hasMore: false, fuzzy: false }),
      });
    });

    await page.goto('/#/cards');

    const searchInput = page.getByLabel(/search cards/i);
    await searchInput.fill('slow');
    await page.waitForTimeout(300);
    await searchInput.fill('fast');

    // Wait for the slow response to resolve
    await page.waitForTimeout(600);

    await expect(
      page.getByRole('button', { name: 'Fast Response Card', exact: true }),
    ).toBeVisible();
    await expect(
      page.getByRole('button', { name: 'Slow Response Card', exact: true }),
    ).not.toBeVisible();
  });

  test('ignores superseded card detail response when expanding another card', async ({ page }) => {
    await setupMockApi(page, true);

    await page.route('**/api/v1/catalog/cards/*', async (route) => {
      const url = new URL(route.request().url());
      const oracleId = url.pathname.split('/').pop();

      if (oracleId === '956381ba-0000-0000-0000-000000000001') {
        await new Promise((resolve) => setTimeout(resolve, 400));
        return route.fulfill({
          status: 200,
          contentType: 'application/json',
          body: JSON.stringify({
            card: {
              ...SAMPLE_CARDS[0],
              oracleText: 'STALE FORCE OF WILL TEXT',
              faces: [],
              legalities: { legacy: 'legal' },
              withdrawn: false,
            },
          }),
        });
      }

      if (oracleId === 'dcb9c2a7-0000-0000-0000-000000000002') {
        return route.fulfill({
          status: 200,
          contentType: 'application/json',
          body: JSON.stringify({
            card: {
              ...SAMPLE_CARDS[1],
              oracleText: 'FRESH SOLITUDE TEXT',
              faces: [],
              legalities: { modern: 'legal' },
              withdrawn: false,
            },
          }),
        });
      }

      return route.continue();
    });

    await page.goto('/#/cards');

    // Expand Force of Will first
    await page.getByRole('button', { name: 'Force of Will', exact: true }).click();
    // Immediately expand Solitude
    await page.getByRole('button', { name: 'Solitude', exact: true }).click();

    // Wait for Force of Will's delayed response to finish
    await page.waitForTimeout(600);

    // Solitude's detail should be shown, not Force of Will's stale detail
    await expect(page.locator('.card-oracle')).toContainText('FRESH SOLITUDE TEXT');
    await expect(page.locator('.card-oracle')).not.toContainText('STALE FORCE OF WILL TEXT');
  });
});
