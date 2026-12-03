import { test, expect } from '@playwright/test';
import { createClient } from '@supabase/supabase-js';
import { admin, resolveActor, Actor, Cleanup } from '../helpers/db';
import { ENV, runTag, protectionHeaders, DUMMY_RECIPIENT } from '../helpers/env';
import { userToken, authed } from '../helpers/agent';

/**
 * The Inbox as conversations: a reply we send joins the email it answers, the client's answer
 * joins it too, files go out with a reply and can be opened later, Sent and Trash work, and no
 * one can send another workspace's files. Sends go to Resend's test address only.
 */
test.describe.serial('Mail: conversations, Sent, files', () => {
  let actor: Actor; let token: string; let tag: string;
  const cleanup = new Cleanup();
  const url = (p: string) => `${ENV.baseUrl}${p}`;
  const ids: string[] = [];
  let first: string;

  test.beforeAll(async () => {
    actor = await resolveActor(); token = await userToken(); tag = runTag();
    const { data } = await admin().from('inbound_emails').insert({
      tenant_id: actor.tenantId, thread_id: `root-${tag}@buyer.test`, message_id: `root-${tag}@buyer.test`,
      sender_email: `Buyer ${tag} <${DUMMY_RECIPIENT}>`, subject: `Pricing for flanges ${tag}`, body_text: `Please send prices ${tag}`, is_read: false,
    }).select('id').single();
    first = data!.id; ids.push(first);
  });
  test.afterAll(async () => {
    if (ids.length) await admin().from('inbound_emails').delete().in('id', ids);
    const { data: sent } = await admin().from('master_data').select('id, metadata').eq('tenant_id', actor.tenantId).eq('category', 'outbound_email').like('label', `%${tag}%`);
    const paths = (sent || []).flatMap((r: any) => (r.metadata.files || []).map((f: any) => f.path));
    if (paths.length) await admin().storage.from('email-files').remove(paths);
    if (sent?.length) await admin().from('master_data').delete().in('id', sent.map((r: any) => r.id));
    await admin().from('sent_emails').delete().eq('tenant_id', actor.tenantId).like('subject', `%${tag}%`);
    await cleanup.run();
  });

  test('every mail route refuses a caller without a session', async ({ request }) => {
    for (const [m, p] of [['GET', '/api/mail'], ['GET', '/api/mail/thread?ids=i:x'], ['POST', '/api/mail/upload'], ['POST', '/api/mail']] as const) {
      const res = m === 'GET' ? await request.get(url(p), { headers: protectionHeaders() }) : await request.post(url(p), { headers: { ...protectionHeaders(), 'Content-Type': 'application/json' }, data: {} });
      expect(res.status(), p).toBe(401);
    }
  });

  test('a reply with a file joins the conversation, shows in Sent, and the client’s answer joins too', async ({ request }) => {
    test.setTimeout(90_000);
    // upload a file the way the browser does
    const body = Buffer.from(`price list ${tag}`);
    const slot = await (await request.post(url('/api/mail/upload'), { headers: authed(token), data: { filename: `prices-${tag}.txt`, size: body.length } })).json();
    expect(slot.path.startsWith(`${actor.tenantId}/out/`)).toBe(true);
    const anon = createClient(ENV.supabaseUrl, process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY || '', { auth: { persistSession: false } });
    const up = await anon.storage.from('email-files').uploadToSignedUrl(slot.path, slot.token, body, { contentType: 'text/plain' });
    expect(up.error, up.error?.message).toBeNull();

    const res = await request.post(url('/api/inbox/reply'), { headers: authed(token), data: {
      emailId: first, to: DUMMY_RECIPIENT, subject: `Re: Pricing for flanges ${tag}`, htmlBody: `Prices attached ${tag}`,
      files: [{ path: slot.path, filename: `prices-${tag}.txt` }],
    } });
    expect(res.status(), await res.text()).toBe(200);
    expect((await res.json()).files).toBe(1);

    // the sent copy: threaded under the client's email, by the person who sent it, with the file
    const { data: rec } = await admin().from('master_data').select('metadata').eq('tenant_id', actor.tenantId).eq('category', 'outbound_email').like('label', `%${tag}%`).single();
    expect(rec!.metadata).toMatchObject({ sent_by: actor.email, source: 'inbox', in_reply_to: `root-${tag}@buyer.test`, thread_key: `root-${tag}@buyer.test`, ai_drafted: false });
    expect(rec!.metadata.files[0]).toMatchObject({ filename: `prices-${tag}.txt`, path: slot.path });

    // Sent shows the conversation; it holds both messages
    const sent = await (await request.get(url(`/api/mail?folder=sent&q=${tag}`), { headers: authed(token) })).json();
    const conv = sent.threads.find((t: any) => t.email_ids.includes(first));
    expect(conv).toBeTruthy();
    expect(conv.count).toBe(2);

    // the client answers: their References start with the first message, so it is the same conversation
    const { data: answer } = await admin().from('inbound_emails').insert({
      tenant_id: actor.tenantId, thread_id: `root-${tag}@buyer.test`, message_id: `answer-${tag}@buyer.test`,
      sender_email: `Buyer ${tag} <${DUMMY_RECIPIENT}>`, subject: `Re: Re: Pricing for flanges ${tag}`, body_text: `Thanks, confirming ${tag}`, is_read: false,
    }).select('id').single();
    ids.push(answer!.id);
    // and one from a client whose mail app dropped the headers: joined by subject and sender
    const { data: loose } = await admin().from('inbound_emails').insert({
      tenant_id: actor.tenantId, thread_id: `loose-${tag}@buyer.test`, message_id: `loose-${tag}@buyer.test`,
      sender_email: DUMMY_RECIPIENT, subject: `RE: Pricing for flanges ${tag}`, body_text: `One more thing ${tag}`, is_read: false,
    }).select('id').single();
    ids.push(loose!.id);

    const inbox = await (await request.get(url(`/api/mail?folder=inbox&q=${tag}`), { headers: authed(token) })).json();
    const all = inbox.threads.filter((t: any) => t.email_ids.includes(first));
    expect(all).toHaveLength(1);
    expect(all[0].count).toBe(4);
    expect(all[0].unread).toBe(3);

    const thread = await (await request.get(url(`/api/mail/thread?ids=${encodeURIComponent(all[0].ids.join(','))}`), { headers: authed(token) })).json();
    expect(thread.messages.map((m: any) => m.dir)).toEqual(['in', 'out', 'in', 'in']);
    const out = thread.messages.find((m: any) => m.dir === 'out');
    expect(out.files[0].url).toMatch(/^https?:\/\//);
    const file = await request.get(out.files[0].url);
    expect(await file.text()).toBe(`price list ${tag}`);
  });

  test('a conversation is read, starred, binned and restored as one', async ({ request }) => {
    const post = (action: string) => request.post(url('/api/mail'), { headers: authed(token), data: { action, email_ids: ids } });
    expect((await (await post('read')).json()).changed).toBe(ids.length);
    await post('star');
    let r = await (await request.get(url(`/api/mail?folder=starred&q=${tag}`), { headers: authed(token) })).json();
    expect(r.threads.some((t: any) => t.email_ids.includes(first))).toBe(true);
    await post('trash');
    r = await (await request.get(url(`/api/mail?folder=trash&q=${tag}`), { headers: authed(token) })).json();
    expect(r.threads.some((t: any) => t.email_ids.includes(first))).toBe(true);
    r = await (await request.get(url(`/api/mail?folder=inbox&q=${tag}`), { headers: authed(token) })).json();
    expect(r.threads.some((t: any) => t.email_ids.includes(first))).toBe(false);
    await post('restore');
    r = await (await request.get(url(`/api/mail?folder=inbox&q=${tag}`), { headers: authed(token) })).json();
    expect(r.threads.some((t: any) => t.email_ids.includes(first))).toBe(true);
  });

  test('another workspace’s file cannot be sent, and uploads have a size limit', async ({ request }) => {
    const res = await request.post(url('/api/inbox/reply'), { headers: authed(token), data: {
      emailId: first, to: DUMMY_RECIPIENT, subject: `Re: x ${tag}`, htmlBody: 'x', files: [{ path: `00000000-0000-0000-0000-000000000000/out/a/b.pdf`, filename: 'b.pdf' }],
    } });
    expect(res.status()).toBe(500);
    expect((await res.json()).error).toMatch(/another workspace/);
    const big = await request.post(url('/api/mail/upload'), { headers: authed(token), data: { filename: 'huge.zip', size: 40 * 1024 * 1024 } });
    expect(big.status()).toBe(400);
  });
});
