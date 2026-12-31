import { test, expect } from '@playwright/test';

/** Settings → Email Settings: the "Use Bloomgard as your inbox" choice. The API is stood in for. */
test('email setup offers Bloomgard as the inbox, and asks before replacing a mailbox', async ({ page }) => {
  const base = { company: 'Acme', routing_address: 'acme@inbound.bloomgard.co', sender: 'sales@acme.com', can_manage: true, host: { name: 'GoDaddy', tip: '', nameservers: [] } };
  const domain = { name: 'acme.com', status: 'verified', sender_local: 'sales', records: [] };
  const posts: any[] = [];
  let view: any = { ...base, domain, current_mx: ['mx.oldhost.com'] };
  await page.route('**/api/email-domain*', async (route) => {
    if (route.request().method() === 'POST') {
      posts.push(route.request().postDataJSON());
      view = { ...base, domain: { ...domain, mailbox: { status: 'not_started', other_mx: ['mx.oldhost.com'], records: [{ purpose: 'Receiving', type: 'MX', name: '@', fqdn: 'acme.com', value: 'inbound-smtp.example.com', priority: 10, status: 'not_started', seen: false }] } } };
    }
    await route.fulfill({ json: view });
  });
  await page.goto('/dashboard');
  await page.locator('nav').getByText('Settings', { exact: true }).click();
  await page.getByRole('button', { name: /^Email Settings/ }).click();
  // a mailbox elsewhere: keeping both is what they start from
  await expect(page.getByRole('tab', { name: /^Both/ })).toHaveAttribute('aria-selected', 'true', { timeout: 20_000 });
  await expect(page.getByText('Keep the inbox you have')).toBeVisible();
  await page.getByRole('tab', { name: 'Bloomgard only' }).click();
  const box = page.getByTestId('mailbox-option');
  await expect(box).toContainText('already receives mail at mx.oldhost.com', { timeout: 20_000 });
  const go = box.getByRole('button', { name: 'Use Bloomgard as my inbox' });
  await expect(go).toBeDisabled();
  await box.getByRole('checkbox').check();
  await go.click();
  await expect(box).toContainText('inbound-smtp.example.com');
  await expect(box).toContainText('Delete the old MX record');
  expect(posts[0]).toMatchObject({ action: 'enable_mailbox', replace: true });
  if (process.env.SHOT) await box.screenshot({ path: process.env.SHOT });
});

test('both inboxes: copies go to a second address after its code', async ({ page }) => {
  const posts: any[] = [];
  const view: any = { company: 'Acme', routing_address: 'acme@inbound.bloomgard.co', sender: 'sales@acme.com', can_manage: true, host: { name: 'GoDaddy', tip: '', nameservers: [] },
    domain: { name: 'acme.com', status: 'verified', sender_local: 'sales', records: [], mailbox: { status: 'verified', records: [], other_mx: [] } }, current_mx: null, copy: { to: null, last_at: null, last_error: null, waiting_for: null } };
  await page.route('**/api/email-domain*', async (route) => {
    if (route.request().method() === 'POST') {
      const b = route.request().postDataJSON(); posts.push(b);
      if (b.action === 'copy_ask') view.copy.waiting_for = b.to;
      if (b.action === 'copy_confirm') view.copy = { to: 'me@gmail.com', last_at: null, last_error: null, waiting_for: null };
      if (b.action === 'copy_stop') view.copy = { to: null, last_at: null, last_error: null, waiting_for: null };
    }
    await route.fulfill({ json: view });
  });
  await page.goto('/dashboard');
  await page.locator('nav').getByText('Settings', { exact: true }).click();
  await page.getByRole('button', { name: /^Email Settings/ }).click();
  await expect(page.getByTestId('mailbox-option')).toBeVisible({ timeout: 20_000 });
  await page.getByRole('tab', { name: /^Both/ }).click();
  const box = page.getByTestId('copy-option');
  await box.getByLabel('Your other inbox').fill('me@gmail.com');
  await box.getByRole('button', { name: 'Send code' }).click();
  await box.getByLabel('Code', { exact: true }).fill('123456');
  if (process.env.SHOT2) await box.screenshot({ path: process.env.SHOT2 });
  await box.getByRole('button', { name: 'Start copies' }).click();
  await expect(box).toContainText('a copy goes to me@gmail.com');
  await box.getByRole('button', { name: 'Stop sending copies' }).click();
  await expect(box.getByLabel('Your other inbox')).toBeVisible();
  expect(posts.map((p) => p.action)).toEqual(['copy_ask', 'copy_confirm', 'copy_stop']);
});
