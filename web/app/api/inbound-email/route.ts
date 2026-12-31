import { NextResponse, after } from 'next/server';
import { likeExact, filterSafe } from '@/lib/sql';
import { createClient } from '@supabase/supabase-js';
import { Resend } from 'resend';
import crypto from 'crypto';
import { FAST_MODEL } from '@/lib/ai/models';

const supabaseUrl = process.env.NEXT_PUBLIC_SUPABASE_URL || '';
const supabaseKey = process.env.SUPABASE_SERVICE_ROLE_KEY || '';
const supabase = createClient(supabaseUrl, supabaseKey);
const resend = new Resend(process.env.RESEND_API_KEY);

const AI_API_KEY = process.env.OPENROUTER_API_KEY || '';
const AI_MODEL = FAST_MODEL;

import { SENT_BY_HEADER, sentByMark } from '@/lib/email';

export const maxDuration = 60;

/**
 * Resend signs webhooks the Svix way: HMAC-SHA256 over "id.timestamp.body" with the base64 key after "whsec_".
 * Enforced only when RESEND_WEBHOOK_SECRET is set, so local tests and older setups keep working.
 */
function signatureOk(raw: string, headers: Headers) {
  const secret = process.env.RESEND_WEBHOOK_SECRET;
  // Deployed, an unsigned webhook is never trusted: without the secret anyone could post mail into
  // any workspace. Locally (tests, development) it is optional.
  if (!secret) return !process.env.VERCEL;
  const id = headers.get('svix-id'), ts = headers.get('svix-timestamp'), sig = headers.get('svix-signature');
  if (!id || !ts || !sig) return false;
  if (Math.abs(Date.now() / 1000 - Number(ts)) > 300) return false; // replayed or stale
  const key = Buffer.from(secret.replace(/^whsec_/, ''), 'base64');
  const expected = crypto.createHmac('sha256', key).update(`${id}.${ts}.${raw}`).digest();
  return sig.split(' ').some((part) => {
    const [, value] = part.split(',');
    const got = Buffer.from(value || '', 'base64');
    return got.length === expected.length && crypto.timingSafeEqual(got, expected);
  });
}

export async function POST(request: Request) {
  try {
    const raw = await request.text();
    if (!signatureOk(raw, request.headers)) {
      return NextResponse.json({ error: 'Invalid signature' }, { status: 401 });
    }
    const payload = JSON.parse(raw || '{}');
    // 2. Safely Extract fromAddress
    const fromAddress = payload.data?.from || '';
    if (!fromAddress) {
      return NextResponse.json({ message: 'No from address' }, { status: 200 });
    }

    // 2. Which of our addresses it came to. Not only the first To: a copy someone sends themselves
    // arrives with our address in Bcc, and forwarded mail can carry it in Cc.
    const bare = (a: any) => String(String(a || '').match(/<([^>]+)>/)?.[1] || a || '').toLowerCase().trim();
    const listOf = (v: any) => (Array.isArray(v) ? v : v ? [v] : []).map(bare).filter((a: string) => a.includes('@'));
    const firstTo = listOf(payload.data?.to)[0] || '';
    // received_for is where it was really delivered. Mail a mailbox forwards here by a rule keeps its own To
    // (sales@acme.com), so without this our address would be nowhere in it.
    const candidates = [...new Set([...listOf(payload.data?.received_for), ...listOf(payload.data?.to), ...listOf(payload.data?.cc), ...listOf(payload.data?.bcc)])];
    if (!candidates.length) {
      return NextResponse.json({ error: 'Missing to address' }, { status: 400 });
    }
    const ours = (a: string) => a.endsWith('@inbound.bloomgard.co');

    // 3. Routing Lookup (User-level or Workspace-level)
    let tenantId: string | null = null;
    let agentId: string | null = null;
    let ownerEmail: string | null = null;   // whose account this came in on: their mail only
    let tenant = null;

    const routeOf = async (addr: string) => {
      const local = addr.split('@')[0];
      // a person's own forwarding address
      const { data: profile } = await supabase.from('profiles').select('id, tenant_id, email')
        .ilike('inbound_email', likeExact(addr)).maybeSingle();
      if (profile) return { tenantId: profile.tenant_id as string, agentId: profile.id as string, ownerEmail: profile.email ? String(profile.email).toLowerCase() : null };
      // a workspace's own domain: its reply subdomain (reply.acme.com), or the domain itself when Bloomgard is its
      // mailbox. Any address on it belongs to that workspace. Before the slug below, or sales@acme.com would go to
      // whichever workspace happens to have the slug "sales".
      const atDomain = addr.split('@')[1] || '';
      if (atDomain && !ours(addr)) {
        const { data: byReply } = await supabase.from('tenants').select('id')
          .eq('features_jsonb->email_domain->reply->>name', atDomain).limit(1);
        if (byReply?.length) return { tenantId: byReply[0].id as string, agentId: null, ownerEmail: null };
        const { data: byMailbox } = await supabase.from('tenants').select('id')
          .eq('features_jsonb->email_domain->>name', atDomain).eq('features_jsonb->email_domain->mailbox->>on', 'true').limit(1);
        if (byMailbox?.length) return { tenantId: byMailbox[0].id as string, agentId: null, ownerEmail: null };
      }
      // the workspace's routing id or slug, and a raw workspace id: only on our domain (or the first To, as before)
      const slugOk = ours(addr) || addr === firstTo;
      if (slugOk && local && filterSafe(local)) {
        const { data: routedTenant } = await supabase.from('tenants').select('id')
          .or(`inbound_routing_id.eq.${local},routing_slug.eq.${local}`).maybeSingle();
        if (routedTenant) return { tenantId: routedTenant.id as string, agentId: null, ownerEmail: null };
      }
      if (slugOk && /^[0-9a-f-]{36}$/i.test(local)) {
        const { data: uuidTenant } = await supabase.from('tenants').select('id').eq('id', local).maybeSingle();
        if (uuidTenant) return { tenantId: uuidTenant.id as string, agentId: null, ownerEmail: null };
      }
      return null;
    };
    for (const addr of [...candidates.filter(ours), ...candidates.filter((a) => !ours(a))]) {
      const r = await routeOf(addr);
      if (r) { ({ tenantId, agentId, ownerEmail } = r); break; }
    }

    if (!tenantId) {
      console.error(`Tenant/Agent not found for email: ${candidates.join(', ')}`);
      return NextResponse.json({ error: 'Routing not found' }, { status: 400 });
    }

    const { data: tenantData } = await supabase
      .from('tenants')
      .select('id, company_name, ai_enabled')
      .eq('id', tenantId)
      .single();
    tenant = tenantData;
    if (!tenant) {
      console.error(`Tenant row missing for id: ${tenantId}`);
      return NextResponse.json({ error: 'Tenant not found' }, { status: 200 });
    }

    // Production and previews share one database and every Resend webhook receives every email, so the same
    // message can arrive more than once. A secondary receiver (previews: INBOUND_ROLE=secondary) gives the
    // primary a head start, and nobody files a Message-ID that is already stored.
    const incomingMessageId = payload.data?.message_id || '';
    if (process.env.INBOUND_ROLE === 'secondary') await new Promise((r) => setTimeout(r, 8000));
    if (incomingMessageId) {
      const { data: dup } = await supabase.from('inbound_emails').select('id')
        .eq('tenant_id', tenant.id).eq('message_id', incomingMessageId).limit(1);
      if (dup && dup.length) return NextResponse.json({ success: true, duplicate: true }, { status: 200 });
    }

    // 4. Fetch Full Email Body & Extract Threading Headers
    const emailId = payload.data?.email_id;
    let bodyText = payload.data?.text || '';
    let bodyHtml = payload.data?.html || '';
    let fullEmailObj: any = null;

    if (emailId) {
      const { data: fullEmail, error: fetchError } = await resend.emails.receiving.get(emailId);
      if (!fetchError && fullEmail) {
        fullEmailObj = fullEmail;
        bodyText = fullEmail.text || bodyText;
        bodyHtml = fullEmail.html || bodyHtml;
      }
    }

    // The conversation this belongs to: the first message's id (References lists the chain, oldest
    // first), else the message it answers, else its own id. lib/mail/store.ts explains why.
    const hdr = (name: string) => {
      const h = fullEmailObj?.headers;
      if (!h) return '';
      if (Array.isArray(h)) return String(h.find((x: any) => x.name?.toLowerCase() === name)?.value || '');
      const k = Object.keys(h).find((x) => x.toLowerCase() === name);
      return k ? String(h[k] || '') : '';
    };
    // a copy we sent to this workspace's other inbox, forwarded back by it: the original is already here
    const { COPY_HEADER, copyMark, sendCopy } = await import('@/lib/mail/copies');
    if (hdr(COPY_HEADER.toLowerCase()) === copyMark(tenant.id)) return NextResponse.json({ success: true, copy: true }, { status: 200 });
    const { threadKeyOf } = await import('@/lib/mail/store');
    const threadId = threadKeyOf({
      references: hdr('references'),
      inReplyTo: fullEmailObj?.in_reply_to || hdr('in-reply-to'),
      messageId: payload.data?.message_id || payload.data?.id,
    });

    const clientEmail = payload.data.from;
    const clientMessage = bodyText || bodyHtml || 'No message body.';

    // 5. Database Insertion
    const { data: insertedEmail, error: insertError } = await supabase
      .from('inbound_emails')
      .insert({
        tenant_id: tenant.id,
        sender_email: clientEmail,
        subject: payload.data.subject,
        body_text: bodyText,
        body_html: bodyHtml,
        message_id: payload.data.message_id || '',
        thread_id: threadId
      })
      .select('id')
      .single();

    if (insertError) {
      console.error('Error inserting inbound email:', insertError);
    }
    // From someone on the team. It is a copy of mail they sent from their own mailbox (their Sent
    // mail) only when their own Bloomgard address is in its Cc or Bcc. One they forwarded in
    // ("Fwd: …") is their incoming mail. Anything else is mail to whoever's address it came in on:
    // a colleague writing to the CEO, whose mailbox forwards here, is the CEO's incoming mail.
    const senderAddr = bare(clientEmail);
    let sentCopy: { owner: string; to: string[] } | null = null;
    if (senderAddr) {
      const { data: member } = await supabase.from('profiles').select('email, inbound_email').eq('tenant_id', tenant.id).ilike('email', likeExact(senderAddr)).maybeSingle();
      if (member?.email) {
        const me = String(member.email).toLowerCase();
        const myAddr = String(member.inbound_email || '').toLowerCase().trim();
        const copiedToMe = !!myAddr && [...listOf(payload.data?.cc), ...listOf(payload.data?.bcc)].includes(myAddr);
        if (/^\s*(fwd?|fw)\s*:/i.test(String(payload.data?.subject || ''))) ownerEmail = ownerEmail || me;
        else if (copiedToMe) sentCopy = { owner: me, to: [...listOf(payload.data?.to), ...listOf(payload.data?.cc)].filter((a: string) => !ours(a) && a !== senderAddr) };
      }
    }
    // mail that came in on someone's own address is theirs alone (lib/mail/threads.ts)
    if (insertedEmail?.id && (sentCopy || ownerEmail)) {
      try {
        const { setEmailOwner } = await import('@/lib/mail/threads');
        if (sentCopy) await setEmailOwner(tenant.id, insertedEmail.id, sentCopy.owner, 'sent', sentCopy.to);
        else await setEmailOwner(tenant.id, insertedEmail.id, ownerEmail!);
      } catch (err) { console.error('Could not record whose email this is:', err); }
    }

    // --- SYNCHRONOUS LOGGING TO QUOTE ---
    // Moved to 'after()' so the webhook instantly returns 200 OK to Resend and avoids timeouts!
    after(async () => {
      // the company's other inbox, if it has one. Shared mail only: mail on someone's own address is theirs alone
      if (insertedEmail?.id && !ownerEmail && !sentCopy) {
        try {
          await sendCopy(tenant.id, { emailId, from: String(clientEmail), to: firstTo || candidates[0], subject: payload.data?.subject || '', text: bodyText, html: bodyHtml, header: hdr });
        } catch (err) { console.error('Could not copy to the other inbox:', err); }
      }
      // files that came with it: copied into storage now, because the provider's links expire
      if (insertedEmail?.id && emailId && (payload.data?.attachments?.length || fullEmailObj?.attachments?.length)) {
        try {
          const { saveInboundFiles } = await import('@/lib/mail/store');
          await saveInboundFiles(tenant.id, insertedEmail.id, emailId);
        } catch (err) { console.error('Could not keep the attachments:', err); }
      }

      // a copy of our own sent mail: nothing to match, draft or read for leads
      if (sentCopy) return;
      // Mail this workspace sent through Bloomgard to an address on its own domain. It is filed, but no AI or
      // automation runs on it: an automation that emails sales@acme.com would otherwise set itself off for ever.
      if (hdr(SENT_BY_HEADER.toLowerCase()) === sentByMark(tenant.id)) return;

      // Bloomgard AI notes who wrote: our own people on their own, known clients as customers, and
      // asks the person whose mail it is about anyone else (Company data → Auto-captured)
      try {
        const { learnFromEmail } = await import('@/lib/aiLearn');
        await learnFromEmail(tenant.id, { from: String(payload.data?.from || clientEmail || ''), subject: payload.data?.subject || '', emailId: insertedEmail?.id || null, owner: ownerEmail });
      } catch (err) { console.warn('Could not learn from the sender:', (err as any)?.message); }

      const subjectLine = payload.data.subject || '';
      const qnMatch = subjectLine.match(/QN-\d{4}-\d{3}(?:-Rev-\d+)?/);
  
      // 1) The QN number in the subject is the strongest signal.
      // 2) Otherwise match the sender to a known client and use that client's latest quote.
      // 3) Otherwise this is a new enquiry: keep it in the inbox, attach it to nothing.
      // Mail that came in on someone's own address is matched only to that person's own quotes.
      const ownQuotes = (q: any) => (ownerEmail ? q.ilike('created_by_email', likeExact(ownerEmail)) : q);
      let quote: any = null;
      if (qnMatch) {
        const { data } = await ownQuotes(supabase.from('quotations').select('*')
          .eq('tenant_id', tenant.id).eq('qn_number', qnMatch[0])).limit(1);
        quote = data?.[0] || null;
      } else {
        const senderAddress = (String(clientEmail).match(/[^\s<>"']+@[^\s<>"']+/)?.[0] || '').toLowerCase();
        if (senderAddress) {
          const { data: clients } = await supabase.from('clients').select('id')
            .eq('tenant_id', tenant.id).ilike('email_id', `%${likeExact(senderAddress)}%`);
          if (clients && clients.length > 0) {
            const { data } = await ownQuotes(supabase.from('quotations').select('*')
              .eq('tenant_id', tenant.id).in('client_id', clients.map((c: any) => c.id)))
              .order('created_at', { ascending: false }).limit(1);
            quote = data?.[0] || null;
          }
        }
      }

      if (quote) {
        let customMetadata = quote.custom_metadata || {};
        let conversations = customMetadata.agent_conversations || [];
        conversations.push({ role: 'client', content: clientMessage, timestamp: new Date().toISOString() });
        customMetadata.agent_conversations = conversations;
  
        await supabase.from('quotations').update({ 
           custom_metadata: customMetadata, 
           last_contact_date: new Date().toISOString() 
        }).eq('id', quote.id);
        
        await supabase.from('status_logs').insert([{
           quotation_id: quote.id,
           old_status: quote.status,
           new_status: quote.status,
           comments: `Client replied via Email. Logged to conversation history.`
        }]);

        // Ensure a triage thread exists for this quote and mark it as needing attention.
        let threadRowId: string | null = null;
        const { data: existingThread } = await supabase
          .from('email_threads').select('id').eq('quote_id', quote.id).maybeSingle();
        if (existingThread) {
          threadRowId = existingThread.id;
          await supabase.from('email_threads')
            .update({ triage_status: 'incoming', ai_draft_text: null, last_updated: new Date().toISOString() })
            .eq('id', existingThread.id);
        } else {
          const { data: newThread } = await supabase.from('email_threads').insert({
            tenant_id: tenant.id,
            quote_id: quote.id,
            agent_id: agentId,
            triage_status: 'incoming',
            last_updated: new Date().toISOString(),
          }).select('id').single();
          threadRowId = newThread?.id || null;
        }

        // Generate an AI draft reply for human review (never auto-sent).
        if (tenant.ai_enabled) {
          const { processAiAutoReply } = require('@/lib/ai-reply');
          try {
            const res = await processAiAutoReply(threadId, tenant.id, agentId, quote.id, threadRowId);
            console.log('AI draft generation finished:', res);
          } catch (err) {
            console.error("AI draft generation failed:", err);
          }
        }
      }

      // Not a reply on a quote: read it for a lead (enquiry or not, with the sender's details and
      // the items matched to the catalogue). It is kept, so nobody has to press anything.
      if (!quote && insertedEmail?.id && tenant.ai_enabled !== false) {
        try {
          const { captureFromEmail } = await import('@/lib/platform/leads');
          await captureFromEmail(tenant.id, insertedEmail.id, { owner_email: ownerEmail });
        } catch (err) { console.error('lead capture failed:', err); }
      }

      // automations and plugins hear about every client email, attached to a quote or not
      try {
        const { emit } = await import('@/lib/platform/events');
        await emit({ type: 'email.received', tenantId: tenant.id, quoteId: quote?.id || null, actorEmail: null,
          data: { from: clientEmail, subject: subjectLine, body: String(clientMessage || '').slice(0, 4000), email_id: insertedEmail?.id || null, qn: quote?.qn_number || null, new_enquiry: !quote } });
      } catch (err) { console.error('email.received automations failed:', err); }
    });

    // Return 200 immediately on success, ensuring Resend doesn't retry
    return NextResponse.json({ success: true }, { status: 200 });

  } catch (error: any) {
    console.error('Webhook Error:', error);
    return NextResponse.json({ error: 'Internal Server Error' }, { status: 500 });
  }
}
