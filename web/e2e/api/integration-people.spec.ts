import { test, expect } from '@playwright/test';
import { admin, resolveActor } from '../helpers/db';
import { ENV, protectionHeaders } from '../helpers/env';
import { userToken, authed } from '../helpers/agent';

/** The people of a workspace, for a plugin that signs them in with their CMA account (Bloomgard for eCommerce staff). */
test('a signed-in member gets their own workspace\'s people, and nothing more about them', async ({ request }) => {
  const url = `${ENV.baseUrl}/api/public/integration/people`;
  expect((await request.get(url, { headers: protectionHeaders() })).status()).toBe(401);
  const actor = await resolveActor();
  const res = await request.get(url, { headers: authed(await userToken()) });
  expect(res.status()).toBe(200);
  const { people } = await res.json();
  const { data } = await admin().from('profiles').select('email, role').eq('tenant_id', actor.tenantId);
  const staff = data!.filter((p) => p.email && ['agent', 'manager', 'admin', 'super_admin'].includes(String(p.role).toLowerCase()));
  expect(people.map((p: any) => p.email).sort()).toEqual(staff.map((p) => p.email.toLowerCase()).sort());
  for (const p of people) {
    expect(Object.keys(p).sort()).toEqual(['email', 'isManager', 'name', 'role']);
    expect(p.isManager).toBe(['manager', 'admin'].includes(p.role));
  }
});
