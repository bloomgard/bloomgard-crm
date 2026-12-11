import { test, expect } from '@playwright/test';
import { admin, resolveActor, Actor, Cleanup, waitFor } from '../helpers/db';
import { runTag } from '../helpers/env';
import { makeQuote, TestQuote } from '../helpers/fixtures';
import { openAppFresh as openApp, go, openSetting, pageErrors, captureDialogs } from './_app';

/**
 * The workspace platform in the browser: the Permissions list (approve runs the change), notifications,
 * team notes on a quote, Studio (apply and roll back a drafted change, which shows up on Quotes),
 * and the Automations and Plugins settings pages.
 */
test.describe.serial('Workspace platform', () => {
  test.use({ storageState: { cookies: [], origins: [] } });
  let actor: Actor; let tag: string; let q: TestQuote; let stage = 'Approved';
  const cleanup = new Cleanup();
  const rows = (kind: string) => admin().from('master_data').select('id, label, metadata').eq('tenant_id', actor.tenantId).eq('category', kind);

  test.beforeAll(async () => {
    actor = await resolveActor(); tag = runTag();
    q = await makeQuote(actor, cleanup, `${tag}-plat`, { status: 'Inquiry' });
  });
  test.afterAll(async () => {
    for (const kind of ['task', 'notification', 'comment', 'changeset', 'view']) {
      await admin().from('master_data').delete().eq('tenant_id', actor.tenantId).eq('category', kind).like('label', `%${tag}%`);
    }
    await admin().from('master_data').delete().eq('tenant_id', actor.tenantId).eq('category', 'comment').contains('metadata', { quote_id: q.id });
    await cleanup.run();
  });

  test('the sidebar has the Permissions list and Studio, and each new screen opens cleanly', async ({ page }) => {
    const errors = pageErrors(page);
    await openApp(page);
    for (const [nav, heading] of [['Permissions', 'Permissions'], ['Studio', 'Studio'], ['Team', 'Team']] as const) {
      await go(page, nav);
      await expect(page.getByRole('heading', { name: heading, exact: true }).first()).toBeVisible();
    }
    // Settings → Automations opens Studio on its Automations tab: one home for what gets built
    await openSetting(page, 'Automations');
    await expect(page.getByRole('tab', { name: /^Automations/ })).toHaveAttribute('aria-selected', 'true');
    await expect(page.getByLabel('Ready-made automations')).toBeVisible({ timeout: 20_000 });
    await openSetting(page, 'Plugins');
    await expect(page.getByText('Webhook', { exact: true }).first()).toBeVisible({ timeout: 20_000 });
    await expect(page.getByText('WhatsApp')).toHaveCount(0);
    expect(errors, errors.join('\n')).toEqual([]);
  });

  test('Automations: a step deleted by mistake is put back from Past versions', async ({ page }) => {
    const errors = pageErrors(page);
    const dialogs = captureDialogs(page);
    const name = `E2E ${tag} versions`;
    const first = { type: 'notify', params: { to: 'managers', title: `E2E ${tag} first` } };
    const second = { type: 'create_task', params: { title: `E2E ${tag} pack it`, assign_to: 'owner', due_in_days: 1 } };
    const { data: wf } = await admin().from('master_data').insert({
      tenant_id: actor.tenantId, category: 'workflow', label: name,
      metadata: { enabled: false, trigger: { type: 'manual' }, conditions: [], actions: [first], created_by: actor.email, source: 'user', runs: 0, last_run_at: null,
        original: { name, trigger: { type: 'manual' }, conditions: [], actions: [first, second] },
        history: [{ name, trigger: { type: 'manual' }, conditions: [], actions: [first, second], replaced_at: new Date().toISOString(), replaced_by: actor.email }] },
    }).select('id').single();
    cleanup.add(async () => { await admin().from('master_data').delete().eq('id', wf!.id); });

    await openApp(page);
    await openSetting(page, 'Automations');
    await page.getByRole('button', { name: `Past versions of ${name}` }).click();
    const panel = page.getByRole('region', { name: `Past versions of ${name}` });
    await expect(panel.getByText('Original')).toBeVisible();
    await expect(panel.getByText(`E2E ${tag} pack it`).first()).toBeVisible();
    await page.screenshot({ path: test.info().outputPath('past-versions.png') });
    await panel.getByRole('button', { name: 'Restore' }).last().click();
    await expect(page.getByText(`"${name}" is back to its original steps.`)).toBeVisible({ timeout: 20_000 });
    expect(dialogs.join('\n')).toMatch(/What it has now is kept under Past versions/);
    const { data: after } = await admin().from('master_data').select('metadata').eq('id', wf!.id).single();
    expect((after as any).metadata.actions.map((a: any) => a.type)).toEqual(['notify', 'create_task']);
    expect((after as any).metadata.history).toHaveLength(2);
    expect(errors, errors.join('\n')).toEqual([]);
  });

  test('Plugins: an admin connects Bloomgard for eCommerce, changes its permissions and disconnects', async ({ page }) => {
    captureDialogs(page);
    const plugin = () => admin().from('master_data').select('metadata').eq('tenant_id', actor.tenantId).eq('category', 'plugin').contains('metadata', { type: 'ecommerce' });
    cleanup.add(async () => { await admin().from('master_data').delete().eq('tenant_id', actor.tenantId).eq('category', 'plugin').contains('metadata', { type: 'ecommerce' }); });
    const errors = pageErrors(page);
    await openApp(page);
    await openSetting(page, 'Plugins');
    const card = page.locator('[data-plugin="ecommerce"]');
    await expect(card).toContainText('Not connected', { timeout: 20_000 });
    await card.getByLabel(/Be told when the stage/).uncheck();
    await card.getByRole('button', { name: 'Make a key' }).click();
    await expect(card.locator('code').filter({ hasText: /^bgk_/ })).toBeVisible();
    await waitFor(async () => ((await plugin()).data?.[0]?.metadata as any)?.config?.scopes?.length === 3, 15_000, 500, 'three permissions');
    await expect(card.getByRole('button', { name: 'Make a new key' })).toBeVisible();
    await page.screenshot({ path: 'test-results/becp-plugin-card.png', fullPage: false });
    // a permission changed without a new key
    await card.getByLabel(/Keep a "Shop inventory"/).uncheck();
    await card.getByRole('button', { name: 'Save permissions' }).click();
    await waitFor(async () => !((await plugin()).data?.[0]?.metadata as any)?.config?.scopes?.includes('inventory'), 15_000, 500, 'inventory taken back');
    await card.getByRole('button', { name: 'Disconnect' }).click();
    await expect(card).toContainText('Not connected');
    expect(errors, errors.join('\n')).toEqual([]);
  });

  test('an approval in Permissions runs exactly when approved', async ({ page }) => {
    await admin().from('master_data').insert({
      tenant_id: actor.tenantId, category: 'task', label: `Move ${q.qn} ${tag}`,
      metadata: {
        type: 'approval', status: 'open', source: 'workflow', source_label: `Workflow: test ${tag}`, quote_id: q.id, qn: q.qn, created_by: actor.email,
        action: { kind: 'update_quote_status', title: 'Change quote status', summary: `${q.qn}: Inquiry → ${stage}`, details: [['Status', `Inquiry → ${stage}`]], payload: { qn: q.qn, status: stage, comment: `Approved from Permissions ${tag}` } },
      },
    });
    await openApp(page);
    await go(page, 'Permissions');
    await page.getByRole('tab', { name: /Needs your OK/ }).click();
    const approve = page.getByRole('button', { name: `Approve Move ${q.qn} ${tag}` });
    await expect(approve).toBeVisible({ timeout: 20_000 });
    expect((await admin().from('quotations').select('status').eq('id', q.id).single()).data!.status).toBe('Inquiry');
    await approve.click();
    await waitFor(async () => (await admin().from('quotations').select('status').eq('id', q.id).single()).data!.status === stage, 20_000, 1000, 'status moved');
    const { data: log } = await admin().from('status_logs').select('changed_by, comments').eq('quotation_id', q.id).eq('new_status', stage);
    expect(log?.[0]).toMatchObject({ changed_by: actor.email, comments: `Approved from Permissions ${tag}` });
  });

  test('a team note is posted on the quote and the bell shows a notification that opens its quote', async ({ page }) => {
    await admin().from('master_data').insert({
      tenant_id: actor.tenantId, category: 'notification', label: `Ping on ${q.qn} ${tag}`,
      metadata: { user_id: actor.userId, title: `Ping on ${q.qn} ${tag}`, body: 'Look at this one', link: { view: 'pipeline', quote_id: q.id }, read_at: null },
    });
    await openApp(page);
    const bell = page.getByRole('button', { name: /Notifications, \d+ unread/ });
    await expect(bell).toBeVisible({ timeout: 30_000 });
    await bell.click();
    await page.getByRole('dialog', { name: 'Notifications' }).getByText(`Ping on ${q.qn} ${tag}`).click();
    const panel = page.getByRole('dialog', { name: new RegExp(`Quote ${q.qn}`) });
    await expect(panel).toBeVisible();

    const box = panel.getByLabel('Write a team note');
    await box.fill(`Client wants a sample first ${tag}`);
    await panel.getByRole('button', { name: 'Post note' }).click();
    await expect(panel.getByText(`Client wants a sample first ${tag}`)).toBeVisible();
    const saved = await waitFor(async () => {
      const { data: notes } = await rows('comment').contains('metadata', { quote_id: q.id });
      return (notes || []).find((n: any) => n.metadata.body === `Client wants a sample first ${tag}`) || null;
    }, 15_000, 1000, 'note saved');
    expect(String((saved as any).metadata.author_email).toLowerCase()).toBe(actor.email.toLowerCase());
  });

  test('Studio: a drafted view is applied, appears as a tab on Quotes, and rolls back', async ({ page }) => {
    await openApp(page);
    // draft through the same API the AI uses, as this (manager) user
    const token = await page.evaluate(() => {
      const k = Object.keys(localStorage).find((x) => x.includes('auth-token'));
      return k ? JSON.parse(localStorage.getItem(k) || '{}').access_token : '';
    });
    const res = await page.request.post('/api/changesets', {
      headers: { Authorization: `Bearer ${token}` },
      data: { summary: `Add a view ${tag}`, changes: [{ type: 'view.upsert', name: `Quiet big ones ${tag}`, view: { filters: { quiet_days: 0 }, shared: true } }] },
    });
    expect(res.status(), await res.text()).toBe(200);

    await go(page, 'Studio');
    const row = page.locator('[data-changeset-row]').filter({ hasText: `Add a view ${tag}` });
    await expect(row).toBeVisible({ timeout: 20_000 });
    await row.getByRole('button', { name: 'Apply' }).click();
    await expect(row).toHaveCount(0);

    await go(page, 'Quotes');
    const tab = page.getByRole('tab', { name: `Quiet big ones ${tag}` });
    await expect(tab).toBeVisible({ timeout: 20_000 });
    await tab.click();
    await expect(tab).toHaveAttribute('aria-selected', 'true');

    await go(page, 'Studio');
    await page.getByRole('tab', { name: /^History/ }).click();
    await page.locator('li').filter({ hasText: `Add a view ${tag}` }).getByRole('button', { name: /Roll back/ }).click();
    await waitFor(async () => ((await rows('view').like('label', `%${tag}%`)).data || []).length === 0, 20_000, 1000, 'view removed');
  });
});
