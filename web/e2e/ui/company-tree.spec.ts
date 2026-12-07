import { test, expect } from '@playwright/test';
import fs from 'fs';
import os from 'os';
import path from 'path';
import { admin, resolveActor, Actor, Cleanup } from '../helpers/db';
import { runTag } from '../helpers/env';
import { makeQuote } from '../helpers/fixtures';
import { userToken, authed } from '../helpers/agent';
import { ENV } from '../helpers/env';
import { openApp, openSetting, go, pageErrors } from './_app';

/**
 * The big update, in the browser: Company data as folders (a folder of folders becomes one linked
 * table, with Bloomgard AI), inserting rows and columns in the middle, Save instead of autosave,
 * Company data fields and option chips in the Field Configurator, the Inbox's folders and Refresh,
 * address suggestions, attachments that open in the message, and Home's questions and attach menu.
 */
const SHOTS = process.env.E2E_SHOTS || '';
const shot = async (page: any, name: string) => { if (SHOTS) await page.screenshot({ path: path.join(SHOTS, `${name}.png`), fullPage: false }); };

test.describe.serial('Company data tree and the rest of the update, in the browser', () => {
  let actor: Actor; let tag: string; let token: string;
  const cleanup = new Cleanup();
  const root = () => `E2E UI tree ${tag}`;
  const post = (p: string, body: any) => fetch(`${ENV.baseUrl}${p}`, { method: 'POST', headers: authed(token), body: JSON.stringify(body) });
  const items = async () => (await (await fetch(`${ENV.baseUrl}/api/datasheets`, { headers: authed(token) })).json()).sheets as any[];

  test.beforeAll(async () => {
    actor = await resolveActor(); tag = runTag(); token = await userToken();
    cleanup.add(async () => {
      for (const it of (await items()).filter((x) => x.type === 'folder' && !x.folder && x.name.includes(tag))) await post('/api/datasheets', { action: 'delete', id: it.id });
    });
  });
  test.afterAll(async () => { await cleanup.run(); });

  test('a table: insert a row and a column in the middle, nothing is stored until Save', async ({ page }) => {
    const errors = pageErrors(page);
    await post('/api/datasheets', { action: 'create', type: 'folder', name: root() });
    const made = await (await post('/api/datasheets', { action: 'create', name: `Rates ${tag}`, folder: root(), columns: ['Item', 'Rate'], rows: [['A-1', '10'], ['A-3', '30']] })).json();

    await openApp(page);
    await openSetting(page, 'Company data');
    const tree = page.getByRole('tree', { name: 'Company data' });
    await tree.getByRole('button', { name: `Open ${root()}` }).click();
    await tree.getByText(`Rates ${tag}`).click();
    const table = page.getByRole('table', { name: `Rates ${tag}` });
    await expect(table.getByLabel('Row 2, Item')).toHaveValue('A-3');

    await table.getByRole('button', { name: 'Row 1 options' }).click();
    await page.getByRole('menuitem', { name: 'Insert row below' }).click();
    await table.getByLabel('Row 2, Item').fill('A-2');
    await table.getByLabel('Row 2, Rate').fill('20');
    await table.getByRole('button', { name: 'Column Item options' }).click();
    await page.getByRole('menuitem', { name: 'Insert column right' }).click();
    await table.getByLabel('Column 2 heading').fill('Size');
    await table.getByLabel('Row 1, Size').fill('S');
    await expect(page.getByText('Unsaved changes').first()).toBeVisible();
    await shot(page, '1-table-insert-middle');

    // not stored yet
    let back = await (await fetch(`${ENV.baseUrl}/api/datasheets?sheet=${made.id}`, { headers: authed(token) })).json();
    expect(back.rows).toHaveLength(2);
    await page.getByRole('button', { name: 'Save', exact: true }).last().click();
    await expect(page.getByText('Unsaved changes')).toHaveCount(0, { timeout: 15_000 });
    back = await (await fetch(`${ENV.baseUrl}/api/datasheets?sheet=${made.id}`, { headers: authed(token) })).json();
    expect(back.columns).toEqual(['Item', 'Size', 'Rate']);
    expect(back.rows.map((r: any) => r.Item)).toEqual(['A-1', 'A-2', 'A-3']);
    expect(back.rows[0]).toMatchObject({ Size: 'S', Rate: '10' });
    expect(errors, errors.join('\n')).toEqual([]);
  });

  test('uploading folders of folders: Bloomgard AI links them into one table, which then fills a form field', async ({ page }) => {
    test.setTimeout(240_000);
    const errors = pageErrors(page);
    // Pumps/<item>/code.txt and rate.txt, like a shared drive
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'bg-tree-'));
    const top = path.join(dir, `Pumps ${tag}`);
    for (const [item, code, rate] of [['Sump pump', 'SP-10', '4200'], ['Booster pump', 'BP-20', '6900'], ['Well pump', 'WP-30', '8800']]) {
      fs.mkdirSync(path.join(top, item), { recursive: true });
      fs.writeFileSync(path.join(top, item, 'code.txt'), code);
      fs.writeFileSync(path.join(top, item, 'rate.txt'), rate);
    }
    cleanup.add(async () => fs.rmSync(dir, { recursive: true, force: true }));

    await openApp(page);
    await openSetting(page, 'Company data');
    await page.getByLabel('Upload a folder').setInputFiles(top);
    const modal = page.getByRole('dialog', { name: 'Upload into Company data' });
    await expect(modal.getByText(/Reading the files/)).toHaveCount(0, { timeout: 120_000 });
    await expect(modal.getByLabel('Table name').first()).toBeVisible();
    await shot(page, '2-folder-import-review');
    // answer whatever it asks (question chips on the plan or on a column) by taking its first suggestion
    const groups = modal.locator('[class*="choices"]');
    for (let i = 0; i < await groups.count(); i++) await groups.nth(i).locator('button').first().click();
    await expect(modal.getByRole('button', { name: /^Import$/ })).toBeEnabled();
    await modal.getByRole('button', { name: /^Import$/ }).click();
    await expect(modal.getByText('Filed into Company data:')).toBeVisible({ timeout: 120_000 });
    await shot(page, '3-folder-import-done');
    await modal.getByRole('button', { name: 'Close' }).last().click();

    // the table the import made: the one holding the pump codes
    const all = await items();
    let table: any = null; let rows: any[] = [];
    for (const x of all.filter((y) => y.type === 'table' && !y.builtin && y.owner !== 'ai' && y.rows === 3)) {
      const r = (await (await fetch(`${ENV.baseUrl}/api/datasheets?sheet=${x.id}`, { headers: authed(token) })).json()).rows as any[];
      if (r.some((row) => Object.values(row).includes('SP-10'))) { table = x; rows = r; break; }
    }
    expect(table).toBeTruthy();
    cleanup.add(async () => { await post('/api/datasheets', { action: 'delete', id: table.id }); });
    // each item folder became one row: its name, code and rate together
    const sump = rows.find((r) => Object.values(r).includes('SP-10'));
    expect(Object.values(sump)).toEqual(expect.arrayContaining(['Sump pump', 'SP-10', '4200']));
    expect(Object.values(table.links || {})).toEqual(expect.arrayContaining(['item_code']));
    expect(errors, errors.join('\n')).toEqual([]);
  });

  test('Field Configurator: a Company data type with its column, and dropdown options as chips', async ({ page }) => {
    await openApp(page);
    await openSetting(page, 'Field Configurator');
    const type = page.getByLabel('Type').first();
    await expect(type).toBeVisible();
    await expect(type.locator('option[value="company_data"]')).toHaveCount(1);
    const chips = page.locator('.optc');
    if (await chips.count()) {
      await expect(chips.first().locator('.optc__chip').first()).toBeVisible();
      await chips.first().scrollIntoViewIfNeeded();
    }
    await shot(page, '4-field-config');
  });

  test('Inbox: Sent and Inbox switch cleanly, Refresh shows it is working, files and links open in the message', async ({ page }) => {
    const errors = pageErrors(page);
    // a message with a picture, a PDF and a link
    const { data: e, error } = await admin().from('inbound_emails').insert({
      tenant_id: actor.tenantId, thread_id: `ui-${tag}@e2e.test`, message_id: `ui-${tag}@e2e.test`,
      sender_email: `Mira Sen <mira-${tag}@e2e.test>`, subject: `Photos ${tag}`, body_text: `Here are the photos. Spec sheet: https://example.com/spec-${tag}`, is_read: false,
    }).select('id').single();
    if (error) throw new Error(error.message);
    await admin().from('master_data').insert({ tenant_id: actor.tenantId, category: 'email_owner', label: e!.id, metadata: { email_id: e!.id, owner: actor.email.toLowerCase(), via: 'personal' } });
    const png = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==', 'base64');
    const pdf = Buffer.from('%PDF-1.4\n1 0 obj<</Type/Catalog/Pages 2 0 R>>endobj 2 0 obj<</Type/Pages/Kids[3 0 R]/Count 1>>endobj 3 0 obj<</Type/Page/Parent 2 0 R/MediaBox[0 0 200 200]>>endobj\ntrailer<</Root 1 0 R>>\n%%EOF');
    for (const [name, type, buf] of [['site.png', 'image/png', png], ['quote.pdf', 'application/pdf', pdf]] as const) {
      const p = `${actor.tenantId}/in/${e!.id}/${name}`;
      await admin().storage.from('email-files').upload(p, buf, { contentType: type, upsert: true });
      await admin().from('master_data').insert({ tenant_id: actor.tenantId, category: 'email_file', label: name, metadata: { email_id: e!.id, direction: 'in', filename: name, content_type: type, size: buf.length, path: p, content_id: null, inline: false } });
      cleanup.add(async () => { await admin().storage.from('email-files').remove([p]); });
    }
    cleanup.add(async () => {
      await admin().from('master_data').delete().eq('tenant_id', actor.tenantId).in('category', ['email_owner', 'email_file', 'lead']).eq('metadata->>email_id', e!.id);
      await admin().from('inbound_emails').delete().eq('id', e!.id);
    });

    await openApp(page);
    await go(page, 'Inbox');
    const tabs = page.getByRole('tablist', { name: 'Folders' });
    // quick switching never leaves the other folder's list on screen
    await tabs.getByRole('tab', { name: /^Sent/ }).click();
    await tabs.getByRole('tab', { name: /^Inbox/ }).click();
    await tabs.getByRole('tab', { name: /^Sent/ }).click();
    await expect(tabs.getByRole('tab', { name: /^Sent/ })).toHaveAttribute('aria-selected', 'true');
    await expect(page.locator('[data-thread]').filter({ hasText: `Photos ${tag}` })).toHaveCount(0);
    await tabs.getByRole('tab', { name: /^Inbox/ }).click();
    const row = page.locator('[data-thread]').filter({ hasText: `Photos ${tag}` });
    await expect(row).toBeVisible({ timeout: 20_000 });

    const refresh = page.getByRole('button', { name: 'Refresh' });
    await refresh.click();
    await expect(refresh).toBeEnabled({ timeout: 20_000 });
    await expect(row).toBeVisible();

    await row.click();
    const img = page.locator('figure img[alt="site.png"]');
    await expect(img).toBeVisible({ timeout: 20_000 });
    expect(await img.evaluate((el: HTMLImageElement) => el.naturalWidth)).toBeGreaterThan(0);
    const link = page.getByRole('link', { name: `https://example.com/spec-${tag}` });
    await expect(link).toHaveAttribute('target', '_blank');
    await page.getByRole('button', { name: 'Preview', exact: true }).click();
    await expect(page.locator('iframe[title="PDF preview"]')).toBeVisible();
    await shot(page, '5-inbox-attachments');
    expect(errors, errors.join('\n')).toEqual([]);
  });

  test('New message: addresses used before are suggested while typing', async ({ page }) => {
    await openApp(page);
    await go(page, 'Inbox');
    await page.getByRole('button', { name: 'Compose' }).click();
    const to = page.getByRole('combobox', { name: 'Recipient' });
    await to.fill(`mira-${tag.slice(0, 6)}`);
    const opt = page.getByRole('option').filter({ hasText: `mira-${tag}@e2e.test` });
    await expect(opt).toBeVisible({ timeout: 15_000 });
    await shot(page, '6-recipient-suggestions');
    await to.press('Enter');
    await expect(page.locator('.rcpt__chip', { hasText: `mira-${tag}@e2e.test` })).toBeVisible();
  });

  test('Home: Bloomgard AI asks its questions, offers New product, and the paperclip takes files or folders', async ({ page }) => {
    const errors = pageErrors(page);
    const who = `vendor-${tag}@e2e.test`;
    await admin().from('master_data').insert({
      tenant_id: actor.tenantId, category: 'ai_question', label: `Who is ${who}? ${tag}`,
      metadata: { about: 'contact', subject: who, question: `Who is ${who}?`, options: ['Customer', 'Supplier', 'Our company', 'Spam'], ask_to: actor.email.toLowerCase(), status: 'open' },
    });
    cleanup.add(async () => {
      await admin().from('master_data').delete().eq('tenant_id', actor.tenantId).eq('category', 'ai_question').like('metadata->>subject', `%${tag}%`);
      const c = (await items()).find((x) => x.folder === 'Auto-captured' && x.name === 'Contacts');
      if (c) {
        const { data: rec } = await admin().from('master_data').select('metadata').eq('id', c.id).single();
        const m: any = rec!.metadata;
        await admin().from('master_data').update({ metadata: { ...m, rows: (m.rows || []).filter((r: string[]) => !String(r[0]).includes(tag)) } }).eq('id', c.id);
      }
    });
    await openApp(page);
    const card = page.getByRole('region', { name: 'Questions from Bloomgard AI' });
    const q = card.locator('li', { hasText: who });
    await expect(q).toBeVisible({ timeout: 20_000 });
    await expect(page.getByRole('button', { name: 'New product' })).toBeVisible();
    await page.getByRole('button', { name: 'Attach' }).click();
    await expect(page.getByRole('menuitem', { name: /Folders/ })).toBeVisible();
    await shot(page, '7-home');
    await page.getByRole('button', { name: 'Attach' }).click();
    await q.getByRole('button', { name: 'Supplier' }).click();
    await expect(card.getByText('Thanks, noted in Auto-captured.')).toBeVisible({ timeout: 15_000 });
    expect(errors, errors.join('\n')).toEqual([]);
  });

  test('Quotes: status chips fold to the most used ones; the quote form has no Assign Agent', async ({ page }) => {
    // enough different statuses to fold, like a real workspace with its own stages
    for (let i = 1; i <= 9; i++) await makeQuote(actor, cleanup, `${tag}-st${i}`, { status: `E2E stage ${i} ${tag}` });
    await openApp(page);
    await go(page, 'Quotes');
    const group = page.getByRole('group', { name: 'Filter by status' });
    await expect(group).toBeVisible();
    const more = group.getByRole('button', { name: /^\+\d+ more/ });
    await expect(more).toBeVisible();
    {
      const folded = await group.locator('.qv-st').count();
      expect(folded).toBeLessThanOrEqual(8);
      await more.click();
      expect(await group.locator('.qv-st').count()).toBeGreaterThan(folded);
      await shot(page, '8-status-chips-open');
      await group.getByRole('button', { name: /^Show fewer/ }).click();
      expect(await group.locator('.qv-st').count()).toBe(folded);
    }
    await shot(page, '8-status-chips');
    await go(page, 'Home');
    await page.getByRole('button', { name: 'Create quote' }).click();
    await expect(page.getByText('Colour tag')).toBeVisible();
    await expect(page.getByText('Assign Agent', { exact: false })).toHaveCount(0);
  });
});
