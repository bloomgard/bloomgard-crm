import { test, expect } from '@playwright/test';
import { openApp, openSetting } from './_app';

/**
 * The sidebar collapses to the Bloomgard mark (click the wordmark), opens for a peek while the
 * pointer is at the left edge, and stays open again when the mark is clicked. And the automation
 * builder takes any time of day.
 */
test.describe('Collapsible sidebar', () => {
  test('wordmark collapses it; the left edge peeks it; the mark pins it open', async ({ page }) => {
    await openApp(page);
    const bar = page.getByTestId('sidebar');
    const main = page.locator('main');
    await expect(bar).toHaveAttribute('data-state', 'open');
    const before = (await main.boundingBox())!.x;

    await page.getByRole('button', { name: 'Collapse the sidebar' }).click();
    await expect(bar).toHaveAttribute('data-state', 'collapsed');
    const mark = page.getByRole('button', { name: 'Open the sidebar' });
    await expect(mark).toBeVisible();
    await page.waitForTimeout(600);
    expect((await main.boundingBox())!.x).toBeLessThan(before); // the page gets the room
    expect((await bar.boundingBox())!.x + (await bar.boundingBox())!.width).toBeLessThanOrEqual(1);
    // the mark is black on light
    expect(await mark.evaluate((el) => getComputedStyle(el).color)).toBe('rgb(0, 0, 0)');

    // pointer to the left edge: it opens over the page, and closes when the pointer leaves
    await page.mouse.move(700, 450);
    await page.mouse.move(3, 450);
    await expect(bar).toHaveAttribute('data-state', 'peek');
    await page.mouse.move(120, 450); // over the open sidebar: stays
    await page.waitForTimeout(400);
    await expect(bar).toHaveAttribute('data-state', 'peek');
    await page.mouse.move(900, 450);
    await expect(bar).toHaveAttribute('data-state', 'collapsed');

    // stays collapsed after a reload
    await page.reload();
    await expect(page.getByTestId('sidebar')).toHaveAttribute('data-state', 'collapsed', { timeout: 45_000 });

    // the mark opens it for good
    await page.getByRole('button', { name: 'Open the sidebar' }).click();
    await expect(page.getByTestId('sidebar')).toHaveAttribute('data-state', 'open');
    await page.mouse.move(900, 450);
    await page.waitForTimeout(400);
    await expect(page.getByTestId('sidebar')).toHaveAttribute('data-state', 'open');
  });

  test('in dark mode the mark is white', async ({ page }) => {
    await page.addInitScript(() => localStorage.setItem('bg_nav_collapsed', '1'));
    await openApp(page);
    await page.evaluate(() => document.querySelector('.jaali, [class*="min-h-screen"]')?.classList.add('dark'));
    const mark = page.getByRole('button', { name: 'Open the sidebar' });
    await expect(mark).toBeVisible();
    expect(await mark.evaluate((el) => getComputedStyle(el).color)).toBe('rgb(255, 255, 255)');
  });

  test('an automation can run at any time of day, every few hours, or once', async ({ page }) => {
    await openApp(page);
    await openSetting(page, 'Automations');
    await page.getByRole('button', { name: /New automation/ }).click();
    const builder = page.getByRole('region', { name: 'New automation' });
    await builder.locator('select').first().selectOption('schedule.daily');
    await builder.getByLabel('Time of day').fill('18:30');
    await expect(builder.getByText('Every day at 6:30 pm', { exact: false })).toBeVisible();
    await builder.locator('select').first().selectOption('schedule.weekly');
    await builder.getByLabel('Day of the week').selectOption('5');
    await builder.getByLabel('Time of day').fill('07:15');
    await expect(builder.getByText('Every Friday at 7:15 am', { exact: false })).toBeVisible();
    await builder.locator('select').first().selectOption('schedule.hourly');
    await builder.getByLabel('Every how many hours').selectOption('3');
    await expect(builder.getByText('Every 3 hours', { exact: false })).toBeVisible();
    await builder.locator('select').first().selectOption('schedule.once');
    await builder.getByRole('textbox', { name: 'Date and time' }).fill('2027-01-15T15:00');
    await expect(builder.getByText('Once, on 15 Jan 2027 at 3:00 pm', { exact: false })).toBeVisible();
    // and the AI step for anything else
    const stepSelect = builder.getByRole('combobox', { name: 'Step 1' });
    await stepSelect.selectOption('ai_task');
    await expect(builder.getByLabel('What should the AI do?')).toBeVisible();
  });
});
