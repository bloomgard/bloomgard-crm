import { test, expect } from '@playwright/test';
import { admin, resolveActor, Actor, Cleanup } from '../helpers/db';
import { ENV, runTag } from '../helpers/env';
import { makeQuote, TestQuote } from '../helpers/fixtures';
import { userToken, authed } from '../helpers/agent';

/**
 * The Follow ups page: drafts written for each quote (its items and conversation) in the sender's
 * own style, three approaches with the best fit picked, kept so reopening costs no AI; and a
 * follow-up the person approves goes out exactly as written, from them, so their style library
 * learns from it. One AI call in all.
 */
test.describe.serial('Follow-up drafts', () => {
  let actor: Actor; let token: string; let tag: string; let q: TestQuote;
  const cleanup = new Cleanup();
  const post = (request: any, path: string, data: any) => request.post(`${ENV.baseUrl}${path}`, { headers: authed(token), data, timeout: 120_000 });

  test.beforeAll(async () => {
    actor = await resolveActor(); token = await userToken(); tag = runTag();
    q = await makeQuote(actor, cleanup, `${tag}-fu`, {
      daysQuiet: 9,
      items: [{ item_code: `E2E-FLG-${tag}`, item_name: 'Stainless steel flange 150mm', quantity: 40, uom: 'PCS', item_rate: 1250 }],
    });
    // the client's last message left a question open
    await admin().from('quotations').update({
      custom_metadata: {
        'Client Information': { client_name: `E2E Co ${tag}-fu`, email_id: 'delivered@resend.dev', contact_person: 'Ritu' },
        agent_conversations: [
          { role: 'agent', content: 'Please find our quotation for 40 stainless steel flanges attached.', timestamp: new Date(Date.now() - 10 * 864e5).toISOString() },
          { role: 'client', content: 'Thanks. Can you confirm whether these can be delivered to our Pune plant before month end?', timestamp: new Date(Date.now() - 9 * 864e5).toISOString() },
        ],
      },
    }).eq('id', q.id);
    cleanup.add(async () => { await admin().from('master_data').delete().eq('tenant_id', actor.tenantId).eq('category', 'followup_draft').eq('metadata->>quote_id', q.id); });
  });
  test.afterAll(async () => { await cleanup.run(); });

  test('drafts are specific to the quote, offer three approaches with a best fit, and are kept', async ({ request }) => {
    test.setTimeout(150_000);
    const first = await (await post(request, '/api/followups/drafts', { quote_ids: [q.id] })).json();
    expect(first.written, JSON.stringify(first)).toBe(1);
    const d = first.drafts[q.id];
    expect(d.options.length).toBeGreaterThanOrEqual(2);
    expect(new Set(d.options.map((o: any) => o.text)).size).toBe(d.options.length);   // different drafts
    expect(d.best).toBeGreaterThanOrEqual(0);
    const best = d.options[d.best].text;
    expect(best).toMatch(/flange|Pune|deliver/i);                                       // about this quote's open point
    const prices = [...best.matchAll(/₹\s?([\d,]+)/g)].map((m: any) => Number(m[1].replace(/,/g, '')));
    expect(prices.filter((p) => p !== 1250 && p !== 50000)).toEqual([]);                // only the real rate or total
    // asked again with nothing changed: the kept drafts, no AI call
    const again = await (await post(request, '/api/followups/drafts', { quote_ids: [q.id] })).json();
    expect(again.written).toBe(0);
    expect(again.drafts[q.id].options[0].text).toBe(d.options[0].text);
  });

  test('an approved follow-up is sent exactly as written, from the person, and teaches their style library', async ({ request }) => {
    test.setTimeout(120_000);
    const draft = 'Hi Ritu, checking on the flanges for Pune.\n\nRegards';
    const message = `Hi Ritu, yes, we can deliver the 40 flanges to Pune before month end. Shall I confirm the order? (${tag})\n\nRegards`;
    const r = await post(request, '/api/trigger-agent', { quoteId: q.id, customMessage: message, draft });
    expect(r.status(), await r.text()).toBe(200);
    const { data: sent } = await admin().from('master_data').select('metadata').eq('tenant_id', actor.tenantId).eq('category', 'outbound_email').eq('metadata->>quote_id', q.id);
    const rec = (sent || []).map((x: any) => x.metadata).find((m: any) => String(m.text).includes(tag));
    expect(rec, 'the sent follow-up is recorded').toBeTruthy();
    expect(rec.text.trim()).toBe(message);                     // not rewritten by a second AI pass
    expect(String(rec.sent_by).toLowerCase()).toBe(actor.email.toLowerCase());
    expect(rec.source).toBe('followup');
    expect(rec.edited).toBe(true);                             // changed from the draft: a lesson for the style library
    cleanup.add(async () => { await admin().from('master_data').delete().eq('tenant_id', actor.tenantId).eq('category', 'outbound_email').eq('metadata->>quote_id', q.id); });
  });
});
