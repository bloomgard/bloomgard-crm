import { test, expect } from '@playwright/test';
import { createClient } from '@supabase/supabase-js';
import { admin, resolveActor, Actor, Cleanup } from '../helpers/db';
import { ENV, runTag, need } from '../helpers/env';
import { userToken, authed } from '../helpers/agent';

/**
 * Only an admin renames the workspace. Forwarding addresses are made by Bloomgard, never typed:
 * email name.profile name.workspace name.5 digits@inbound.bloomgard.co, one per person, kept once made.
 */
test.describe.serial('Workspace name and forwarding addresses', () => {
  let actor: Actor; let token: string; let tag: string;
  let mate: { id: string; email: string; token: string };
  const cleanup = new Cleanup();
  const url = (p: string) => `${ENV.baseUrl}${p}`;

  test.beforeAll(async () => {
    actor = await resolveActor(); token = await userToken(); tag = runTag();
    const { data: t } = await admin().from('tenants').select('company_name').eq('id', actor.tenantId).single();
    const { data: s } = await admin().from('tenant_schemas').select('company_name').eq('tenant_id', actor.tenantId).maybeSingle();
    cleanup.add(async () => {
      await admin().from('tenants').update({ company_name: t!.company_name }).eq('id', actor.tenantId);
      if (s) await admin().from('tenant_schemas').update({ company_name: s.company_name }).eq('tenant_id', actor.tenantId);
    });
    const email = `e2e-ws-${tag}@e2e-${tag}.test`; const password = `kora-${tag}-ws`;
    const { data: u, error } = await admin().auth.admin.createUser({ email, password, email_confirm: true });
    if (error || !u?.user) throw new Error(`teammate: ${error?.message}`);
    await admin().from('profiles').upsert({ id: u.user.id, email, tenant_id: actor.tenantId, role: 'agent', full_name: `Ravi Kumar ${tag}`, inbound_email: null }, { onConflict: 'id' });
    cleanup.add(async () => { await admin().from('profiles').delete().eq('id', u.user!.id); await admin().auth.admin.deleteUser(u.user!.id); });
    const sb = createClient(need('NEXT_PUBLIC_SUPABASE_URL'), need('NEXT_PUBLIC_SUPABASE_ANON_KEY'), { auth: { persistSession: false } });
    const { data: ses } = await sb.auth.signInWithPassword({ email, password });
    mate = { id: u.user.id, email, token: ses!.session!.access_token };
  });
  test.afterAll(async () => cleanup.run());

  test('only an admin renames the workspace', async ({ request }) => {
    const name = `Bloomgard E2E ${tag}`;
    const no = await request.patch(url('/api/workspace'), { headers: authed(mate.token), data: { company_name: name } });
    expect(no.status()).toBe(403);
    for (const bad of ['', ' x ', 'y'.repeat(81)]) {
      const r = await request.patch(url('/api/workspace'), { headers: authed(token), data: { company_name: bad } });
      expect(r.status(), JSON.stringify(bad)).toBe(400);
    }
    const ok = await request.patch(url('/api/workspace'), { headers: authed(token), data: { company_name: `  ${name}  ` } });
    expect(ok.status(), await ok.text()).toBe(200);
    expect((await admin().from('tenants').select('company_name').eq('id', actor.tenantId).single()).data!.company_name).toBe(name);
  });

  test('a forwarding address is made, unique, and kept; nobody can choose one', async ({ request }) => {
    const { data: t } = await admin().from('tenants').select('company_name').eq('id', actor.tenantId).single();
    const company = String(t!.company_name).toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 16).replace(/-+$/, '');
    const local = `e2e-ws-${tag}`.slice(0, 16).replace(/-+$/, '');
    const name = `ravi-kumar-${tag}`.slice(0, 20).replace(/-+$/, '');
    const made = await request.post(url('/api/forwarding-address'), { headers: authed(mate.token), data: {} });
    expect(made.status(), await made.text()).toBe(200);
    const first = await made.json();
    expect(first.created).toBe(true);
    expect(first.address).toBe(first.address.toLowerCase());
    expect(first.address.startsWith(`${local}.${name}.${company}.`)).toBe(true);
    expect(first.address).toMatch(/\.\d{5}@inbound\.bloomgard\.co$/);
    expect((await admin().from('profiles').select('inbound_email').eq('id', mate.id).single()).data!.inbound_email).toBe(first.address);

    const again = await (await request.post(url('/api/forwarding-address'), { headers: authed(mate.token), data: {} })).json();
    expect(again).toEqual({ address: first.address, created: false });

    // the AI cannot set a chosen one, nor replace the one they have
    for (const changes of [{ inbound_email: 'someone@inbound.bloomgard.co' }, { inbound_email: 'new' }]) {
      const r = await request.post(url('/api/agent/execute'), { headers: authed(mate.token), data: { kind: 'update_settings', payload: { scope: 'profile', changes } } });
      expect(r.status(), JSON.stringify(changes)).toBe(400);
    }

    // removed, then made again: a new address
    expect((await request.delete(url('/api/forwarding-address'), { headers: authed(mate.token), data: {} })).status()).toBe(200);
    expect((await admin().from('profiles').select('inbound_email').eq('id', mate.id).single()).data!.inbound_email).toBeNull();
    const viaAi = await request.post(url('/api/agent/execute'), { headers: authed(mate.token), data: { kind: 'update_settings', payload: { scope: 'profile', changes: { inbound_email: 'new' } } } });
    expect(viaAi.status(), await viaAi.text()).toBe(200);
    const second = (await admin().from('profiles').select('inbound_email').eq('id', mate.id).single()).data!.inbound_email;
    expect(second).toMatch(/\.\d{5}@inbound\.bloomgard\.co$/);
  });
});
