import { test, expect } from '@playwright/test';
import { WHATS_NEW_FORCE_KEY, WHATS_NEW_KEY } from '../../lib/whatsNew';

/**
 * What's new: three topics, a line pointing to the docs, Open docs and Continue. It comes back on
 * every visit until "Don't show again" is ticked; after that, never on this device. Only Continue or
 * Open docs close it.
 */
test.describe("What's new", () => {
  test.beforeEach(async ({ page }) => {
    // test browsers don't see the pop-up unless asked (lib/whatsNew.ts); start each test with it not yet dismissed
    await page.addInitScript(([k, force]) => {
      localStorage.setItem(force, '1');
      if (!sessionStorage.getItem('wn-test-started')) { localStorage.removeItem(k); sessionStorage.setItem('wn-test-started', '1'); }
    }, [WHATS_NEW_KEY, WHATS_NEW_FORCE_KEY]);
  });

  test('shows the three topics and the docs, and returns until told not to', async ({ page }) => {
    await page.goto('/dashboard');
    const dialog = page.getByRole('dialog', { name: /What.s new/ });
    await expect(dialog).toBeVisible({ timeout: 30_000 });
    for (const t of ['A new feel', 'AI capabilities', 'Automation and team features']) await expect(dialog.getByRole('heading', { name: t })).toBeVisible();
    await expect(dialog).toContainText('Explore more on the docs');
    await expect(dialog.getByRole('link', { name: /Open docs/ })).toHaveAttribute('href', /docs\.bloomgard\.co\/crm/);
    await expect(dialog.getByRole('link', { name: /Open docs/ })).toHaveAttribute('target', '_blank');

    // Continue without ticking: it shows again next time
    await dialog.getByRole('button', { name: 'Continue' }).click();
    await expect(dialog).toBeHidden();
    await page.reload();
    await expect(dialog).toBeVisible({ timeout: 30_000 });

    // tick "Don't show again": gone for good
    await dialog.getByLabel(/Don.t show again/).check();
    await dialog.getByRole('button', { name: 'Continue' }).click();
    await expect(dialog).toBeHidden();
    await page.reload();
    await expect(page.getByRole('heading', { name: /Good (morning|afternoon|evening)|Working late/ })).toBeVisible({ timeout: 30_000 });
    await expect(dialog).toBeHidden();
    expect(await page.evaluate((k) => localStorage.getItem(k), WHATS_NEW_KEY)).toBe('1');
  });

  test('it can only be closed with Continue or Open docs: no close button, Escape or click outside', async ({ page }) => {
    await page.goto('/dashboard');
    const dialog = page.getByRole('dialog', { name: /What.s new/ });
    await expect(dialog).toBeVisible({ timeout: 30_000 });
    await expect(dialog.getByRole('button', { name: 'Close' })).toHaveCount(0);
    await page.keyboard.press('Escape');
    await page.mouse.click(10, 10);
    await expect(dialog).toBeVisible();
    await dialog.getByRole('button', { name: 'Continue' }).click();
    await expect(dialog).toBeHidden();
  });
});
