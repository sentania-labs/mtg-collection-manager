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

  test('a #/cards link lands on sign-in when signed out and on the collection when signed in', async ({
    page,
  }) => {
    await setupMockApi(page, false);
    await page.goto('/#/cards');
    await expect(page.getByRole('heading', { name: /sign in to arcana/i })).toBeVisible();
    await expect(page.getByRole('navigation', { name: 'Primary' })).not.toContainText('Cards');
  });

  test('rejects incorrect credentials with an error note', async ({ page }) => {
    await setupMockApi(page, false);
    await page.goto('/#/login');

    await page.getByLabel('Username').fill('intruder');
    await page.getByLabel('Password').fill('wrongpassword');
    await page.getByRole('button', { name: /sign in/i }).click();

    await expect(page.getByRole('alert')).toContainText(
      'Incorrect details, or your email address is not confirmed yet. Check your email or resend the confirmation.',
    );
  });

  test('successful sign-in updates top bar, lands on the collection, and supports row density toggle', async ({
    page,
  }) => {
    await setupMockApi(page, false);
    await page.goto('/#/login');

    // Fill valid credentials
    await page.getByLabel('Username').fill('sentania');
    await page.getByLabel('Password').fill('secret123');
    await page.getByRole('button', { name: /sign in/i }).click();

    // Lands on the collection; the Cards page is hidden from the menu
    await expect(page).toHaveURL(/#\/collection$/);
    await expect(page.getByRole('navigation', { name: 'Primary' })).not.toContainText('Cards');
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

test.describe('Email links with an existing session', () => {
  for (const purpose of ['verify', 'reset'] as const) {
    test(`${purpose} link opens and submits while already signed in`, async ({ page }) => {
      await setupMockApi(page, true);
      let received: Record<string, unknown> | undefined;
      await page.route('**/api/v1/auth/consume-link', async (route) => {
        received = JSON.parse(route.request().postData() ?? '{}') as Record<string, unknown>;
        await route.fulfill({ status: 200, contentType: 'application/json', body: '{"ok":true}' });
      });
      await page.goto('/#/collection');
      await expect(page.getByRole('navigation', { name: 'Primary' })).toBeVisible();
      await page.goto(`/#${purpose}=${'a'.repeat(43)}`);
      await expect(
        page.getByRole('heading', {
          name: purpose === 'verify' ? 'Verify email' : 'Choose a new password',
        }),
      ).toBeVisible();
      if (purpose === 'reset')
        await page.getByLabel('New password').fill('new-password-long-enough');
      await page
        .getByRole('button', { name: purpose === 'verify' ? 'Verify email' : 'Change password' })
        .click();
      await expect(page.getByRole('status')).toContainText(
        purpose === 'verify' ? 'Email verified' : 'Password changed',
      );
      expect(received).toMatchObject({ purpose, token: 'a'.repeat(43) });
      expect(new URL(page.url()).hash).not.toContain('a'.repeat(43));
    });
  }
});

test('a #/cards link lands on the collection when signed in', async ({ page }) => {
  await setupMockApi(page, true);
  await page.goto('/#/cards');
  await expect(page.getByRole('navigation', { name: 'Primary' })).toBeVisible();
  await expect(page.getByRole('navigation', { name: 'Primary' })).not.toContainText('Cards');
  await expect(page.getByRole('link', { name: 'Collection' })).toHaveAttribute(
    'aria-current',
    'page',
  );
});
