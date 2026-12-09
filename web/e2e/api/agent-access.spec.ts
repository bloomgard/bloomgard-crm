import { test, expect } from '@playwright/test';
import { createClient, SupabaseClient } from '@supabase/supabase-js';
import { admin, resolveActor, Actor, Cleanup } from '../helpers/db';
import { ENV, runTag, need } from '../helpers/env';
import { userToken, authed } from '../helpers/agent';
import { makeQuote, TestQuote } from '../helpers/fixtures';

/**
 * An admin decides, per agent, what they may see (Settings → User Access): quotes own / see all /
 * see and edit all, and company data none / read / read and edit. Quotes are enforced in the
 * database (security/agent-access.sql), company data by the server. Managers and admins see all.
 */
test.describe.serial('Agent access, set by an admin', () => {
  let actor: Actor; let tag: string; let q: TestQuote; let adminToken: string;
  let agent: { id: string; email: string; sb: SupabaseClient; token: string };
  const cleanup = new Cleanup();
  const url = (p: string) => `${ENV.baseUrl}${p}`;
  const setAccess = (access: any, token = adminToken) => fetch(url('/api/team/members'), { method: 'PATCH', headers: authed(token) as any, body: JSON.stringify({ user_id: agent.id, access }) });
  const seesQuote = async () => ((await agent.sb.from('quotations').select('id').eq('id', q.id)).data || []).length === 1;
  const canChangeQuote = async () => ((await agent.sb.from('quotations').update({ last_contact_date: new Date().toISOString() }).eq('id', q.id).select('id')).data || []).length === 1;

  test.beforeAll(async () => {
    actor = await resolveActor(); tag = runTag(); adminToken = await userToken();
    q = await makeQuote(actor, cleanup, `${tag}-acc`);   // the admin's quote, not the agent's
    const email = `e2e-acc-${tag}@e2e-${tag}.test`, password = `Acc-${tag}-x9!aa`;
    const { data: u, error } = await admin().auth.admin.createUser({ email, password, email_confirm: true });
    if (error || !u?.user) throw new Error(error?.message);
    await admin().from('profiles').upsert({ id: u.user.id, email, tenant_id: actor.tenantId, role: 'agent', full_name: `Acc ${tag}` }, { onConflict: 'id' });
    cleanup.add(async () => { await admin().from('profiles').delete().eq('id', u.user!.id); await admin().auth.admin.deleteUser(u.user!.id).catch(() => {}); });
    const sb = createClient(need('NEXT_PUBLIC_SUPABASE_URL'), need('NEXT_PUBLIC_SUPABASE_ANON_KEY'), { auth: { persistSession: false } });
    const { data: s } = await sb.auth.signInWithPassword({ email, password });
    agent = { id: u.user.id, email, sb, token: s!.session!.access_token };
  });
  test.afterAll(async () => cleanup.run());

  test('by default an agent sees only their own quotes and reads company data', async ({ request }) => {
    expect(await seesQuote()).toBe(false);
    const ov = await request.post(url('/api/agent/execute'), { headers: authed(agent.token), data: { kind: 'add_note', payload: { qn: q.qn, body: `x ${tag}` } } });
    expect(ov.status()).toBe(400);   // the AI cannot reach it either
    const sheets = await (await request.get(url('/api/datasheets'), { headers: authed(agent.token) })).json();
    expect(sheets.can_read).toBe(true);
    expect(sheets.can_edit).toBe(false);
    const make = await request.post(url('/api/datasheets'), { headers: authed(agent.token), data: { action: 'create', type: 'table', name: `E2E acc ${tag}` } });
    expect(make.status()).toBe(403);
  });

  test('only an admin sets it, and only on agents', async ({ request }) => {
    expect((await request.patch(url('/api/team/members'), { headers: authed(agent.token), data: { user_id: agent.id, access: { quotes: 'edit_all' } } })).status()).toBe(403);
    expect((await request.patch(url('/api/team/members'), { headers: authed(adminToken), data: { user_id: agent.id, access: { quotes: 'everything' } } })).status()).toBe(400);
  });

  test('see all: every quote readable, only their own changeable', async () => {
    expect((await setAccess({ quotes: 'view_all' })).status).toBe(200);
    expect(await seesQuote()).toBe(true);
    expect(await canChangeQuote()).toBe(false);
    const items = await agent.sb.from('quotation_items').insert({ quotation_id: q.id, item_name: 'x', quantity: 1 }).select('id');
    expect(items.data?.length || 0).toBe(0);
  });

  test('see and edit all: every quote changeable', async () => {
    expect((await setAccess({ quotes: 'edit_all' })).status).toBe(200);
    expect(await canChangeQuote()).toBe(true);
    expect((await setAccess({ quotes: 'own' })).status).toBe(200);
    expect(await seesQuote()).toBe(false);
  });

  test('company data none: only what the quote form needs; write: can add', async ({ request }) => {
    expect((await setAccess({ company: 'none' })).status).toBe(200);
    const sheets = await (await request.get(url('/api/datasheets'), { headers: authed(agent.token) })).json();
    expect(sheets.can_read).toBe(false);
    expect(sheets.sheets.every((s: any) => s.type === 'table')).toBe(true);           // no files listed
    expect(sheets.sheets.some((s: any) => s.tab_type === 'manual')).toBe(true);      // the catalogue the form needs
    const file = await request.get(url('/api/company-data?file=anything'), { headers: authed(agent.token) });
    expect(file.status()).toBe(403);
    const tool = await request.post(url('/api/agent/execute'), { headers: authed(agent.token), data: { kind: 'create_datasheet', payload: { name: `E2E acc ${tag}`, columns: ['a'], rows: [['1']] } } });
    expect([400, 403]).toContain(tool.status());
    const md = await request.get(url('/api/master-data?tabType=manual'), { headers: authed(agent.token) });
    expect(md.status()).toBe(200);                                                    // the quote form's dropdowns still load

    expect((await setAccess({ company: 'write' })).status).toBe(200);
    const make = await request.post(url('/api/datasheets'), { headers: authed(agent.token), data: { action: 'create', type: 'table', name: `E2E acc ${tag}` } });
    expect(make.status(), await make.text()).toBe(200);
    const made = await make.json();
    cleanup.add(async () => { await fetch(url('/api/datasheets'), { method: 'POST', headers: authed(adminToken) as any, body: JSON.stringify({ action: 'delete', id: made.id }) }); });
  });
});
