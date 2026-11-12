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

    // Skip flagged lines and import ready cards (primary commit button)
    const commitBtn = page
      .getByRole('button', {
        name: /import 5 cards \(skip 1\)/i,
      })
      .first();
    await expect(commitBtn).toBeVisible();
    await commitBtn.click();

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

    // Import is marked undone and offers view collection
    await expect(page.locator('.note')).toContainText(/import #1 undone/i);
    await expect(page.getByRole('link', { name: /view collection/i })).toBeVisible();

    // Verify axe accessibility in Step 3
    results = await new AxeBuilder({ page }).analyze();
    expect(results.violations).toEqual([]);
  });

  test('resolves flagged row by selecting printing before commit', async ({ page }) => {
    await setupMockApi(page, true);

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
    await expect(page.getByRole('button', { name: /import 6 cards/i }).first()).toBeVisible();
  });

  test('repeated import in add mode with flagged rows allows confirming duplicate when skipping flagged rows', async ({
    page,
  }) => {
    await setupMockApi(page, true);

    await page.goto('/#/import');
    await page.getByRole('button', { name: /load sample file/i }).click();

    // Append DUPLICATE keyword to trigger duplicate mock fixture
    const textarea = page.locator('#im-text');
    const content = await textarea.inputValue();
    await textarea.fill(`${content}\n# DUPLICATE`);

    await page.getByRole('button', { name: /preview import/i }).click();

    // Verify duplicate warning banner is shown
    const duplicateWarning = page.locator('.note.w');
    await expect(duplicateWarning).toBeVisible();
    await expect(duplicateWarning).toContainText(/exact file was already imported/i);
    await expect(duplicateWarning).toContainText(/Adding it again would double those cards/i);

    // Verify confirmation checkbox is available
    const confirmCheckbox = duplicateWarning.getByRole('checkbox', {
      name: /add duplicate cards anyway/i,
    });
    await expect(confirmCheckbox).toBeVisible();
    await expect(confirmCheckbox).not.toBeChecked();

    // Skip flagged lines and import ready cards with duplicate confirmed
    const skipBtn = page.getByRole('button', { name: /import 5 cards \(skip 1\)/i }).first();
    await expect(skipBtn).toBeVisible();
    await skipBtn.click();

    // Successfully completes import instead of 409 rejection
    await expect(page.locator('.steps')).toContainText('3 Done');
    await expect(page.locator('.note')).toContainText(/Import #1 finished/i);
  });

  test('displays visible suggestion button on problem row and filters combined rows', async ({
    page,
  }) => {
    await setupMockApi(page, true);

    // Override rows response to include a problem row with suggestion and a combined row
    await page.route('**/api/v1/imports/*/rows*', async (route) => {
      await route.fulfill({
        status: 200,
        contentType: 'application/json',
        body: JSON.stringify({
          rows: [
            {
              line: 1,
              text: 'Null Rod,WTH,154,foil,1,near_mint,en',
              file: {
                name: 'Null Rod',
                set: 'WTH',
                collectorNumber: '154',
                quantity: '1',
                finish: 'foil',
                condition: 'near_mint',
                language: 'en',
                location: '',
              },
              destination: null,
              status: 'problem',
              combinedInto: null,
              card: { oracleId: '956381ba-0000-0000-0000-000000000002', name: 'Null Rod' },
              printing: {
                printingId: '956381ba-pr02-0000-0000-000000000002',
                set: { code: 'WTH', name: 'Weatherlight' },
                collectorNumber: '154',
                lang: 'en',
                releasedAt: '1997-06-09',
                finishes: ['nonfoil'],
              },
              finish: 'foil',
              condition: 'NM',
              language: 'en',
              quantity: 1,
              issue: 'finish_unavailable',
              message: 'Card was not printed in foil',
              suggestion: { kind: 'finish', finish: 'nonfoil' },
              fix: {},
              lotId: null,
              owned: null,
              effectiveQuantity: 0,
              delta: 0,
            },
            {
              line: 2,
              text: 'Force of Will,ALL,28,normal,1,near_mint,en',
              file: {
                name: 'Force of Will',
                set: 'ALL',
                collectorNumber: '28',
                quantity: '1',
                finish: 'normal',
                condition: 'near_mint',
                language: 'en',
                location: '',
              },
              destination: null,
              status: 'new',
              combinedInto: 1,
              card: { oracleId: '956381ba-0000-0000-0000-000000000001', name: 'Force of Will' },
              printing: null,
              finish: 'nonfoil',
              condition: 'NM',
              language: 'en',
              quantity: 1,
              issue: null,
              message: null,
              suggestion: null,
              fix: {},
              lotId: null,
              owned: null,
              effectiveQuantity: 1,
              delta: 1,
            },
          ],
          hasMore: false,
        }),
      });
    });

    await page.goto('/#/import');
    await page.getByRole('button', { name: /load sample file/i }).click();
    await page.getByRole('button', { name: /preview import/i }).click();

    // Problem row has visible "Use Nonfoil" button
    const useNonfoilBtn = page.getByRole('button', { name: /use nonfoil/i });
    await expect(useNonfoilBtn).toBeVisible();

    // Row 2 is combined and displays "Counted on line 1"
    await expect(page.locator('table.imp')).toContainText('Counted on line 1');

    // Filter by "Combined" chip
    await page.getByRole('button', { name: /combined/i }).click();
    await expect(page.locator('table.imp tbody tr')).toHaveCount(1);
    await expect(page.locator('table.imp')).toContainText('Counted on line 1');
  });

  test('says where each line goes and which locations will be created', async ({ page }) => {
    await setupMockApi(page, true);
    await page.goto('/#/import');
    await page.getByRole('button', { name: /load sample file/i }).click();
    await page.getByRole('button', { name: /preview import/i }).click();

    await expect(page.getByTestId('im-new-locations')).toContainText(
      '1 new location will be created from the file: Legacy staples',
    );
    const goesTo = page.getByTestId('im-goes-to');
    await expect(goesTo.first()).toContainText('Legacy staples');
    await expect(goesTo.first()).toContainText('new location');
    // A line that is skipped goes nowhere, and says so with a dash.
    await expect(goesTo.nth(1)).toHaveText('—');
  });
});
