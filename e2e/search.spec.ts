import { test, expect } from '@playwright/test';
import AxeBuilder from '@axe-core/playwright';
import { setupMockApi } from './support.js';

test.describe('Card Search & Catalog', () => {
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

    // Format legalities are shown
    await expect(page.locator('.legality-grid')).toContainText('legacy: legal');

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
});
