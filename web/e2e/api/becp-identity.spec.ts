import { test, expect } from '@playwright/test';
import { resolveActor, Actor } from '../helpers/db';
import { ENV, need, protectionHeaders } from '../helpers/env';
import { userToken, authed } from '../helpers/agent';

/**
 * BeC (and any Bloomgard app) signs people in with their CMA account: one sign-in, no second user list.
 * The shop itself connects as a plugin (plugin-apps.spec.ts); the older shop connection is gone.
 */
test.describe('One CMA sign-in for Bloomgard apps', () => {
  let actor: Actor; let token = '';
  const url = (p: string) => `${ENV.baseUrl}${p}`;
  test.beforeAll(async () => { actor = await resolveActor(); token = await userToken(); });

  test('signin gives only the public values; me answers only with a token', async () => {
    const si = await (await fetch(url('/api/public/integration/signin'), { headers: protectionHeaders() })).json();
    expect(si.url).toBe(need('NEXT_PUBLIC_SUPABASE_URL'));
    expect(si.anonKey).toBe(need('NEXT_PUBLIC_SUPABASE_ANON_KEY'));
    expect(JSON.stringify(si)).not.toContain(need('SUPABASE_SERVICE_ROLE_KEY'));
    expect((await fetch(url('/api/public/integration/me'), { headers: protectionHeaders() })).status).toBe(401);
    const me = await (await fetch(url('/api/public/integration/me'), { headers: { ...protectionHeaders(), ...(authed(token) as any) } })).json();
    expect(me).toMatchObject({ email: actor.email, role: 'admin', isManager: true, workspaceId: actor.tenantId, access: { quotes: 'edit_all', company: 'write' } });
  });

  test('the older shop connection is gone: its address answers nothing and the catalogue has no shop card', async () => {
    for (const method of ['GET', 'POST']) {
      const r = await fetch(url('/api/public/integration'), { method, headers: { ...protectionHeaders(), Authorization: 'Bearer bgk_not-a-real-token-at-all-xxxxxx', 'Content-Type': 'application/json' }, body: method === 'POST' ? '{}' : undefined });
      expect([404, 405], method).toContain(r.status);
    }
    const cat = await (await fetch(url('/api/plugins'), { headers: authed(token) as any })).json();
    expect(cat.plugins.map((p: any) => p.type)).not.toContain('ecommerce');
    expect(cat).not.toHaveProperty('ecommerce_pending');
  });
});
