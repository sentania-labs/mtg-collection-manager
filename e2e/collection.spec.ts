import { test, expect } from '@playwright/test';
import AxeBuilder from '@axe-core/playwright';
import { setupMockApi } from './support.js';

test.describe('Collection Browser', () => {
  test('search for a card and identify the quantity owned with printing breakdown', async ({
    page,
  }) => {
    await setupMockApi(page, true);
    await page.goto('/#/collection');

    // Title, summary, and toolbar are visible
    await expect(page.getByRole('heading', { name: /collection/i, level: 1 })).toBeVisible();
    await expect(page.locator('#c-tot')).toContainText(/cards/i);
    await expect(page.getByRole('search')).toBeVisible();

    const searchInput = page.getByLabel(/search collection/i);
    await expect(searchInput).toBeVisible();

    // Dense table is loaded with cards
    await expect(page.getByRole('button', { name: /Force of Will/i })).toBeVisible();
    await expect(page.getByRole('button', { name: /Solitude/i })).toBeVisible();

    // Scenario 2: Search for a card and identify the quantity owned
    await searchInput.fill('Force of Will');

    // The filter bar reflects the search and matches
    await expect(page.locator('#c-fl')).toContainText('Force of Will');
    await expect(page.getByRole('button', { name: /Solitude/i })).not.toBeVisible();

    // Quantity owned is identified in the row
    const cardRow = page.locator('table.t tbody tr').first();
    await expect(cardRow.locator('.num b')).toHaveText('3');
    await expect(cardRow).toContainText('Force of Will');

    // One-click expansion: single search match automatically opens or clicking opens
    // Verify printings are expanded in place with finish, condition, location, and quantity
    await expect(page.locator('tr.lot')).toHaveCount(2);

    const firstLot = page.locator('tr.lot').first();
    await expect(firstLot).toContainText('Alliances (ALL) #28');
    await expect(firstLot.locator('.st b')).toHaveText('2');
    if ((page.viewportSize()?.width ?? 0) > 700) {
      await expect(firstLot).toContainText('Nonfoil');
      await expect(firstLot).toContainText('Near mint · EN');
      await expect(firstLot.locator('select.flat:visible')).toHaveValue(
        '018f1a23-loc1-789a-bcde-f0123456789a',
      );
    }

    const secondLot = page.locator('tr.lot').nth(1);
    await expect(secondLot).toContainText('Eternal Masters (EMA) #49');
    await expect(secondLot.locator('.st b')).toHaveText('1');

    // Accessibility analysis
    const results = await new AxeBuilder({ page }).analyze();
    expect(results.violations).toEqual([]);
  });

  test('adjusts quantity and changes location on lots', async ({ page }) => {
    await setupMockApi(page, true);
    await page.goto('/#/collection');

    const searchInput = page.getByLabel(/search collection/i);
    await searchInput.fill('Force of Will');

    // Expand lot
    const lot = page.locator('tr.lot').first();
    await expect(lot.locator('.st b')).toHaveText('2');

    // Increment quantity
    await lot.getByRole('button', { name: /add one copy/i }).click();
    await expect(lot.locator('.st b')).toHaveText('3');

    // Decrement quantity
    await lot.getByRole('button', { name: /remove one copy/i }).click();
    await expect(lot.locator('.st b')).toHaveText('2');

    // Change location via dropdown
    const locSelect = lot.locator('select.flat:visible').first();
    await locSelect.selectOption({ label: 'Bant deck box' });
    await expect(locSelect).toHaveValue('018f1a23-loc2-789a-bcde-f0123456789a');
  });

  test('switches between By card and By printing views', async ({ page }) => {
    await setupMockApi(page, true);
    await page.goto('/#/collection');

    // Click "By printing"
    await page.getByRole('button', { name: 'By printing' }).click();
    await expect(page.getByRole('button', { name: 'By printing' })).toHaveAttribute(
      'aria-pressed',
      'true',
    );

    // Each lot is its own table row with printing set column
    await expect(page.locator('table.t tbody tr')).toHaveCount(3);
    await expect(page.locator('table.t')).toContainText('Alliances (ALL) #28');
    await expect(page.locator('table.t')).toContainText('Eternal Masters (EMA) #49');
    await expect(page.locator('table.t')).toContainText('Modern Horizons 2 (MH2) #32');

    // Switch back to "By card"
    await page.getByRole('button', { name: 'By card' }).click();
    await expect(page.getByRole('button', { name: 'By card' })).toHaveAttribute(
      'aria-pressed',
      'true',
    );
    await expect(page.locator('table.t tbody tr.open')).toHaveCount(0);
  });
});
