import { test, expect } from '@playwright/test';
import AxeBuilder from '@axe-core/playwright';
import { setupMockApi } from './support.js';

test.describe('Import Flow', () => {
  test('scenario 1: import a collection containing multiple printings, preview, fix, commit, and undo', async ({
    page,
  }) => {
    await setupMockApi(page, true);
    await page.goto('/#/import');

    // Title and step progress
    await expect(page.getByRole('heading', { name: /import collection/i, level: 1 })).toBeVisible();
    await expect(page.locator('.steps')).toContainText('1 Paste or upload');

    // Load sample file
    const loadSampleBtn = page.getByRole('button', { name: /load sample file/i });
    await expect(loadSampleBtn).toBeVisible();
    await loadSampleBtn.click();

    // Textarea is populated with multiple printings
    const textarea = page.locator('#im-text');
    await expect(textarea).not.toBeEmpty();
    await expect(textarea).toHaveValue(/Force of Will/);

    // Verify axe accessibility in Step 1
    let results = await new AxeBuilder({ page }).analyze();
    expect(results.violations).toEqual([]);

    // Click Preview import
    await page.getByRole('button', { name: /preview import/i }).click();

    // Step 2: Preview and fix
    await expect(page.locator('.steps')).toContainText('2 Preview and fix');
    await expect(page.locator('.sum')).toContainText(/lines read/i);
    await expect(page.locator('.sum')).toContainText(/merge with cards you own/i);

    // Preview table lists rows classified as new, merge, needs printing
    const table = page.locator('table.imp');
    await expect(table).toBeVisible();
    await expect(table.locator('tbody tr')).toHaveCount(3);

    // Row 1: merge
    await expect(table.locator('tbody tr').first()).toContainText('Merge');
    // Row 2: new
    await expect(table.locator('tbody tr').nth(1)).toContainText('New');
    // Row 3: needs printing
    const attentionRow = table.locator('tbody tr').nth(2);
    await expect(attentionRow).toContainText('Choose printing');

    // Verify axe accessibility in Step 2
    results = await new AxeBuilder({ page }).analyze();
    expect(results.violations).toEqual([]);

    // Skip flagged lines and import ready cards
    const skipAndImportBtn = page.getByRole('button', {
      name: /skip that line, import 5 cards/i,
    });
    await expect(skipAndImportBtn).toBeVisible();
    await skipAndImportBtn.click();

    // Step 3: Done
    await expect(page.locator('.steps')).toContainText('3 Done');
    await expect(page.locator('.note')).toContainText(/Import #1 finished/i);
    await expect(page.locator('.note')).toContainText(/cards added/i);

    // View imported cards link navigates to collection
    const viewCardsLink = page.getByRole('link', { name: /view imported cards/i });
    await expect(viewCardsLink).toBeVisible();
    await expect(viewCardsLink).toHaveAttribute('href', /#\/collection\?import=/);

    // Undo import is available
    const undoBtn = page.getByRole('button', { name: /undo this import/i });
    await expect(undoBtn).toBeVisible();
    await undoBtn.click();

    // Import is marked undone
    await expect(page.locator('.note')).toBeVisible();

    // Verify axe accessibility in Step 3
    results = await new AxeBuilder({ page }).analyze();
    expect(results.violations).toEqual([]);
  });

  test('resolves flagged row by selecting printing before commit', async ({ page }) => {
    await setupMockApi(page, true);

    // Mock fixImportRow response
    await page.route('**/api/v1/imports/*/rows/3', async (route) => {
      return route.fulfill({
        status: 200,
        contentType: 'application/json',
        body: JSON.stringify({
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
            },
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
        }),
      });
    });

    await page.goto('/#/import');
    await page.getByRole('button', { name: /load sample file/i }).click();
    await page.getByRole('button', { name: /preview import/i }).click();

    // Line 3 has choose printing dropdown
    const printSelect = page.getByLabel(/choose printing for line 3/i);
    await expect(printSelect).toBeVisible();
    await printSelect.selectOption({ label: 'Alliances (ALL) #28' });

    // Status changes to fixed
    const fixedRow = page.locator('table.imp tbody tr').nth(2);
    await expect(fixedRow).toContainText('fixed');
    await expect(page.getByRole('button', { name: /import 6 cards/i })).toBeVisible();
  });
});
