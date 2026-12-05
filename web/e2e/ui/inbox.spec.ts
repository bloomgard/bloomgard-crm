import { test, expect } from '@playwright/test';
import { admin, resolveActor, Actor, Cleanup, waitFor } from '../helpers/db';
import { runTag, DUMMY_RECIPIENT } from '../helpers/env';
import { openApp, go, captureDialogs } from './_app';

test.describe.serial('Inbox screen', () => {
  let actor: Actor;
  let tag: string;
  const cleanup = new Cleanup();
  const subject = () => `Inbox UI ${tag}`;
  let emailId: string;

  test.beforeAll(async () => {
    actor = await resolveActor(); tag = runTag();
    const { data } = await admin().from('inbound_emails').insert({
      tenant_id: actor.tenantId, thread_id: `ui-${tag}`, message_id: `ui-${tag}`, sender_email: `E2E Buyer <${DUMMY_RECIPIENT}>`,
      subject: subject(), body_text: `Hello from the inbox test ${tag}`, is_read: false, is_starred: false, is_deleted: false,
    }).select('id').single();
    emailId = data!.id;
    cleanup.delete('inbound_emails', 'id', emailId);
  });
  test.afterAll(async () => {
    await admin().from('sent_emails').delete().eq('tenant_id', actor.tenantId).like('subject', `%${tag}%`);
    const { data: sent } = await admin().from('master_data').select('id, metadata').eq('tenant_id', actor.tenantId).eq('category', 'outbound_email').like('label', `%${tag}%`);
    const paths = (sent || []).flatMap((r: any) => (r.metadata.files || []).map((f: any) => f.path));
    if (paths.length) await admin().storage.from('email-files').remove(paths);
    await admin().from('master_data').delete().in('id', (sent || []).map((r: any) => r.id));
    await cleanup.run();
  });

  const openInbox = async (page: any) => {
    await openApp(page);
    await go(page, 'Inbox');
    await page.getByRole('button', { name: /refresh/i }).click();
  };

  test('a captured email is listed, searchable and opens with its full body', async ({ page }) => {
    await openInbox(page);
    await page.getByPlaceholder('Search emails...').fill(tag);
    const row = page.locator('[data-thread]', { hasText: subject() });
    await expect(row).toHaveCount(1);
    await row.click();
    await expect(page.getByRole('heading', { name: subject() })).toBeVisible();
    await expect(page.getByText(`Hello from the inbox test ${tag}`).last()).toBeVisible();   // list preview + full body
    await waitFor(async () => (await admin().from('inbound_emails').select('is_read').eq('id', emailId).single()).data?.is_read, 15_000, 1000, 'email marked read');
  });

  test('starring an email persists', async ({ page }) => {
    await openInbox(page);
    await page.locator('[data-thread]', { hasText: subject() }).click();
    await page.getByTitle('Star').click();
    await waitFor(async () => (await admin().from('inbound_emails').select('is_starred').eq('id', emailId).single()).data?.is_starred, 15_000, 1000, 'starred');
  });

  test('replying with a file sends it in the same conversation, which then shows in Sent', async ({ page }) => {
    await openInbox(page);
    await page.locator('[data-thread]', { hasText: subject() }).click();
    await page.getByPlaceholder('Type your reply here...').fill(`E2E reply ${tag}`);
    await page.locator('input[type=file][aria-label="Attach files"]').setInputFiles({ name: `spec-${tag}.txt`, mimeType: 'text/plain', buffer: Buffer.from(`price list ${tag}`) });
    await expect(page.getByRole('list', { name: 'Files to send' })).toContainText(`spec-${tag}.txt`);
    await expect(page.getByRole('list', { name: 'Files to send' }).locator('svg.animate-spin')).toHaveCount(0, { timeout: 20_000 });
    await page.getByRole('button', { name: 'Send Reply', exact: true }).click();
    await expect(page.getByRole('status').filter({ hasText: /Sent with 1 file/ })).toBeVisible({ timeout: 40_000 });
    const { data } = await admin().from('sent_emails').select('recipient, subject').eq('tenant_id', actor.tenantId).eq('subject', `Re: ${subject()}`);
    expect(data).toHaveLength(1);
    expect(data![0].recipient).toContain(DUMMY_RECIPIENT);
    // the reply sits under the email it answers, with its file
    await expect(page.getByRole('listitem').filter({ hasText: `E2E reply ${tag}` })).toBeVisible();
    await expect(page.getByRole('list', { name: 'Attachments' }).last()).toContainText(`spec-${tag}.txt`);
    // and the conversation is in Sent
    await page.getByRole('tab', { name: /^Sent/ }).click();
    await page.getByPlaceholder('Search emails...').fill(tag);
    await expect(page.locator('[data-thread]', { hasText: subject() })).toBeVisible({ timeout: 15_000 });
  });

  test('deleting removes it from the list and flags it deleted', async ({ page }) => {
    await openInbox(page);
    await page.locator('[data-thread]', { hasText: subject() }).click();
    await page.getByTitle('Delete').click();
    await expect(page.locator('[data-thread]', { hasText: subject() })).toHaveCount(0);
    await waitFor(async () => (await admin().from('inbound_emails').select('is_deleted').eq('id', emailId).single()).data?.is_deleted, 15_000, 1000, 'deleted flag');
  });

  test('New message: each address becomes a chip on Enter or comma, Backspace removes one, a bad one is flagged', async ({ page }) => {
    await openInbox(page);
    await page.getByRole('button', { name: 'Compose' }).click();
    const dialog = page.getByRole('dialog', { name: 'New message' });
    const to = dialog.getByLabel('Recipient');
    await to.fill('first@example.com'); await to.press('Enter');
    await to.pressSequentially('second@example.com,');
    await to.fill('not-an-email'); await to.press('Enter');
    const chips = dialog.locator('.rcpt__chip');
    await expect(chips).toHaveText(['first@example.com', 'second@example.com', 'not-an-email']);
    await expect(chips.nth(2)).toHaveClass(/rcpt__chip--bad/);
    await expect(to).toHaveValue('');
    await to.press('Backspace');
    await expect(chips).toHaveCount(2);
    await dialog.getByRole('button', { name: 'Remove first@example.com' }).click();
    await expect(chips).toHaveText(['second@example.com']);
    // Cc takes chips too, and a pasted list splits into one chip each
    await dialog.getByRole('button', { name: 'Cc / Bcc' }).click();
    const cc = dialog.getByLabel('CC', { exact: true });
    await cc.focus();
    await page.evaluate(() => {
      const el = document.activeElement as HTMLInputElement;
      const data = new DataTransfer(); data.setData('text', 'a@example.com, b@example.com');
      el.dispatchEvent(new ClipboardEvent('paste', { clipboardData: data, bubbles: true, cancelable: true }));
    });
    await expect(dialog.locator('.rcpt__chip', { hasText: '@example.com' })).toHaveCount(3);
  });
});
