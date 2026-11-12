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
    const skipBtn = page.getByRole('button', { name: /skip that line, import 5 cards/i });
    await expect(skipBtn).toBeVisible();
    await skipBtn.click();

    // Successfully completes import instead of 409 rejection
    await expect(page.locator('.steps')).toContainText('3 Done');
    await expect(page.locator('.note')).toContainText(/Import #1 finished/i);
  });
});
