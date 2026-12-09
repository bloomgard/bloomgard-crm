import { test, expect } from '@playwright/test';
import { createClient } from '@supabase/supabase-js';
import { admin, resolveActor, Actor, Cleanup, waitFor } from '../helpers/db';
import { ENV, runTag, need, DUMMY_RECIPIENT } from '../helpers/env';
import { userToken, authed, ask } from '../helpers/agent';
import { deliverInbound, inboundRow } from '../helpers/email';
import { makeQuote, TestQuote } from '../helpers/fixtures';

/**
 * Every email is private to one person, whatever their role. The E2E user is an admin and the
 * teammate a sales agent: neither sees the other's mail in the Inbox, the old inbox routes or
 * Bloomgard AI, and neither can open, mark or answer it. A new enquiry nobody owns is shared until
 * someone answers it, and then it is theirs. Mail on someone's own address is matched only to
 * their own quotes. One AI chat and one lead reading in all.
 */
test.describe.serial('Mail privacy: each person sees only their own mail', () => {
  let actor: Actor; let token: string; let tag: string; let q: TestQuote;
  let mate: { id: string; email: string; inbound: string; token: string };
  const cleanup = new Cleanup();
  const url = (p: string) => `${ENV.baseUrl}${p}`;
  const ids: Record<'mine' | 'theirs' | 'shared', string> = { mine: '', theirs: '', shared: '' };

  const inbound = async (subject: string, from: string, owner: string | null) => {
    const { data, error } = await admin().from('inbound_emails').insert({
      tenant_id: actor.tenantId, thread_id: `${subject.replace(/\W+/g, '-')}@e2e.test`, message_id: `${subject.replace(/\W+/g, '-')}@e2e.test`,
      sender_email: from, subject, body_text: `Body of ${subject}`, is_read: false,
    }).select('id').single();
    if (error) throw new Error(error.message);
    if (owner) await admin().from('master_data').insert({ tenant_id: actor.tenantId, category: 'email_owner', label: data!.id, metadata: { email_id: data!.id, owner, via: 'personal' } });
    return data!.id as string;
  };
  const inbox = async (request: any, t: string) => {
    const r = await request.get(url(`/api/mail?folder=inbox&q=${encodeURIComponent(tag)}`), { headers: authed(t) });
    expect(r.status()).toBe(200);
    return ((await r.json()).threads as any[]).map((x) => x.subject as string);
  };

  test.beforeAll(async () => {
    actor = await resolveActor(); token = await userToken(); tag = runTag();
    q = await makeQuote(actor, cleanup, `${tag}-priv`, { status: 'Inquiry' });

    // a sales agent with their own forwarding address
    const email = `e2e-priv-${tag}@e2e-${tag}.test`; const password = `kora-${tag}-priv`;
    const { data: u, error } = await admin().auth.admin.createUser({ email, password, email_confirm: true });
    if (error || !u?.user) throw new Error(`teammate: ${error?.message}`);
    const inboundAddr = `e2e-priv-${tag}@inbound.bloomgard.co`.toLowerCase();
    await admin().from('profiles').upsert({ id: u.user.id, email, tenant_id: actor.tenantId, role: 'agent', full_name: `Priya ${tag}`, inbound_email: inboundAddr }, { onConflict: 'id' });
    cleanup.add(async () => { await admin().from('profiles').delete().eq('id', u.user!.id); await admin().auth.admin.deleteUser(u.user!.id); });
    const sb = createClient(need('NEXT_PUBLIC_SUPABASE_URL'), need('NEXT_PUBLIC_SUPABASE_ANON_KEY'), { auth: { persistSession: false } });
    const { data: s } = await sb.auth.signInWithPassword({ email, password });
    mate = { id: u.user.id, email, inbound: inboundAddr, token: s!.session!.access_token };

    ids.mine = await inbound(`Admin private ${tag}`, `Buyer A <buyer-a-${tag}@e2e.test>`, actor.email.toLowerCase());
    ids.theirs = await inbound(`Agent private ${tag}`, `Buyer B <buyer-b-${tag}@e2e.test>`, email);
    ids.shared = await inbound(`New enquiry ${tag}`, `Stranger <stranger-${tag}@e2e.test>`, null);

    cleanup.add(async () => {
      const { data: rows } = await admin().from('inbound_emails').select('id').eq('tenant_id', actor.tenantId).ilike('subject', `%${tag}%`);
      const all = (rows || []).map((r: any) => r.id);
      if (all.length) {
        await admin().from('master_data').delete().eq('tenant_id', actor.tenantId).in('category', ['email_owner', 'lead']).in('metadata->>email_id', all);
        await admin().from('inbound_emails').delete().in('id', all);
      }
      await admin().from('master_data').delete().eq('tenant_id', actor.tenantId).eq('category', 'outbound_email').like('label', `%${tag}%`);
      await admin().from('sent_emails').delete().eq('tenant_id', actor.tenantId).like('subject', `%${tag}%`);
    });
  });
  test.afterAll(async () => { await cleanup.run(); });

  test('the Inbox shows each person only their own mail and the unanswered enquiry, admin or not', async ({ request }) => {
    const adminSees = await inbox(request, token);
    expect(adminSees).toContain(`Admin private ${tag}`);
    expect(adminSees).toContain(`New enquiry ${tag}`);
    expect(adminSees).not.toContain(`Agent private ${tag}`);
    const agentSees = await inbox(request, mate.token);
    expect(agentSees).toContain(`Agent private ${tag}`);
    expect(agentSees).toContain(`New enquiry ${tag}`);
    expect(agentSees).not.toContain(`Admin private ${tag}`);
  });

  test('someone else’s email cannot be opened, marked, listed by the old routes or answered', async ({ request }) => {
    const open = await (await request.get(url(`/api/mail/thread?ids=i:${ids.theirs}`), { headers: authed(token) })).json();
    expect(open.messages || []).toEqual([]);
    const mark = await (await request.post(url('/api/mail'), { headers: authed(token), data: { action: 'read', email_ids: [ids.theirs] } })).json();
    expect(mark.changed).toBe(0);
    const old = await (await request.get(url('/api/inbox'), { headers: authed(token) })).json();
    expect((old.data || []).map((e: any) => e.id)).not.toContain(ids.theirs);
    const upd = await request.post(url('/api/inbox/update'), { headers: authed(token), data: { emailId: ids.theirs, updates: { is_starred: true } } });
    expect(upd.status()).toBe(404);
    const reply = await request.post(url('/api/inbox/reply'), { headers: authed(token), data: { emailId: ids.theirs, to: DUMMY_RECIPIENT, subject: `Re: Agent private ${tag}`, htmlBody: 'Hello' } });
    expect(reply.status()).toBe(404);
    const lead = await request.post(url('/api/leads'), { headers: authed(token), data: { action: 'from_email', email_id: ids.theirs } });
    expect(lead.status()).not.toBe(200);
    const { data: row } = await admin().from('inbound_emails').select('is_read, is_starred').eq('id', ids.theirs).single();
    expect(row).toMatchObject({ is_read: false, is_starred: false });
  });

  test('answering the shared enquiry makes it yours: the others no longer see it', async ({ request }) => {
    test.setTimeout(90_000);
    const r = await request.post(url('/api/inbox/reply'), { headers: authed(mate.token), data: { emailId: ids.shared, to: DUMMY_RECIPIENT, subject: `Re: New enquiry ${tag}`, htmlBody: `Thanks, we can help (${tag}).` } });
    expect(r.status(), await r.text()).toBe(200);
    await waitFor(async () => {
      const { data } = await admin().from('master_data').select('id').eq('tenant_id', actor.tenantId).eq('category', 'outbound_email').like('label', `%${tag}%`);
      return data?.length ? data : null;
    }, 30_000, 1000, 'the sent reply');
    expect(await inbox(request, mate.token)).toContain(`New enquiry ${tag}`);
    expect(await inbox(request, token)).not.toContain(`New enquiry ${tag}`);
  });

  test('mail on someone’s own address is theirs alone and matched only to their own quotes', async ({ request }) => {
    test.setTimeout(90_000);
    const before = (await admin().from('quotations').select('custom_metadata').eq('id', q.id).single()).data?.custom_metadata?.agent_conversations?.length || 0;
    const subject = `About ${q.qn} ${tag}`;   // the admin's quote number, sent to the agent's own address
    const { res } = await deliverInbound(request, { to: mate.inbound, from: `Buyer C <buyer-c-${tag}@e2e.test>`, subject, text: `Any update on ${q.qn}?` });
    expect(res.status()).toBe(200);
    const row = await inboundRow(subject, actor.tenantId);
    const owner = await waitFor(async () => {
      const { data } = await admin().from('master_data').select('metadata').eq('tenant_id', actor.tenantId).eq('category', 'email_owner').eq('label', row.id).maybeSingle();
      return data?.metadata || null;
    }, 20_000, 1000, 'the owner record');
    expect(owner.owner).toBe(mate.email);
    expect(await inbox(request, token)).not.toContain(subject);
    expect(await inbox(request, mate.token)).toContain(subject);
    await new Promise((r) => setTimeout(r, 4000));   // the webhook files it in the background
    const after = (await admin().from('quotations').select('custom_metadata').eq('id', q.id).single()).data?.custom_metadata?.agent_conversations?.length || 0;
    expect(after).toBe(before);                      // not filed on a colleague's quote
  });

  test('a copy of mail you sent from your own mailbox (Bcc to Bloomgard) shows in your Sent only', async ({ request }) => {
    test.setTimeout(60_000);
    const subject = `Sent from Gmail ${tag}`;
    const res = await request.post(url('/api/inbound-email'), { headers: { 'Content-Type': 'application/json' }, data: {
      type: 'email.received',
      data: { from: `Priya <${mate.email}>`, to: [`Client <client-${tag}@e2e.test>`], cc: [], bcc: [mate.inbound], subject, text: `Our offer ${tag}`,
        email_id: `e2e_${tag}_sent`, message_id: `<sent-${tag}@e2e.test>` },
    } });
    expect(res.status(), await res.text()).toBe(200);
    await inboundRow(subject, actor.tenantId);
    const box = async (t: string, folder: string) => ((await (await request.get(url(`/api/mail?folder=${folder}&q=${encodeURIComponent(tag)}`), { headers: authed(t) })).json()).threads as any[]);
    const sent = await waitFor(async () => (await box(mate.token, 'sent')).find((x) => x.subject === subject) || null, 20_000, 1000, 'the copy in Sent');
    expect(sent.last_dir).toBe('out');
    expect(sent.party).toBe(`client-${tag}@e2e.test`);
    expect((await box(mate.token, 'inbox')).map((x) => x.subject)).not.toContain(subject);
    expect((await box(token, 'sent')).map((x) => x.subject)).not.toContain(subject);
    expect((await box(token, 'inbox')).map((x) => x.subject)).not.toContain(subject);
    const open = await (await request.get(url(`/api/mail/thread?ids=${encodeURIComponent(sent.ids.join(','))}`), { headers: authed(mate.token) })).json();
    expect(open.messages[0]).toMatchObject({ dir: 'out', to: [`client-${tag}@e2e.test`] });
  });

  test('a colleague’s mail that comes in on your address is your incoming mail, not their Sent', async ({ request }) => {
    test.setTimeout(60_000);
    const box = async (t: string, folder: string) => ((await (await request.get(url(`/api/mail?folder=${folder}&q=${encodeURIComponent(tag)}`), { headers: authed(t) })).json()).threads as any[]).map((x) => x.subject as string);
    // the admin writes to a client with the agent in Cc; the agent's mailbox forwards it in on their address
    const subject = `Colleague cc ${tag}`;
    const res = await request.post(url('/api/inbound-email'), { headers: { 'Content-Type': 'application/json' }, data: {
      type: 'email.received',
      data: { from: `Admin <${actor.email}>`, to: [mate.inbound], cc: [`client-${tag}@e2e.test`, mate.email], bcc: [], subject, text: `Please follow up ${tag}`,
        email_id: `e2e_${tag}_cc`, message_id: `<cc-${tag}@e2e.test>` },
    } });
    expect(res.status(), await res.text()).toBe(200);
    const row = await inboundRow(subject, actor.tenantId);
    const owner = await waitFor(async () => {
      const { data } = await admin().from('master_data').select('metadata').eq('tenant_id', actor.tenantId).eq('category', 'email_owner').eq('label', row.id).maybeSingle();
      return data?.metadata || null;
    }, 20_000, 1000, 'the owner record');
    expect(owner).toMatchObject({ owner: mate.email, via: 'personal' });
    expect(await box(mate.token, 'inbox')).toContain(subject);
    expect(await box(token, 'sent')).not.toContain(subject);
    expect(await box(token, 'inbox')).not.toContain(subject);

    // the sender's own address only in To (not Cc/Bcc) is not a sent copy either
    const own = `Own address in To ${tag}`;
    const r2 = await request.post(url('/api/inbound-email'), { headers: { 'Content-Type': 'application/json' }, data: {
      type: 'email.received',
      data: { from: `Priya <${mate.email}>`, to: [mate.inbound], cc: [], bcc: [], subject: own, text: `Note ${tag}`,
        email_id: `e2e_${tag}_own`, message_id: `<own-${tag}@e2e.test>` },
    } });
    expect(r2.status(), await r2.text()).toBe(200);
    await inboundRow(own, actor.tenantId);
    await waitFor(async () => ((await box(mate.token, 'inbox')).includes(own) ? true : null), 20_000, 1000, 'own-address mail in the Inbox');
    expect(await box(mate.token, 'sent')).not.toContain(own);
  });

  test('Bloomgard AI says which account it checked and lists only that person’s mail', async ({ request }) => {
    test.setTimeout(150_000);
    const r = await ask(request, mate.token, `List my emails that mention ${tag}.`);
    expect(r.error, JSON.stringify(r.events.slice(-3))).toBeUndefined();
    const all = JSON.stringify(r.blocks) + (r.message || '');
    expect(all).toContain(`Agent private ${tag}`);
    expect(all).not.toContain(`Admin private ${tag}`);
    expect(r.message || '').toContain(mate.email);
  });
});
