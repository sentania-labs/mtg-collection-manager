import { test, expect } from '@playwright/test';
import AxeBuilder from '@axe-core/playwright';
import { setupMockApi } from './support.js';

test.describe('Sign-in & Web Shell', () => {
  test('sign-in screen renders cleanly and passes accessibility checks', async ({ page }) => {
    await setupMockApi(page, false);
    await page.goto('/#/login');

    // Heading is visible
    await expect(page.getByRole('heading', { name: /sign in to arcana/i })).toBeVisible();

    // Inputs exist with accessible labels
    await expect(page.getByLabel('Username')).toBeVisible();
    await expect(page.getByLabel('Password')).toBeVisible();
    await expect(page.getByRole('button', { name: /sign in/i })).toBeVisible();

    // Axe accessibility analysis
    const results = await new AxeBuilder({ page }).analyze();
    expect(results.violations).toEqual([]);
  });

  test('rejects incorrect credentials with an error note', async ({ page }) => {
    await setupMockApi(page, false);
    await page.goto('/#/login');

    await page.getByLabel('Username').fill('intruder');
    await page.getByLabel('Password').fill('wrongpassword');
    await page.getByRole('button', { name: /sign in/i }).click();

    await expect(page.getByRole('alert')).toContainText('Incorrect username or password.');
  });

  test('successful sign-in updates top bar, navigates to cards, and supports row density toggle', async ({
    page,
  }) => {
    await setupMockApi(page, false);
    await page.goto('/#/login');

    // Fill valid credentials
    await page.getByLabel('Username').fill('sentania');
    await page.getByLabel('Password').fill('secret123');
    await page.getByRole('button', { name: /sign in/i }).click();

    // Navigates to card catalog
    await expect(page.getByRole('heading', { name: /card catalog/i })).toBeVisible();
    await expect(page.getByRole('button', { name: /sign out/i })).toBeVisible();
    if ((page.viewportSize()?.width ?? 0) > 700) {
      await expect(page.getByTitle(/signed in as sentania/i)).toContainText('sentania');
    }

    // Default density is compact (body does not have comfy)
    const body = page.locator('body');
    await expect(body).not.toHaveClass(/comfy/);

    // Toggle density to comfortable
    const densBtn = page.locator('#dens');
    if (await densBtn.isVisible()) {
      await densBtn.click();
      await expect(body).toHaveClass(/comfy/);
      await expect(densBtn).toHaveText(/comfortable rows/i);

      // Toggle back to compact
      await densBtn.click();
      await expect(body).not.toHaveClass(/comfy/);
      await expect(densBtn).toHaveText(/compact rows/i);
    }

    // Open settings modal
    await page.getByRole('button', { name: /settings/i }).click();
    await expect(page.getByRole('dialog', { name: /settings/i })).toBeVisible();

    // Accessibility check on modal
    const modalAxe = await new AxeBuilder({ page }).analyze();
    expect(modalAxe.violations).toEqual([]);

    // Close modal
    await page.getByRole('button', { name: /close settings/i }).click();
    await expect(page.getByRole('dialog')).not.toBeVisible();

    // Sign out
    await page.getByRole('button', { name: /sign out/i }).click();
    await expect(page.getByRole('heading', { name: /sign in to arcana/i })).toBeVisible();
  });
});
