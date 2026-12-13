import { test, expect } from '@playwright/test';
import { admin, resolveActor, Actor, Cleanup } from '../helpers/db';
import { ENV, protectionHeaders, runTag } from '../helpers/env';
import { makeQuote, TestQuote } from '../helpers/fixtures';
import { userToken, authed } from '../helpers/agent';

/**
 * The client link: a quote a client opens in the browser with no login, and answers. The first
 * opening is logged once; accepting moves the quote to the workspace's accepted stage; asking for
 * changes gives the owner a task. A new link retires the old one, and nothing else leaks.
 */
test.describe.serial('Client quote link', () => {
  let actor: Actor; let tag: string; let token: string; let q: TestQuote; let q2: TestQuote;
  const cleanup = new Cleanup();
  const link = (url: string) => url.split('/q/')[1];
  const pub = (t: string) => `${ENV.baseUrl}/api/public/share/${t}`;

  test.beforeAll(async () => {
    actor = await resolveActor(); tag = runTag(); token = await userToken();
    q = await makeQuote(actor, cleanup, `${tag}-share`, { status: 'Inquiry', items: [{ item_code: 'E2E-SH', item_name: `Share item ${tag}`, quantity: 10, uom: 'PCS', item_rate: 250 }] });
    q2 = await makeQuote(actor, cleanup, `${tag}-share2`, { status: 'Inquiry' });
  });
  test.afterAll(async () => {
    await admin().from('master_data').delete().eq('tenant_id', actor.tenantId).eq('category', 'share').in('metadata->>quote_id', [q.id, q2.id]);
    await admin().from('master_data').delete().eq('tenant_id', actor.tenantId).eq('category', 'task').in('metadata->>quote_id', [q.id, q2.id]);
    await admin().from('master_data').delete().eq('tenant_id', actor.tenantId).eq('category', 'notification').like('label', `%${q.qn}%`);
    await admin().from('master_data').delete().eq('tenant_id', actor.tenantId).eq('category', 'notification').like('label', `%${q2.qn}%`);
    await cleanup.run();
  });

  test('only a signed-in owner or manager makes a link, and a bad token shows nothing', async ({ request }) => {
    expect((await request.post(`${ENV.baseUrl}/api/quotes/${q.id}/share`, { headers: protectionHeaders(), data: {} })).status()).toBe(401);
    expect((await request.get(pub('not-a-real-token-at-all-xx'), { headers: protectionHeaders() })).status()).toBe(404);
  });

  test('the client sees the quote; the first opening is logged once; a preview does not count', async ({ request }) => {
    const res = await request.post(`${ENV.baseUrl}/api/quotes/${q.id}/share`, { headers: authed(token), data: {} });
    expect(res.status(), await res.text()).toBe(200);
    const t = link((await res.json()).url);
    const { data: row } = await admin().from('master_data').select('metadata').eq('category', 'share').contains('metadata', { quote_id: q.id }).single();
    expect(JSON.stringify(row!.metadata)).not.toContain(t); // only the hash is stored

    expect((await request.get(`${pub(t)}?preview=1`, { headers: protectionHeaders() })).status()).toBe(200);
    let { data: opened } = await admin().from('status_logs').select('id').eq('quotation_id', q.id).eq('comments', 'The client opened the quote link.');
    expect(opened).toHaveLength(0);

    const view = await request.get(pub(t), { headers: protectionHeaders() });
    const body = await view.json();
    expect(body.qn).toBe(q.qn);
    expect(body.items[0]).toMatchObject({ name: `Share item ${tag}`, qty: 10 });
    expect(body.total).toBe(2500);
    expect(JSON.stringify(body)).not.toMatch(/created_by|tenant_id|agent_conversations/);
    await request.get(pub(t), { headers: protectionHeaders() });
    ({ data: opened } = await admin().from('status_logs').select('id').eq('quotation_id', q.id).eq('comments', 'The client opened the quote link.'));
    expect(opened).toHaveLength(1);
  });

  // "the client opened the link and the notification did not show": the person who SENT the link
  // was never told, only the quote's owner — a manager sharing a salesperson's quote heard nothing.
  test('opening tells the owner and the sender; reading it twice is one visit; coming back later says so', async ({ request }) => {
    // the salesperson who made the quote: a throwaway teammate
    const email = `e2e-share-${tag}@e2e-${tag}.test`;
    const { data: u, error } = await admin().auth.admin.createUser({ email, password: `kora-${tag}-share`, email_confirm: true });
    if (error || !u?.user) throw new Error(`teammate: ${error?.message}`);
    const owner = { id: u.user.id, email };
    await admin().from('profiles').upsert({ id: owner.id, email, tenant_id: actor.tenantId, role: 'agent', full_name: `Share Owner ${tag}` }, { onConflict: 'id' });
    cleanup.add(async () => {
      await admin().from('master_data').delete().eq('tenant_id', actor.tenantId).eq('category', 'notification').contains('metadata', { user_id: owner.id });
      await admin().from('profiles').delete().eq('id', owner.id); await admin().auth.admin.deleteUser(owner.id);
    });
    const was = (await admin().from('quotations').select('created_by_email').eq('id', q2.id).single()).data!.created_by_email;
    await admin().from('quotations').update({ created_by_email: owner!.email }).eq('id', q2.id);
    cleanup.add(() => admin().from('quotations').update({ created_by_email: was }).eq('id', q2.id));

    const res = await request.post(`${ENV.baseUrl}/api/quotes/${q2.id}/share`, { headers: authed(token), data: {} });
    expect(res.status(), await res.text()).toBe(200);
    const t = link((await res.json()).url);
    const notes = async (title: string) => {
      const { data } = await admin().from('master_data').select('metadata').eq('tenant_id', actor.tenantId).eq('category', 'notification').eq('label', title);
      return (data || []).map((r: any) => r.metadata.user_id).sort();
    };
    const opened = `${q2.qn} was opened by the client`, again = `${q2.qn} was opened again by the client`;

    expect((await request.get(pub(t), { headers: protectionHeaders() })).status()).toBe(200);
    await request.get(pub(t), { headers: protectionHeaders() });                // the same visit
    expect(await notes(opened)).toEqual([actor.userId, owner!.id].sort());       // sender and owner, once each
    expect(await notes(again)).toEqual([]);

    // an hour later the client is back: both hear again
    const { data: row } = await admin().from('master_data').select('id, metadata').eq('category', 'share').contains('metadata', { quote_id: q2.id }).single();
    await admin().from('master_data').update({ metadata: { ...row!.metadata, last_viewed_at: new Date(Date.now() - 2 * 3600_000).toISOString() } }).eq('id', row!.id);
    await request.get(pub(t), { headers: protectionHeaders() });
    expect(await notes(again)).toEqual([actor.userId, owner!.id].sort());
    const { data: logs } = await admin().from('status_logs').select('id').eq('quotation_id', q2.id).eq('comments', 'The client opened the quote link.');
    expect(logs).toHaveLength(1);                                                 // the Status Log keeps the first opening only
    await admin().from('quotations').update({ created_by_email: was }).eq('id', q2.id);
  });

  test('accepting moves the quote to the accepted stage, once, and the owner hears', async ({ request }) => {
    const t = link((await (await request.post(`${ENV.baseUrl}/api/quotes/${q.id}/share`, { headers: authed(token), data: {} })).json()).url);
    expect((await request.post(pub(t), { headers: protectionHeaders(), data: { action: 'accept', name: '' } })).status()).toBe(400);
    const ok = await request.post(pub(t), { headers: protectionHeaders(), data: { action: 'accept', name: `Rohit ${tag}`, note: 'PO follows' } });
    expect(ok.status(), await ok.text()).toBe(200);
    const { moved_to } = await ok.json();
    const { data: quote } = await admin().from('quotations').select('status').eq('id', q.id).single();
    if (moved_to) expect(quote!.status).toBe(moved_to);
    const { data: log } = await admin().from('status_logs').select('changed_by, comments').eq('quotation_id', q.id).like('comments', 'Accepted%');
    expect(log![0]).toMatchObject({ changed_by: `Rohit ${tag} (client, via quote link)`, comments: 'Accepted: PO follows' });
    expect((await request.post(pub(t), { headers: protectionHeaders(), data: { action: 'accept', name: 'Again' } })).status()).toBe(400);
    const { data: notes } = await admin().from('master_data').select('label').eq('tenant_id', actor.tenantId).eq('category', 'notification').like('label', `%accepted ${q.qn}%`);
    expect(notes!.length).toBeGreaterThan(0);
  });

  test('asking for changes keeps the status, gives the owner a task, and a new link retires the old', async ({ request }) => {
    const first = link((await (await request.post(`${ENV.baseUrl}/api/quotes/${q2.id}/share`, { headers: authed(token), data: {} })).json()).url);
    const t = link((await (await request.post(`${ENV.baseUrl}/api/quotes/${q2.id}/share`, { headers: authed(token), data: {} })).json()).url);
    expect((await request.get(pub(first), { headers: protectionHeaders() })).status()).toBe(404);
    const res = await request.post(pub(t), { headers: protectionHeaders(), data: { action: 'changes', name: `Asha ${tag}`, note: 'Need 60 days credit' } });
    expect(res.status(), await res.text()).toBe(200);
    expect((await admin().from('quotations').select('status').eq('id', q2.id).single()).data!.status).toBe('Inquiry');
    const { data: tasks } = await admin().from('master_data').select('label, metadata').eq('tenant_id', actor.tenantId).eq('category', 'task').contains('metadata', { quote_id: q2.id });
    expect(tasks!.some((x: any) => /client asked for changes/.test(x.label) && x.metadata.note === 'Need 60 days credit')).toBe(true);
  });
});
