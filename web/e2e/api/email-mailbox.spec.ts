import { promises as dns } from 'node:dns';
import { test, expect } from '@playwright/test';
import { admin, resolveActor, Actor } from '../helpers/db';
import { ENV, protectionHeaders, runTag } from '../helpers/env';
import { userToken, authed } from '../helpers/agent';
import * as M from '../../lib/emailDomain';

/**
 * Bloomgard as a company's inbox: every address on the company's own domain arrives here. The email provider and
 * DNS are stood in for, so no domain is registered and no record is read from the internet.
 */
test.describe.serial('Bloomgard as the inbox', () => {
  let actor: Actor; let tag: string; let token: string; let before: any; let name: string;
  const sending = (status: string) => [
    { record: 'SPF', type: 'MX', name: 'send', value: 'feedback-smtp.example.com', priority: 10, status },
    { record: 'DKIM', type: 'TXT', name: 'resend._domainkey', value: 'p=abc', status },
  ];
  const rx = (status: string) => ({ record: 'Receiving', type: 'MX', name: '@', value: 'inbound-smtp.example.com', priority: 10, status });

  const put = async (email_domain: any) => { await admin().from('tenants').update({ features_jsonb: { ...(before || {}), email_domain } }).eq('id', actor.tenantId); };
  const stored = async () => ((await admin().from('tenants').select('features_jsonb').eq('id', actor.tenantId).single()).data!.features_jsonb as any).email_domain;

  test.beforeAll(async () => {
    actor = await resolveActor(); tag = runTag(); token = await userToken(); name = `mailbox-${tag}.com`.toLowerCase();
    before = (await admin().from('tenants').select('features_jsonb').eq('id', actor.tenantId).single()).data!.features_jsonb;
  });
  test.afterAll(async () => { await admin().from('tenants').update({ features_jsonb: before }).eq('id', actor.tenantId); });

  test('a missing main MX does not make a domain that can send look unverified', () => {
    const on = M.readDomain({ status: 'partially_verified', records: [...sending('verified'), rx('pending')] }, 'acme.com', true);
    expect(on.status).toBe('verified');
    expect(on.records).toHaveLength(2);
    expect(on.mailbox).toMatchObject({ on: true, status: 'pending', records: [{ type: 'MX', fqdn: 'acme.com' }] });
    // and a verified MX does not make a domain that cannot send look verified
    expect(M.readDomain({ status: 'partially_verified', records: [...sending('pending'), rx('verified')] }, 'acme.com', true).status).toBe('partially_verified');
    // mailbox off: exactly what the provider says
    expect(M.readDomain({ status: 'verified', records: sending('verified') }, 'acme.com', false)).toMatchObject({ status: 'verified', mailbox: undefined });
  });

  test('turning it on: refused over a live mailbox, allowed when there is none, and off again', async () => {
    const realFetch = globalThis.fetch; const realMx = dns.resolveMx;
    const patches: any[] = []; let receiving = false; let mx: any = [];
    globalThis.fetch = (async (url: any, init: any) => {
      const u = String(url?.url || url);
      if (!u.startsWith('https://api.resend.com')) return realFetch(url, init);
      if (init?.method === 'PATCH') { const b = JSON.parse(init.body); patches.push(b); receiving = b.capabilities.receiving === 'enabled'; return Response.json({ id: 'dom_e2e' }); }
      return Response.json({ id: 'dom_e2e', name, status: receiving ? 'partially_verified' : 'verified', records: [...sending('verified'), ...(receiving ? [rx('not_started')] : [])] });
    }) as any;
    (dns as any).resolveMx = async () => { if (mx instanceof Error) throw mx; return mx; };
    try {
      await put({ name, resend_id: 'dom_e2e', status: 'verified', records: [] });
      mx = [{ exchange: 'aspmx.l.google.com', priority: 1 }];
      await expect(M.enableMailbox(actor.tenantId)).rejects.toThrow(/already receives mail at aspmx\.l\.google\.com/);
      mx = Object.assign(new Error('timeout'), { code: 'ETIMEOUT' }); // not knowing is not the same as none
      await expect(M.enableMailbox(actor.tenantId)).rejects.toThrow(/could not read the mail records/);
      expect(patches).toHaveLength(0);

      mx = Object.assign(new Error('none'), { code: 'ENODATA' });
      await M.enableMailbox(actor.tenantId);
      expect(patches).toEqual([{ capabilities: { receiving: 'enabled' } }]);
      expect(await stored()).toMatchObject({ status: 'verified', mailbox: { on: true, status: 'not_started' } });
      expect(await M.refreshDomain(actor.tenantId)).toMatchObject({ status: 'verified', mailbox: { on: true } }); // a re-check keeps it

      mx = [{ exchange: 'inbound-smtp.example.com', priority: 10 }, { exchange: 'old.example.net', priority: 5 }];
      expect((await M.withDnsChecks(await stored())).mailbox!.other_mx).toEqual(['old.example.net']);

      await M.disableMailbox(actor.tenantId);
      expect(patches[1]).toEqual({ capabilities: { receiving: 'disabled' } });
      expect((await stored()).mailbox).toBeUndefined();

      mx = [{ exchange: 'old.example.net', priority: 5 }];
      await M.enableMailbox(actor.tenantId, true); // they said to replace it
      expect((await stored()).mailbox.on).toBe(true);
    } finally { globalThis.fetch = realFetch; (dns as any).resolveMx = realMx; }
  });

  test('mail to any address on the domain is filed here, only while it is on', async ({ request }) => {
    // the local part is a real workspace slug, sent as the first To: the domain must win over it
    const send = (subject: string, local: string) => request.post(`${ENV.baseUrl}/api/inbound-email`, { headers: { ...protectionHeaders(), 'Content-Type': 'application/json' }, data: { type: 'email.received', data: { from: `buyer-${tag}@e2e-buyer.test`, to: [`${local}@${name}`], subject, text: 'hello' } } });
    const slug = `e2e-slug-${tag}`.toLowerCase();
    const { data: other, error } = await admin().from('tenants').insert({ company_name: `E2E Slug ${tag}`, inbound_routing_id: slug }).select('id').single();
    expect(error).toBeNull();
    const subjects = [`E2E mailbox any ${tag}`, `E2E mailbox slug ${tag}`, `E2E mailbox off ${tag}`];
    try {
      await put({ name, status: 'verified', mailbox: { on: true, status: 'verified' } });
      expect((await send(subjects[0], 'anything-at-all')).status()).toBe(200);
      expect((await send(subjects[1], slug)).status()).toBe(200);
      const { data: rows } = await admin().from('inbound_emails').select('tenant_id').in('subject', subjects.slice(0, 2));
      expect(rows!.map((r) => r.tenant_id)).toEqual([actor.tenantId, actor.tenantId]);
      await put({ name, status: 'verified' });
      expect((await send(subjects[2], 'anything-at-all')).status()).toBe(400);
    } finally {
      await admin().from('inbound_emails').delete().in('subject', subjects);
      await admin().from('tenants').delete().eq('id', other!.id);
    }
  });

  test('the API needs a domain first', async ({ request }) => {
    await admin().from('tenants').update({ features_jsonb: { ...(before || {}), email_domain: { name: `e2e-${tag}.test`, test: true } } }).eq('id', actor.tenantId);
    const res = await request.post(`${ENV.baseUrl}/api/email-domain`, { headers: authed(token), data: { action: 'enable_mailbox' } });
    expect(res.status()).toBe(400);
    expect((await res.json()).error).toMatch(/Set up your company domain first/);
    expect((await request.post(`${ENV.baseUrl}/api/email-domain`, { headers: protectionHeaders(), data: { action: 'enable_mailbox' } })).status()).toBe(401);
  });
});
