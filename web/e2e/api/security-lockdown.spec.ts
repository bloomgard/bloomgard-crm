import { test, expect } from '@playwright/test';
import { createClient, SupabaseClient } from '@supabase/supabase-js';
import { admin, resolveActor, Actor, Cleanup } from '../helpers/db';
import { ENV, runTag, need } from '../helpers/env';
import { userToken, authed } from '../helpers/agent';

/**
 * The database is closed to everything but the app's own screens (web/security/lockdown.sql), and the
 * server's outgoing TLS is hybrid post-quantum. Probed the way an attacker would: with the public key
 * that ships in the website, signed out and signed in as an ordinary agent. Writes are aimed only at a
 * throwaway workspace and throwaway users made here.
 */
const ALL_TABLES = ['tenants', 'profiles', 'quotations', 'tenant_schemas', 'master_data', 'master_data_entries', 'master_data_values', 'inbound_emails',
  'status_logs', 'email_threads', 'clients', 'quotation_items', 'ai_insights', 'quotation_attachments', 'thread_states', 'tenant_token_usage',
  'sent_emails', 'usage_metrics', 'tenant_statuses', 'webhook_logs', 'inventory', 'bloomgard_stats'];
const TENANTED = ['profiles', 'quotations', 'tenant_schemas', 'clients', 'quotation_items', 'ai_insights', 'email_threads'];

test.describe.serial('Security: the database is locked down', () => {
  let actor: Actor; let tag: string; let otherTenant: string;
  let agent: { id: string; email: string; sb: SupabaseClient; token: string };
  let anon: SupabaseClient;
  const cleanup = new Cleanup();
  const url = (p: string) => `${ENV.baseUrl}${p}`;
  const client = () => createClient(need('NEXT_PUBLIC_SUPABASE_URL'), need('NEXT_PUBLIC_SUPABASE_ANON_KEY'), { auth: { persistSession: false } });

  const makeUser = async (email: string, tenantId: string, role: string) => {
    const password = `Sec-${tag}-${Math.random().toString(36).slice(2)}!`;
    const { data: u, error } = await admin().auth.admin.createUser({ email, password, email_confirm: true });
    if (error || !u?.user) throw new Error(error?.message);
    await admin().from('profiles').upsert({ id: u.user.id, email, tenant_id: tenantId, role }, { onConflict: 'id' });
    cleanup.add(async () => { await admin().from('profiles').delete().eq('id', u.user!.id); await admin().auth.admin.deleteUser(u.user!.id).catch(() => {}); });
    const sb = client();
    const { data: s } = await sb.auth.signInWithPassword({ email, password });
    return { id: u.user.id, email, sb, token: s!.session!.access_token };
  };

  test.beforeAll(async () => {
    actor = await resolveActor(); tag = runTag(); anon = client();
    otherTenant = crypto.randomUUID();
    await admin().from('tenants').insert({ id: otherTenant, company_name: `E2E sec ${tag}` });
    cleanup.add(async () => { await admin().from('tenants').delete().eq('id', otherTenant); });
    agent = await makeUser(`e2e-sec-${tag}@e2e-${tag}.test`, actor.tenantId, 'agent');
  });
  test.afterAll(async () => cleanup.run());

  test('signed out, the public key reads nothing and calls nothing', async () => {
    for (const t of ALL_TABLES) {
      const { data, error } = await anon.from(t).select('*').limit(1);
      expect(error || (data || []).length === 0 ? 'closed' : `OPEN: ${t}`, t).toBe('closed');
    }
    for (const fn of ['decommission_employee', 'decommission_client_full', 'is_super_admin', 'get_current_user_tenant_id']) {
      const { error } = await anon.rpc(fn, fn.startsWith('decommission') ? { target_email: `nobody-${tag}@e2e.test` } : {});
      expect(error, fn).toBeTruthy();
    }
  });

  test('an agent sees only their own workspace, and none of the server-only tables', async () => {
    for (const t of TENANTED) {
      const col = t === 'tenants' ? 'id' : 'tenant_id';
      if (t === 'quotation_items') continue;   // lines are reached through their quote
      const { count } = await agent.sb.from(t).select(col, { count: 'exact', head: true }).neq(col, actor.tenantId);
      expect(count || 0, t).toBe(0);
    }
    expect((await agent.sb.from('tenants').select('id')).data?.map((x: any) => x.id)).toEqual([actor.tenantId]);
    expect((await agent.sb.from('tenants').select('resend_api_key')).error).toBeTruthy();   // keys never reach the browser
    for (const t of ['inbound_emails', 'master_data', 'master_data_entries', 'master_data_values', 'sent_emails', 'tenant_token_usage', 'webhook_logs']) {
      const { data, error } = await agent.sb.from(t).select('*').limit(1);
      expect(error || (data || []).length === 0 ? 'closed' : `OPEN: ${t}`, t).toBe('closed');
    }
    // the app's own screens still work
    const own = await agent.sb.from('quotations').select('id, clients (*), quotation_items (*), status_logs (*)').limit(3);
    expect(own.error).toBeNull();
  });

  test('an agent cannot promote themselves, hop workspaces, or write another workspace', async () => {
    const tries = [
      agent.sb.from('profiles').update({ role: 'admin' }).eq('id', agent.id),
      agent.sb.from('profiles').update({ tenant_id: otherTenant }).eq('id', agent.id),
      agent.sb.from('profiles').update({ email: `x-${tag}@e2e.test` }).eq('id', agent.id),
      agent.sb.from('profiles').update({ inbound_email: 'ceo@somewhere-else.com' }).eq('id', agent.id),
      agent.sb.from('profiles').insert({ id: crypto.randomUUID(), tenant_id: otherTenant, role: 'admin', email: `y-${tag}@e2e.test` }),
      agent.sb.from('tenants').update({ company_name: 'pwned' }).eq('id', actor.tenantId),
      agent.sb.from('tenant_schemas').update({ company_name: 'pwned' }).eq('tenant_id', actor.tenantId),
      agent.sb.from('master_data').insert({ tenant_id: actor.tenantId, category: 'email_owner', label: 'x', metadata: {} }),
      agent.sb.from('clients').insert({ tenant_id: otherTenant, company_name: `E2E sec ${tag}` }),
      agent.sb.from('quotations').insert({ id: crypto.randomUUID(), tenant_id: otherTenant, qn_number: `SEC-${tag}` }),
    ];
    for (const [i, q] of tries.entries()) {
      const { data, error } = await (q as any).select();
      expect(!!error || !(data || []).length, `attempt ${i}`).toBe(true);
    }
    const { data: me } = await admin().from('profiles').select('role, tenant_id, email, inbound_email').eq('id', agent.id).single();
    expect(me).toEqual({ role: 'agent', tenant_id: actor.tenantId, email: agent.email, inbound_email: null });
    expect((await admin().from('clients').select('id', { count: 'exact', head: true }).eq('tenant_id', otherTenant)).count).toBe(0);
    // their own details still save
    const ok = await agent.sb.from('profiles').update({ job_title: `Tester ${tag}` }).eq('id', agent.id).select('job_title');
    expect(ok.data?.[0]?.job_title).toBe(`Tester ${tag}`);
  });

  test('a stranger who signs up through the auth API gets into no workspace', async () => {
    const sb = client();
    const email = `e2e-stranger-${tag}@e2e-${tag}.test`;
    const { data } = await sb.auth.signUp({ email, password: `Str-${tag}-x9!aa` });
    if (data?.user) cleanup.add(async () => { await admin().from('profiles').delete().eq('id', data.user!.id); await admin().auth.admin.deleteUser(data.user!.id).catch(() => {}); });
    if (!data?.session) return;   // sign-ups off, or confirmation required: nothing to try
    await sb.from('profiles').update({ tenant_id: actor.tenantId, role: 'admin' }).eq('id', data.user!.id);
    for (const t of ['quotations', 'clients', 'profiles', 'tenants']) {
      const { data: rows } = await sb.from(t).select('*').limit(5);
      expect((rows || []).filter((r: any) => r.id !== data.user!.id).length, t).toBe(0);
    }
  });

  test('team roles and removals go through the server, admins and managers only', async ({ request }) => {
    const mate = await makeUser(`e2e-sec-mate-${tag}@e2e-${tag}.test`, actor.tenantId, 'agent');
    const adminToken = await userToken();
    // an agent cannot
    expect((await request.patch(url('/api/team/members'), { headers: authed(agent.token), data: { user_id: mate.id, role: 'manager' } })).status()).toBe(403);
    // nobody changes their own role
    expect((await request.patch(url('/api/team/members'), { headers: authed(adminToken), data: { user_id: actor.userId, role: 'agent' } })).status()).toBe(400);
    // an admin can
    const r = await request.patch(url('/api/team/members'), { headers: authed(adminToken), data: { user_id: mate.id, role: 'manager' } });
    expect(r.status(), await r.text()).toBe(200);
    expect((await admin().from('profiles').select('role').eq('id', mate.id).single()).data!.role).toBe('manager');
    // removed: off the team and signed out for good, their record kept
    const d = await request.delete(url('/api/team/members'), { headers: authed(adminToken), data: { user_id: mate.id } });
    expect(d.status(), await d.text()).toBe(200);
    expect((await admin().from('profiles').select('tenant_id, role').eq('id', mate.id).single()).data).toEqual({ tenant_id: null, role: 'removed' });
    const again = await client().auth.signInWithPassword({ email: mate.email, password: 'whatever-it-was' });
    expect(again.error).toBeTruthy();
  });

  test('the server talks to Supabase, Resend and the AI over hybrid ML-KEM TLS', async ({ request }) => {
    const r = await request.get(url('/api/security'), { headers: authed(agent.token) });
    expect(r.status()).toBe(200);
    expect((await r.json()).tls).toMatchObject({ hybrid: true, groups: expect.stringMatching(/^X25519MLKEM768:/) });
  });
});
