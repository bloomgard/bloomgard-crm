import { test, expect } from '@playwright/test';
import { resolveActor, Actor } from '../helpers/db';
import { ENV, protectionHeaders } from '../helpers/env';
import { authHeaders } from '../helpers/agent';

/**
 * No route may act on a workspace because the request names it. Each of these once trusted a
 * tenantId from the body or the query string: anyone could read an inbox, edit a catalogue or send
 * email as another company. Without a session they must refuse; with one, a different workspace's
 * id must be refused too.
 */
const OTHER = '00000000-0000-0000-0000-000000000000';

test.describe('Every workspace route needs the caller to belong to the workspace', () => {
  let actor: Actor;
  test.beforeAll(async () => { actor = await resolveActor(); });

  const routes: Array<[string, 'GET' | 'POST', (t: string) => any]> = [
    ['/api/inbox', 'GET', () => null],
    ['/api/inbox/update', 'POST', (t) => ({ tenantId: t, emailId: OTHER, updates: { is_read: true } })],
    ['/api/inbox/auto-pilot', 'POST', (t) => ({ tenantId: t, threadId: 'x', isAutoPilot: true })],
    ['/api/inbox/reply', 'POST', (t) => ({ tenantId: t, to: 'a@e2e.test', subject: 's', htmlBody: 'b' })],
    ['/api/master-data', 'GET', () => null],
    ['/api/send-email', 'POST', (t) => ({ tenantId: t, to: 'a@e2e.test', subject: 's', html: 'b' })],
    ['/api/send-quote', 'POST', (t) => ({ tenantId: t, to: 'a@e2e.test', subject: 's', message: 'b' })],
    ['/api/ask-ai', 'POST', (t) => ({ tenantId: t, query: 'hi' })],
    ['/api/trigger-agent', 'POST', (t) => ({ tenantId: t, quoteId: OTHER })],
    ['/api/agent-coordinator', 'POST', (t) => ({ tenantId: t })],
    ['/api/ai-auto-reply', 'POST', (t) => ({ tenantId: t, threadId: 'x' })],
    ['/api/agent/reply', 'POST', (t) => ({ tenantId: t, threadId: 'x', quoteId: OTHER, message: 'm' })],
    ['/api/ai/analyze-email', 'POST', () => ({ email: { subject: 's', body_text: 'b' } })],
    ['/api/quote-from-email', 'POST', (t) => ({ tenantId: t, analysis: { lead_gen_quote: { Products: [] } } })],
  ];

  for (const [path, method, body] of routes) {
    test(`${method} ${path}`, async ({ request }) => {
      const send = (headers: any, tenant: string) => method === 'GET'
        ? request.get(`${ENV.baseUrl}${path}?tenantId=${tenant}`, { headers })
        : request.post(`${ENV.baseUrl}${path}`, { headers, data: body(tenant) });
      // no session, naming a real workspace
      expect((await send(protectionHeaders(), actor.tenantId)).status(), 'anonymous').toBe(401);
      // a session, naming someone else's workspace
      if (JSON.stringify(body(OTHER) || {}).includes(OTHER) || method === 'GET') {
        expect((await send(await authHeaders(), OTHER)).status(), 'another workspace').toBe(403);
      }
    });
  }
});

test.describe('Hardening', () => {
  test('every response carries the browser protections', async ({ request }) => {
    for (const path of ['/', '/api/inbox']) {
      const h = (await request.get(`${ENV.baseUrl}${path}`, { headers: protectionHeaders() })).headers();
      expect(h['x-frame-options'], path).toBe('SAMEORIGIN');
      expect(h['content-security-policy'], path).toContain("frame-ancestors 'self'");
      expect(h['x-content-type-options'], path).toBe('nosniff');
      expect(h['referrer-policy'], path).toBe('strict-origin-when-cross-origin');
      expect(h['strict-transport-security'], path).toContain('max-age=');
    }
  });

  test('request limits: a window per caller, and the right rule for each route', async () => {
    const { hit, ruleFor, ipOf, sessionOf } = await import('../../lib/rateLimit');
    const key = `test:${Date.now()}`;
    for (let i = 0; i < 3; i++) expect(hit(key, 3, 60_000)).toBe(true);
    expect(hit(key, 3, 60_000)).toBe(false);                         // the 4th in a minute is refused
    expect(hit(key, 3, 60_000, Date.now() + 61_000)).toBe(true);    // and allowed again after the window
    expect(ruleFor('/api/signup')?.name).toBe('auth');
    expect(ruleFor('/api/agent/chat')?.name).toBe('ai');
    expect(ruleFor('/api/followups/drafts')?.name).toBe('ai');
    expect(ruleFor('/api/public/quotes')?.name).toBe('integration');           // BeC-P: shared Vercel addresses
    expect(ruleFor('/api/public/integration/me')?.name).toBe('integration');
    expect(ruleFor('/api/public/share/abc')?.name).toBe('public');
    expect(ruleFor('/api/inbox')?.name).toBe('api');
    expect(ruleFor('/dashboard')).toBeNull();
    expect(ipOf(new Headers({ 'x-forwarded-for': '1.2.3.4, 10.0.0.1' }))).toBe('1.2.3.4');
    expect(sessionOf(new Headers({ authorization: 'Bearer short' }))).toBeNull();
  });

  test('sign-up is limited per address: the 21st try in ten minutes is refused', async ({ request }) => {
    const ip = `203.0.113.${Math.floor(Math.random() * 200) + 1}`;   // a documentation-range address of our own
    const codes: number[] = [];
    for (let i = 0; i < 21; i++) codes.push((await request.post(`${ENV.baseUrl}/api/signup`, { headers: { ...protectionHeaders(), 'x-forwarded-for': ip }, data: {} })).status());
    expect(codes.slice(0, 20).every((c) => c !== 429)).toBe(true);
    expect(codes[20]).toBe(429);
  });

  test('an email address cannot be a pattern: "%" or a filter does not route mail into a workspace', async ({ request }) => {
    for (const to of ['%@inbound.bloomgard.co', '_%@inbound.bloomgard.co', 'x,id.neq.00000000-0000-0000-0000-000000000000@inbound.bloomgard.co']) {
      const r = await request.post(`${ENV.baseUrl}/api/inbound-email`, {
        headers: protectionHeaders(),
        data: { type: 'email.received', data: { from: 'attacker@example.com', to: [to], subject: 'routing probe', text: 'hello' } },
      });
      expect(r.status(), to).toBe(400);
      expect((await r.json()).error, to).toMatch(/routing not found/i);
    }
  });
});
