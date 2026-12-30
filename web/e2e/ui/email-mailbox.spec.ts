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
