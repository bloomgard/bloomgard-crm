import { NextResponse } from 'next/server';
import { guard } from '@/lib/requireTenant';
import { createClient } from '@supabase/supabase-js';
import { Resend } from 'resend';

const supabaseUrl = process.env.NEXT_PUBLIC_SUPABASE_URL || '';
const supabaseKey = process.env.SUPABASE_SERVICE_ROLE_KEY || '';
const supabase = createClient(supabaseUrl, supabaseKey);
const resend = new Resend(process.env.RESEND_API_KEY);

export async function POST(request: Request) {
  try {
    const body = await request.json();
    // the workspace comes from the caller's session (or an in-process server call), never from the body
    const g = await guard(request, body?.tenantId || body?.parsedTenantId || null);
    if (!g.ok) return g.response;
    body.tenantId = g.tenantId;
    const { tenantId, emailId, to, subject, htmlBody, parsedTenantId, cc, files, outboundId, aiDrafted, draft } = body;

    if (!tenantId || !to || !subject || !htmlBody) {
      return NextResponse.json({ error: 'Missing required fields' }, { status: 400 });
    }

    const { data: tenant } = await supabase.from('tenants').select('*').eq('id', tenantId).single();
    if (!tenant) {
      return NextResponse.json({ error: 'Tenant not found' }, { status: 404 });
    }

    // only your own mail can be answered (or the shared pile, which answering makes yours)
    if (g.ctx && (emailId || outboundId)) {
      const { mailAccess } = await import('@/lib/mail/threads');
      const access = await mailAccess(g.ctx);
      if ((emailId && !access.canSeeEmail(String(emailId))) || (!emailId && outboundId && !access.canSeeSent(String(outboundId))))
        return NextResponse.json({ error: 'That email is not yours.' }, { status: 404 });
    }

    // the message this answers, so the reply joins its conversation in the client's mail and ours
    let inReplyTo: string | null = null;
    let references: string[] = [];
    if (emailId) {
      const { data: originalEmail } = await supabase.from('inbound_emails').select('message_id, thread_id').eq('id', emailId).eq('tenant_id', tenantId).maybeSingle();
      if (originalEmail?.message_id) {
        inReplyTo = originalEmail.message_id;
        if (originalEmail.thread_id && originalEmail.thread_id !== originalEmail.message_id) references = [originalEmail.thread_id];
      }
    } else if (outboundId) {
      // following up on something we sent, with no answer yet
      const { getRec } = await import('@/lib/platform/store');
      const sentBefore = await getRec<any>(tenantId, 'outbound_email', String(outboundId));
      if (sentBefore?.data?.message_id && !String(sentBefore.data.message_id).startsWith('resend:')) {
        inReplyTo = sentBefore.data.message_id;
        if (sentBefore.data.thread_key && sentBefore.data.thread_key !== inReplyTo) references = [sentBefore.data.thread_key];
      }
    }

    // files the browser uploaded for this email
    const { attachmentsFor } = await import('@/lib/mail/store');
    const { attachments, files: sentFiles } = await attachmentsFor(tenantId, Array.isArray(files) ? files : []);

    const { getDynamicSender, sendEmail } = require('@/lib/email');
    const fromEmail = tenant.custom_email_sender || 'support@bloomgard.co';
    const fromName = tenant.company_name || 'Bloomgard';
    
    // Uses the centralized email module so it inherits the fallback testing logic
    const sentData = await sendEmail({
      from: `${fromName} <${fromEmail}>`,
      to,
      replyTo: tenant.inbound_routing_id ? `${tenant.inbound_routing_id}@inbound.bloomgard.co` : undefined,
      subject,
      html: htmlBody,
      text: String(htmlBody).replace(/<br\s*\/?>/gi, '\n').replace(/<[^>]+>/g, ''),
      cc: cc ? String(cc).split(',').map((x: string) => x.trim()).filter(Boolean) : undefined,
      attachments: attachments.length ? attachments : undefined,
      log: {
        tenantId, sentBy: g.ctx?.email || null, source: 'inbox', inReplyTo, references,
        qn: (String(subject).match(/QN-\d{4}-\d{3}(?:-Rev-\d+)?/) || [])[0] || null, files: sentFiles, aiDrafted: !!aiDrafted, draft: typeof draft === 'string' ? draft : null,
      },
    });

    if (sentData) {
      const { logEmailSent } = await import('@/utils/usageLogger');
      await logEmailSent(tenantId, to, subject);
    }

    // Attempt to log it if it belongs to a known quote (by searching subject for QN)
    const qnMatch = subject.match(/QN-\d{4}-\d{3}(?:-Rev-\d+)?/);
    if (qnMatch) {
       const { data: quote } = await supabase.from('quotations').select('*').eq('tenant_id', tenantId).eq('qn_number', qnMatch[0]).single();
       if (quote) {
          let customMetadata = quote.custom_metadata || {};
          let conversations = customMetadata.agent_conversations || [];
          conversations.push({ role: 'agent', content: htmlBody.replace(/<[^>]+>/g, ''), timestamp: new Date().toISOString() });
          customMetadata.agent_conversations = conversations;

          await supabase.from('quotations').update({ 
              custom_metadata: customMetadata, 
              last_contact_date: new Date().toISOString() 
          }).eq('id', quote.id);
       }
    }

    return NextResponse.json({ success: true, files: sentFiles.length }, { status: 200 });
  } catch (error: any) {
    console.error("Inbox Reply Route Error:", error);
    return NextResponse.json({ error: error?.message || "Could not send the reply." }, { status: 500 });
  }
}
