import { test, expect } from '@playwright/test';
import { admin, resolveActor, Actor, Cleanup } from '../helpers/db';
import { ENV, protectionHeaders, runTag } from '../helpers/env';
import { DUMMY_RECIPIENT as WEB_TEST_RECIPIENT } from '../helpers/env';
import { userToken, authed } from '../helpers/agent';

/**
 * Plugins: the catalogue, config validation and redaction, the Inbound API that lets another system
 * create quotes with a private token, and the accounting export. The workspace's own plugin records
 * are snapshotted first and put back afterwards.
 */
test.describe.serial('Plugins', () => {
  let actor: Actor; let tag: string; let token: string;
  let saved: any[] = [];
  const cleanup = new Cleanup();
  const url = (p: string) => `${ENV.baseUrl}${p}`;

  test.beforeAll(async () => {
    actor = await resolveActor(); tag = runTag(); token = await userToken();
    const { data } = await admin().from('master_data').select('*').eq('tenant_id', actor.tenantId).eq('category', 'plugin');
    saved = data || [];
  });
  test.afterAll(async () => {
    await cleanup.run();
    await admin().from('master_data').delete().eq('tenant_id', actor.tenantId).eq('category', 'plugin');
    if (saved.length) await admin().from('master_data').insert(saved);
  });

  test('the catalogue lists the plugins that work today, and nothing that needs an outside account', async ({ request }) => {
    const res = await request.get(url('/api/plugins'), { headers: authed(token) });
    expect(res.status(), await res.text()).toBe(200);
    const out = await res.json();
    expect(out.plugins.map((p: any) => p.type).sort()).toEqual(['accounting_export', 'ecommerce', 'inbound_api', 'slack', 'webhook']);
    expect(out.events.length).toBeGreaterThan(3);

    const wa = await request.post(url('/api/plugins'), { headers: authed(token), data: { type: 'whatsapp', enabled: true } });
    expect(wa.status()).toBe(400);

    const anon = await request.get(url('/api/plugins'), { headers: protectionHeaders() });
    expect(anon.status()).toBe(401);
  });

  test('a webhook needs https, gets a signing secret, and never shows it in full', async ({ request }) => {
    const plain = await request.post(url('/api/plugins'), { headers: authed(token), data: { type: 'webhook', enabled: true, config: { url: 'http://example.com/hook' } } });
    expect(plain.status()).toBe(400);
    expect((await plain.json()).error).toMatch(/https/i);

    const slack = await request.post(url('/api/plugins'), { headers: authed(token), data: { type: 'slack', config: { url: 'https://example.com/not-slack' } } });
    expect(slack.status()).toBe(400);
    expect((await slack.json()).error).toMatch(/hooks\.slack\.com/);

    const ok = await request.post(url('/api/plugins'), { headers: authed(token), data: { type: 'webhook', enabled: false, config: { url: `https://example.com/bloomgard-${tag}` }, events: ['quote.created'] } });
    expect(ok.status(), await ok.text()).toBe(200);
    const plugin = (await ok.json()).plugin;
    expect(plugin.config.url).toBe(`https://example.com/bloomgard-${tag}`);
    expect(plugin.config.secret).toMatch(/^••••.{4}$/);
    expect(plugin.events).toEqual(['quote.created']);

    const { data: raw } = await admin().from('master_data').select('metadata').eq('tenant_id', actor.tenantId).eq('category', 'plugin').contains('metadata', { type: 'webhook' }).single();
    // stored encrypted when the server has CMA_SECRETS_KEY, which it says in the plugin spec
    const sealed = (await (await request.get(url('/api/public/plugin/spec'))).json()).security?.secrets_encrypted_at_rest;
    expect(String(raw!.metadata.config.secret)).toMatch(sealed ? /^enc:v1:/ : /^bgs_/);

    const list = await (await request.get(url('/api/plugins'), { headers: authed(token) })).json();
    const wh = list.plugins.find((p: any) => p.type === 'webhook');
    expect(JSON.stringify(wh)).not.toContain(raw!.metadata.config.secret);
  });

  test('the Inbound API creates a quote from another system, and refuses a bad token', async ({ request }) => {
    const rot = await request.post(url('/api/plugins'), { headers: authed(token), data: { type: 'inbound_api', action: 'rotate' } });
    expect(rot.status(), await rot.text()).toBe(200);
    const { token: apiToken } = await rot.json();
    expect(apiToken).toMatch(/^bgk_/);

    const list = await (await request.get(url('/api/plugins'), { headers: authed(token) })).json();
    const inbound = list.plugins.find((p: any) => p.type === 'inbound_api');
    expect(inbound.state.enabled).toBe(true);
    expect(JSON.stringify(inbound)).not.toContain(apiToken);
    expect(inbound.state.config.token_last4).toBe(apiToken.slice(-4));

    const bad = await request.post(url('/api/public/quotes'), { headers: { ...protectionHeaders(), Authorization: 'Bearer bgk_not-a-real-token-at-all-xxxxxx' }, data: { client_name: 'X' } });
    expect(bad.status()).toBe(401);
    const missing = await request.post(url('/api/public/quotes'), { headers: { ...protectionHeaders(), Authorization: `Bearer ${apiToken}` }, data: { client_email: 'x@y.test' } });
    expect(missing.status()).toBe(400);

    const client = `E2E Api Co ${tag}`;
    const res = await request.post(url('/api/public/quotes'), {
      headers: { ...protectionHeaders(), Authorization: `Bearer ${apiToken}` },
      data: { client_name: client, client_email: `buyer-${tag}@e2e-buyer.test`, message: `Need samples ${tag}`, items: [{ item_name: `E2E Widget ${tag}`, quantity: 12 }] },
    });
    expect(res.status(), await res.text()).toBe(200);
    const { qn_number, quote_id } = await res.json();
    expect(qn_number).toMatch(/^QN-/);
    cleanup.add(async () => {
      const { data: q } = await admin().from('quotations').select('client_id').eq('id', quote_id).maybeSingle();
      await admin().from('status_logs').delete().eq('quotation_id', quote_id);
      await admin().from('email_threads').delete().eq('quote_id', quote_id);
      await admin().from('quotation_items').delete().eq('quotation_id', quote_id);
      await admin().from('quotations').delete().eq('id', quote_id);
      if (q?.client_id) await admin().from('clients').delete().eq('id', q.client_id);
    });

    const { data: q } = await admin().from('quotations').select('tenant_id, status, custom_metadata').eq('id', quote_id).single();
    expect(q!.tenant_id).toBe(actor.tenantId);
    expect(q!.status).toBe('Inquiry');
    expect(q!.custom_metadata.source).toBe('inbound_api');
    const { data: items } = await admin().from('quotation_items').select('item_name, quantity').eq('quotation_id', quote_id);
    expect(items).toEqual([expect.objectContaining({ item_name: `E2E Widget ${tag}`, quantity: 12 })]);

    // turning it off stops the token working
    await request.post(url('/api/plugins'), { headers: authed(token), data: { type: 'inbound_api', enabled: false } });
    const off = await request.post(url('/api/public/quotes'), { headers: { ...protectionHeaders(), Authorization: `Bearer ${apiToken}` }, data: { client_name: client } });
    expect(off.status()).toBe(401);
  });

  test('the accounting export is a CSV of approved quotes, for managers', async ({ request }) => {
    const res = await request.get(url('/api/plugins/export'), { headers: authed(token) });
    expect(res.status(), await res.text()).toBe(200);
    expect(res.headers()['content-type']).toMatch(/text\/csv/);
    expect(res.headers()['content-disposition']).toMatch(/bloomgard-approved-\d{4}-\d{2}-\d{2}\.csv/);
    const text = await res.text();
    expect(text.replace(/^﻿/, '').split('\r\n')[0]).toBe('Date,Quote No,Client,Contact,Email,Item Code,Item,Qty,Unit,Rate,Line Amount,Quote Subtotal,Status,Billed by');
    for (const line of text.split('\r\n').slice(1).filter(Boolean)) expect(line).toMatch(/,Approved,("[^"]*"|[^,]*)$/);   // then "Billed by"

    const badDate = await request.get(url('/api/plugins/export?from=yesterday'), { headers: authed(token) });
    expect(badDate.status()).toBe(400);
    const anon = await request.get(url('/api/plugins/export'), { headers: protectionHeaders() });
    expect(anon.status()).toBe(401);
  });
});

// Same file on purpose: both describes swap the workspace's API token and put it back, so they
// must never run at the same time.
/**
 * A website sends an order through the Inbound API; an automation tags it and prepares the
 * customer's quote link; colour tags can be set by the API, the AI and automations. The
 * workspace's own plugin records (its real API token) are put back afterwards.
 */
test.describe.serial('Website orders and colour tags', () => {
  let actor: Actor; let token: string; let tag: string; let apiToken = '';
  let saved: any[] = [];
  const made: { workflows: string[]; quotes: string[] } = { workflows: [], quotes: [] };
  const url = (p: string) => `${ENV.baseUrl}${p}`;
  const store = (kind: string) => admin().from('master_data').select('id, label, metadata').eq('tenant_id', actor.tenantId).eq('category', kind);

  test.beforeAll(async ({ request }) => {
    actor = await resolveActor(); token = await userToken(); tag = runTag();
    saved = (await admin().from('master_data').select('*').eq('tenant_id', actor.tenantId).eq('category', 'plugin')).data || [];
    const rot = await request.post(url('/api/plugins'), { headers: authed(token), data: { type: 'inbound_api', action: 'rotate' } });
    apiToken = (await rot.json()).token;
  });
  test.afterAll(async () => {
    for (const id of made.workflows) {
      await admin().from('master_data').delete().eq('tenant_id', actor.tenantId).eq('id', id);
      await admin().from('master_data').delete().eq('tenant_id', actor.tenantId).in('category', ['workflow_run', 'task']).or(`metadata->>workflow_id.eq.${id},metadata->>source_ref.eq.${id}`);
    }
    for (const id of made.quotes) {
      const { data: q } = await admin().from('quotations').select('client_id').eq('id', id).maybeSingle();
      await admin().from('status_logs').delete().eq('quotation_id', id);
      await admin().from('quotation_items').delete().eq('quotation_id', id);
      await admin().from('master_data').delete().eq('tenant_id', actor.tenantId).in('category', ['share', 'task']).eq('metadata->>quote_id', id);
      await admin().from('quotations').delete().eq('id', id);
      if (q?.client_id) await admin().from('clients').delete().eq('id', q.client_id);
    }
    await admin().from('master_data').delete().eq('tenant_id', actor.tenantId).eq('category', 'notification').like('label', `%${tag}%`);
    // the workspace's real token works again
    await admin().from('master_data').delete().eq('tenant_id', actor.tenantId).eq('category', 'plugin');
    if (saved.length) await admin().from('master_data').insert(saved);
  });

  const order = (request: any, data: any) => request.post(url('/api/public/quotes'), { headers: { ...protectionHeaders(), Authorization: `Bearer ${apiToken}` }, data });

  test('a bad tag or stage is refused with a clear message', async ({ request }) => {
    const t = await order(request, { client_name: `Shop ${tag}`, tag: 'pink' });
    expect(t.status()).toBe(400);
    expect((await t.json()).error).toMatch(/orange, blue, red/);
    const s = await order(request, { client_name: `Shop ${tag}`, status: 'Shipped' });
    expect(s.status()).toBe(400);
    expect((await s.json()).error).toMatch(/stages/);
  });

  test('an order from the website is tagged by an automation, and the customer link waits for an OK', async ({ request }) => {
    const wf = await request.post(url('/api/workflows'), { headers: authed(token), data: {
      name: `E2E ${tag} website orders`,
      workflow: {
        trigger: { type: 'quote.created' }, conditions: [{ field: 'source', op: 'eq', value: 'website' }, { field: 'reference', op: 'contains', value: tag }],
        actions: [
          { type: 'set_tag', params: { color: 'blue' } },
          { type: 'send_quote_link', params: { subject: 'Your order {{reference}}: {{qn}}' }, approval: true },
          { type: 'notify', params: { to: 'managers', title: `E2E ${tag} website order {{qn}} ({{tag}})` } },
        ],
      },
    } });
    expect(wf.status(), await wf.text()).toBe(200);
    const workflow = (await wf.json()).workflow;
    made.workflows.push(workflow.id);

    const res = await order(request, {
      client_name: `Shop ${tag}`, client_email: WEB_TEST_RECIPIENT, phone: '+91 90000 00000', address: 'Pune',
      reference: `ORD-${tag}`, status: 'Approved', tag: 'red',
      items: [{ item_name: `Website item ${tag}`, quantity: 3, rate: 1250, uom: 'PCS' }],
    });
    expect(res.status(), await res.text()).toBe(200);
    const out = await res.json();
    made.quotes.push(out.quote_id);
    expect(out).toMatchObject({ status: 'Approved', tag: 'red', items: 1 });

    const { data: q } = await admin().from('quotations').select('status, custom_fields, custom_metadata').eq('id', out.quote_id).single();
    expect(q!.status).toBe('Approved');
    expect(q!.custom_metadata).toMatchObject({ source: 'inbound_api', reference: `ORD-${tag}` });
    // the website's price is kept, not replaced by the catalogue
    const { data: items } = await admin().from('quotation_items').select('item_rate, quantity, uom').eq('quotation_id', out.quote_id);
    expect(items![0]).toMatchObject({ uom: 'PCS' });
    expect(Number(items![0].item_rate)).toBe(1250);
    // the automation: blue tag, a customer link waiting in Permissions, managers told
    expect(q!.custom_fields.color_tag).toBe('blue');
    const { data: tasks } = await store('task').contains('metadata', { source_ref: workflow.id });
    expect(tasks).toHaveLength(1);
    expect(tasks![0].metadata.action.kind).toBe('send_email');
    expect(tasks![0].metadata.action.payload.subject).toBe(`Your order ORD-${tag}: ${out.qn_number}`);
    expect(tasks![0].metadata.action.payload.body).toMatch(/\/q\/[A-Za-z0-9_-]{20,}/);
    const { data: notes } = await store('notification').like('label', `E2E ${tag} website order%`);
    expect(notes!.length).toBeGreaterThanOrEqual(1);
    expect(notes![0].label).toContain('(blue)');
  });

  test('the AI prepares a tag change that applies only when confirmed', async ({ request }) => {
    const qid = made.quotes[0];
    const { data: q } = await admin().from('quotations').select('qn_number').eq('id', qid).single();
    const res = await request.post(url('/api/agent/execute'), { headers: authed(token), data: { kind: 'set_quote_tag', payload: { qns: [q!.qn_number], color: 'purple' } } });
    expect(res.status(), await res.text()).toBe(200);
    expect((await admin().from('quotations').select('custom_fields').eq('id', qid).single()).data!.custom_fields.color_tag).toBe('purple');
    const bad = await request.post(url('/api/agent/execute'), { headers: authed(token), data: { kind: 'set_quote_tag', payload: { qns: [q!.qn_number], color: 'pink' } } });
    expect(bad.status()).toBeGreaterThanOrEqual(400);
  });

  test('another system starts an automation at its own address with the API token', async ({ request }) => {
    const wf = await request.post(url('/api/workflows'), { headers: authed(token), data: { name: `E2E ${tag} called`, workflow: { trigger: { type: 'webhook.in' }, conditions: [], actions: [{ type: 'notify', params: { to: 'managers', title: `E2E ${tag} order {{order_no}} for {{customer}}` } }] } } });
    expect(wf.status(), await wf.text()).toBe(200);
    const id = (await wf.json()).workflow.id;
    made.workflows.push(id);
    const call = (auth: string, body: any) => request.post(url(`/api/public/automations/${id}`), { headers: { ...protectionHeaders(), Authorization: `Bearer ${auth}`, 'Content-Type': 'application/json' }, data: body });
    expect((await call('bgk_not-a-real-token-at-all-xxxxxx', {})).status()).toBe(401);
    const res = await call(apiToken, { order_no: 'A-77', customer: 'Acme' });
    expect(res.status(), await res.text()).toBe(200);
    expect((await res.json()).ran).toBe(1);
    const { data: notes } = await store('notification').like('label', `E2E ${tag} order A-77 for Acme%`);
    expect(notes!.length).toBeGreaterThanOrEqual(1);
    const missing = await request.post(url(`/api/public/automations/00000000-0000-0000-0000-000000000000`), { headers: { ...protectionHeaders(), Authorization: `Bearer ${apiToken}`, 'Content-Type': 'application/json' }, data: {} });
    expect(missing.status()).toBe(404);
  });
});
