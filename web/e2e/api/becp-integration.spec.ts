import { test, expect } from '@playwright/test';
import crypto from 'crypto';
import http from 'http';
import type { AddressInfo } from 'net';
import { createClient } from '@supabase/supabase-js';
import { admin, resolveActor, Actor, Cleanup, waitFor } from '../helpers/db';
import { ENV, runTag, need } from '../helpers/env';
import { userToken, authed } from '../helpers/agent';

/**
 * Bloomgard for eCommerce (BeC-P), exactly as BeC-P calls the CMA: one CMA sign-in for both apps,
 * a connection key with permissions (an admin grants them; a manager's choice waits in Permissions),
 * website orders as quotes without duplicates, the Shop inventory sheet, the shop automations and
 * the stage webhook. Every call is checked against what is granted at that moment.
 */
test.describe.serial('BeC-P integration', () => {
  let actor: Actor; let tag: string; let adminToken: string; let key = ''; let orderQn = '';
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
    orderQn = first.qn_number;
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
    // that approval is the permission: no step then waits for an OK per email
    const steps = ((await admin().from('master_data').select('metadata').in('id', Object.values(ids))).data || []).flatMap((r: any) => r.metadata.actions);
    expect(steps.filter((a: any) => a.approval)).toEqual([]);
    // an order emails the customer the shop's bill only, never the CMA's own quote link; the record lands in Done
    const ran = await shop(`/api/public/automations/${ids.order_confirmed}`, { qn: orderQn, order_no: `ORD-${tag}`, invoice_url: `https://shop.example/invoice/${tag}` });
    expect(ran.status, await ran.clone().text()).toBe(200);
    const mail = await waitFor(async () => {
      const { data } = await admin().from('master_data').select('metadata').eq('tenant_id', actor.tenantId).eq('category', 'outbound_email').eq('label', `Your order ORD-${tag}`);
      return data?.length ? data[0] : null;
    });
    cleanup.add(async () => { await admin().from('master_data').delete().eq('tenant_id', actor.tenantId).eq('category', 'outbound_email').eq('label', `Your order ORD-${tag}`); });
    const text = JSON.stringify(mail);
    expect(text).toContain(`https://shop.example/invoice/${tag}`);
    expect(text).not.toMatch(/\/q\//);
    const { data: record } = await admin().from('master_data').select('label, metadata').eq('tenant_id', actor.tenantId).eq('category', 'task').like('label', `Order ORD-${tag}%`);
    expect(record).toEqual([expect.objectContaining({ metadata: expect.objectContaining({ status: 'done' }) })]);
    cleanup.add(async () => { await admin().from('master_data').delete().eq('tenant_id', actor.tenantId).eq('category', 'task').like('label', `Order ORD-${tag}%`); });

    // the AI reply automation answers only for website orders
    const { data: reply } = await admin().from('master_data').select('metadata').eq('id', ids.email_reply).single();
    expect((reply!.metadata as any).conditions).toEqual([{ field: 'source', op: 'eq', value: 'website' }]);
    // it may run only the automations it set up
    const { data: other } = await admin().from('master_data').insert({ tenant_id: actor.tenantId, category: 'workflow', label: `E2E other ${tag}`, metadata: { enabled: true, trigger: { type: 'webhook.in' }, conditions: [], actions: [] } }).select('id').single();
    cleanup.add(async () => { await admin().from('master_data').delete().eq('id', other!.id); });
    expect((await shop(`/api/public/automations/${other!.id}`, {})).status).toBe(403);
    const hook = await (await shop('/api/public/integration', { action: 'webhook', url: 'https://example.com/becp-stages' })).json();
    expect(hook.secret).toMatch(/^bgs_/);
  });

  test('Bloomgard AI reads and changes the shop through BeC-P, signed, and only for managers', async () => {
    test.skip(!/localhost|127\.0\.0\.1/.test(ENV.baseUrl), 'needs a local mock shop the CMA can reach');
    // a mock BeC-P: checks every signature, keeps products in memory, records who asked
    let secret = '';
    const seen: Array<{ method: string; path: string; actor: string; role: string }> = [];
    const products: any[] = [{ sku: 'SAMPLE-1', name: 'Sample product', category: 'Samples', unit: 'PCS', price: 499, stock: 10, active: true }];
    const server = http.createServer((req, res) => {
      let raw = '';
      req.on('data', (c) => (raw += c));
      req.on('end', () => {
        const send = (status: number, body: any) => { res.writeHead(status, { 'Content-Type': 'application/json' }); res.end(JSON.stringify(body)); };
        const ts = String(req.headers['x-bloomgard-timestamp'] || '');
        const who = `${req.headers['x-bloomgard-actor']}.${req.headers['x-bloomgard-role']}`;
        const want = crypto.createHmac('sha256', secret).update(`${ts}.${req.method}.${req.url}.${who}.${raw}`).digest('hex');
        if (req.headers['x-bloomgard-signature'] !== `sha256=${want}` || Math.abs(Date.now() / 1000 - Number(ts)) > 300) return send(401, { error: 'Bad signature.' });
        const role = String(req.headers['x-bloomgard-role']);
        seen.push({ method: req.method!, path: req.url!, actor: String(req.headers['x-bloomgard-actor']), role });
        const u = new URL(req.url!, 'http://x');
        const path = u.pathname.replace(/^\/cma-api\/site1/, '');
        if (req.method === 'GET' && path === '/products') return send(200, { products: products.filter((p) => !u.searchParams.get('q') || JSON.stringify(p).toLowerCase().includes(u.searchParams.get('q')!.toLowerCase())) });
        if (req.method === 'POST' && role === 'agent') return send(403, { error: 'Only managers and admins can change products.' });
        if (req.method === 'POST' && path === '/products') { const p = { sku: `SKU-${products.length + 1}`, active: true, ...JSON.parse(raw) }; products.push(p); return send(200, { product: p }); }
        const m = path.match(/^\/products\/(.+)$/);
        if (req.method === 'POST' && m) { const p = products.find((x) => x.sku === decodeURIComponent(m[1])); if (!p) return send(404, { error: 'No such product.' }); Object.assign(p, JSON.parse(raw)); return send(200, { product: p }); }
        send(404, { error: 'Not found.' });
      });
    });
    await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
    const base = `http://localhost:${(server.address() as AddressInfo).port}/cma-api/site1`;
    const exec = (kind: string, payload: any, token = adminToken) => fetch(url('/api/agent/execute'), { method: 'POST', headers: authed(token) as any, body: JSON.stringify({ kind, payload }) });
    try {
      // before BeC-P gives its address, the AI says the shop is not connected
      const early = await (await exec('shop_add_product', { name: 'X', price: 1 })).json();
      expect(early.error).toMatch(/not connected/i);

      const reg = await (await shop('/api/public/integration', { action: 'api', url: base })).json();
      expect(reg.secret).toMatch(/^bga_/);
      secret = reg.secret;
      expect((await shop('/api/public/integration', { action: 'api', url: 'http://evil.example/x' })).status).toBe(400);   // https only
      // the secret never reaches the browser
      const listed = JSON.stringify(await (await fetch(url('/api/plugins'), { headers: authed(adminToken) as any })).json());
      expect(listed).not.toContain(secret);

      // an admin adds a product (after pressing Confirm in the chat), signed and named
      const add = await (await exec('shop_add_product', { name: `E2E Mug ${tag}`, price: 249.5, stock: 7, unit: 'PCS' })).json();
      expect(add.ok).toBe(true);
      expect(add.message).toContain(`E2E Mug ${tag}`);
      expect(products.find((p) => p.name === `E2E Mug ${tag}`)).toMatchObject({ price: 249.5, stock: 7 });
      expect(seen.at(-1)).toMatchObject({ method: 'POST', actor: actor.email, role: 'admin' });

      // a manager changes the price; the CMA looks the product up first
      const upd = await (await exec('shop_update_product', { sku: 'SAMPLE-1', price: 599 }, manager.token)).json();
      expect(upd.ok).toBe(true);
      expect(products[0].price).toBe(599);
      expect(seen.slice(-2).map((x) => x.method)).toEqual(['GET', 'POST']);
      expect(seen.at(-1)).toMatchObject({ actor: manager.email, role: 'manager' });

      // nonsense is refused before anything is sent
      expect((await (await exec('shop_update_product', { sku: 'SAMPLE-1', stock: -3 })).json()).error).toMatch(/whole number/);
      expect((await (await exec('shop_update_product', { sku: 'NOPE-9', price: 1 })).json()).error).toMatch(/no product/i);

      // a new secret (BeC-P reconnecting) makes the old one useless
      const again = await (await shop('/api/public/integration', { action: 'api', url: base })).json();
      expect(again.secret).not.toBe(secret);
      expect((await (await exec('shop_update_product', { sku: 'SAMPLE-1', price: 1 })).json()).error).toMatch(/bad signature/i);
      // the owner switches Bloomgard AI off in BeC-P: the CMA forgets the address and says so
      expect((await shop('/api/public/integration', { action: 'api', url: null })).status).toBe(200);
      expect((await (await exec('shop_update_product', { sku: 'SAMPLE-1', price: 1 })).json()).error).toMatch(/not connected/i);
    } finally {
      server.close();
    }
  });

  test('taking a permission back, then disconnecting, shuts it out at once', async () => {
    const r = await (await plugins({ action: 'scopes', scopes: ['inventory'] })).json();
    expect(r).toMatchObject({ applied: true, scopes: ['inventory'] });
    expect((await shop('/api/public/quotes', { client_name: 'x' })).status).toBe(403);
    expect((await shop('/api/public/integration', { action: 'automations' })).status).toBe(403);
    const { data: p } = await admin().from('master_data').select('metadata').eq('tenant_id', actor.tenantId).eq('category', 'plugin').contains('metadata', { type: 'ecommerce' }).single();
    const flows = Object.values((p!.metadata as any).config.automations || {}) as string[];
    expect((await plugins({ enabled: false })).status).toBe(200);
    expect((await shop('/api/public/integration')).status).toBe(401);
    // its shop automations go off with it, so a shop moved to the plugin framework never answers twice
    const on = ((await admin().from('master_data').select('metadata').in('id', flows)).data || []).map((r: any) => r.metadata.enabled);
    expect(flows.length).toBe(5);
    expect(on).toEqual([false, false, false, false, false]);
  });
});
