import { test, expect } from '@playwright/test';
import { createClient } from '@supabase/supabase-js';
import { admin, resolveActor, Actor, Cleanup } from '../helpers/db';
import { ENV, runTag, need } from '../helpers/env';
import { userToken, authed } from '../helpers/agent';

/**
 * Bloomgard for eCommerce (BeC-P), exactly as BeC-P calls the CMA: one CMA sign-in for both apps,
 * a connection key with permissions (an admin grants them; a manager's choice waits in Permissions),
 * website orders as quotes without duplicates, the Shop inventory sheet, the shop automations and
 * the stage webhook. Every call is checked against what is granted at that moment.
 */
test.describe.serial('BeC-P integration', () => {
  let actor: Actor; let tag: string; let adminToken: string; let key = '';
  let manager: { id: string; email: string; token: string };
  const cleanup = new Cleanup();
  const url = (p: string) => `${ENV.baseUrl}${p}`;
  const shop = (path: string, body?: any, k = key) => fetch(url(path), {
    method: body ? 'POST' : 'GET', headers: { Authorization: `Bearer ${k}`, 'Content-Type': 'application/json' }, body: body ? JSON.stringify(body) : undefined,
  });
  const plugins = (body: any, token = adminToken) => fetch(url('/api/plugins'), { method: 'POST', headers: authed(token) as any, body: JSON.stringify({ type: 'ecommerce', ...body }) });
  const decide = (id: string, token: string) => fetch(url(`/api/tasks/${id}`), { method: 'POST', headers: authed(token) as any, body: JSON.stringify({ decision: 'approve' }) });
  const scopes = async () => (await (await shop('/api/public/integration')).json()).scopes;

  test.beforeAll(async () => {
    actor = await resolveActor(); tag = runTag(); adminToken = await userToken();
    expect(actor.role).toBe('admin');
    const email = `e2e-mgr-${tag}@e2e-${tag}.test`, password = `Mgr-${tag}-x9!aa`;
    const { data: u, error } = await admin().auth.admin.createUser({ email, password, email_confirm: true });
    if (error || !u?.user) throw new Error(error?.message);
    await admin().from('profiles').upsert({ id: u.user.id, email, tenant_id: actor.tenantId, role: 'manager', full_name: `Mgr ${tag}` }, { onConflict: 'id' });
    const sb = createClient(need('NEXT_PUBLIC_SUPABASE_URL'), need('NEXT_PUBLIC_SUPABASE_ANON_KEY'), { auth: { persistSession: false } });
    const { data: s } = await sb.auth.signInWithPassword({ email, password });
    manager = { id: u.user.id, email, token: s!.session!.access_token };
    cleanup.add(async () => {
      const { data: p } = await admin().from('master_data').select('id, metadata').eq('tenant_id', actor.tenantId).eq('category', 'plugin').contains('metadata', { type: 'ecommerce' });
      const cfg = (p?.[0]?.metadata as any)?.config || {};
      const flows = Object.values(cfg.automations || {}) as string[];
      if (flows.length) await admin().from('master_data').delete().in('id', flows);
      if (cfg.sheet_id) await fetch(url('/api/datasheets'), { method: 'POST', headers: authed(adminToken) as any, body: JSON.stringify({ action: 'delete', id: cfg.sheet_id }) });
      await admin().from('master_data').delete().eq('tenant_id', actor.tenantId).eq('category', 'plugin').contains('metadata', { type: 'ecommerce' });
      await admin().from('master_data').delete().eq('tenant_id', actor.tenantId).eq('category', 'task').contains('metadata', { action: { kind: 'ecommerce_scopes' } });
      await admin().from('master_data').delete().eq('tenant_id', actor.tenantId).eq('category', 'task').contains('metadata', { action: { kind: 'ecommerce_automations' } });
      await admin().from('master_data').delete().eq('tenant_id', actor.tenantId).eq('category', 'notification').ilike('label', '%eCommerce%');
      await admin().from('profiles').delete().eq('id', u.user!.id); await admin().auth.admin.deleteUser(u.user!.id).catch(() => {});
    });
  });
  test.afterAll(async () => cleanup.run());

  test('one sign-in for both apps: signin gives the public values, me answers only with a token', async () => {
    const si = await (await fetch(url('/api/public/integration/signin'))).json();
    expect(si.url).toBe(need('NEXT_PUBLIC_SUPABASE_URL'));
    expect(si.anonKey).toBe(need('NEXT_PUBLIC_SUPABASE_ANON_KEY'));
    expect((await fetch(url('/api/public/integration/me'))).status).toBe(401);
    const me = await (await fetch(url('/api/public/integration/me'), { headers: authed(adminToken) as any })).json();
    expect(me).toMatchObject({ email: actor.email, role: 'admin', isManager: true, workspaceId: actor.tenantId, access: { quotes: 'edit_all', company: 'write' } });
  });

  test('an admin makes the key with permissions; a manager\'s change waits for an admin', async () => {
    const r = await plugins({ action: 'rotate', scopes: ['orders'] });
    expect(r.status).toBe(200);
    key = (await r.json()).token;
    expect(key).toMatch(/^bgk_/);
    expect(await scopes()).toEqual(['orders']);
    // the Plugins screen never shows the key
    expect(JSON.stringify(await (await fetch(url('/api/plugins'), { headers: authed(adminToken) as any })).json())).not.toContain(key);

    const all = ['orders', 'inventory', 'automations', 'stages'];
    const ask = await (await plugins({ action: 'scopes', scopes: all }, manager.token)).json();
    expect(ask).toMatchObject({ applied: false });
    expect(await scopes()).toEqual(['orders']);
    const listed = await (await fetch(url('/api/plugins'), { headers: authed(manager.token) as any })).json();
    expect(listed.ecommerce_pending).toEqual([expect.objectContaining({ id: ask.request_id, by: manager.email })]);
    expect((await decide(ask.request_id, manager.token)).status).toBe(403);   // a manager cannot approve it
    expect((await decide(ask.request_id, adminToken)).status).toBe(200);     // and refusing them did not use it up
    expect((await scopes()).sort()).toEqual([...all].sort());
  });

  test('orders become quotes once, however often BeC-P repeats the request', async () => {
    const order = { client_name: `E2E Shop ${tag} (shop-${tag}@e2e-buyer.test)`, client_email: `shop-${tag}@e2e-buyer.test`, reference: `ORD-${tag}`, site_id: `site-${tag}`, items: [{ item_name: 'Test item', quantity: 2, rate: 50 }] };
    const a = await shop('/api/public/quotes', order);
    expect(a.status, await a.clone().text()).toBe(200);
    const first = await a.json();
    cleanup.add(async () => {
      await admin().from('quotation_items').delete().eq('quotation_id', first.quote_id); await admin().from('status_logs').delete().eq('quotation_id', first.quote_id);
      await admin().from('quotations').delete().eq('id', first.quote_id); await admin().from('clients').delete().eq('tenant_id', actor.tenantId).eq('company_name', order.client_name);
    });
    const again = await (await shop('/api/public/quotes', order)).json();
    expect(again).toMatchObject({ qn_number: first.qn_number, quote_id: first.quote_id, existed: true });
  });

  test('stock sheet, shop automations and the stage webhook', async () => {
    const inv = await shop('/api/public/integration', { action: 'inventory', columns: ['SKU', 'Name', 'Stock'], rows: [['S1', 'Test item', '4']] });
    expect(inv.status, await inv.clone().text()).toBe(200);
    expect((await (await shop('/api/public/integration', { action: 'inventory', columns: ['SKU', 'Name', 'Stock'], rows: [['S1', 'Test item', '3'], ['S2', 'Other', '9']] })).json()).rows).toBe(2);
    const auto = await shop('/api/public/integration', { action: 'automations' });
    expect(auto.status, await auto.clone().text()).toBe(200);
    const installed = await auto.json();
    const ids = installed.automations;
    expect(Object.keys(ids).sort()).toEqual(['email_reply', 'enquiry_received', 'order_cancelled', 'order_confirmed', 'order_shipped']);
    // they email customers: made switched off, with one request in Permissions to switch them on
    expect(installed).toMatchObject({ pending: true, request_id: expect.any(String) });
    const enabled = async () => ((await admin().from('master_data').select('metadata').in('id', Object.values(ids))).data || []).map((r: any) => r.metadata.enabled);
    expect(await enabled()).toEqual([false, false, false, false, false]);
    expect((await shop(`/api/public/automations/${ids.order_shipped}`, {})).status).toBe(409);   // off until approved
    // asking again does not add a second request
    expect((await (await shop('/api/public/integration', { action: 'automations' })).json()).request_id).toBe(installed.request_id);
    const { data: req } = await admin().from('master_data').select('metadata').eq('id', installed.request_id).single();
    expect((req!.metadata as any).action.kind).toBe('ecommerce_automations');
    expect((await decide(installed.request_id, adminToken)).status).toBe(200);
    expect(await enabled()).toEqual([true, true, true, true, true]);
    // the AI reply automation drafts only for website orders
    const { data: reply } = await admin().from('master_data').select('metadata').eq('id', ids.email_reply).single();
    expect((reply!.metadata as any).conditions).toEqual([{ field: 'source', op: 'eq', value: 'website' }]);
    // it may run only the automations it set up
    const { data: other } = await admin().from('master_data').insert({ tenant_id: actor.tenantId, category: 'workflow', label: `E2E other ${tag}`, metadata: { enabled: true, trigger: { type: 'webhook.in' }, conditions: [], actions: [] } }).select('id').single();
    cleanup.add(async () => { await admin().from('master_data').delete().eq('id', other!.id); });
    expect((await shop(`/api/public/automations/${other!.id}`, {})).status).toBe(403);
    const hook = await (await shop('/api/public/integration', { action: 'webhook', url: 'https://example.com/becp-stages' })).json();
    expect(hook.secret).toMatch(/^bgs_/);
  });

  test('taking a permission back, then disconnecting, shuts it out at once', async () => {
    const r = await (await plugins({ action: 'scopes', scopes: ['inventory'] })).json();
    expect(r).toMatchObject({ applied: true, scopes: ['inventory'] });
    expect((await shop('/api/public/quotes', { client_name: 'x' })).status).toBe(403);
    expect((await shop('/api/public/integration', { action: 'automations' })).status).toBe(403);
    expect((await plugins({ enabled: false })).status).toBe(200);
    expect((await shop('/api/public/integration')).status).toBe(401);
  });
});
