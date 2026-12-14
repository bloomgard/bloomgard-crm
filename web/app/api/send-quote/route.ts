import { NextResponse } from 'next/server';
import { guard } from '@/lib/requireTenant';
import { getDynamicSender, sendEmail } from '@/lib/email';
import { createClient } from '@supabase/supabase-js';

const supabaseUrl = process.env.NEXT_PUBLIC_SUPABASE_URL || '';
const supabaseKey = process.env.SUPABASE_SERVICE_ROLE_KEY || '';
const supabase = createClient(supabaseUrl, supabaseKey);

// Define headers that allow Android WebView to communicate with the server
const corsHeaders = {
  'Access-Control-Allow-Methods': 'GET, POST, OPTIONS',
  'Access-Control-Allow-Headers': 'Content-Type, Authorization, Accept',
};

// 1. The Preflight Handler (Android needs this)
export async function OPTIONS() {
  return new NextResponse(null, { status: 200, headers: corsHeaders });
}

export async function POST(req: Request) {
  try {
    const body = await req.json();
    // the workspace comes from the caller's session (or an in-process server call), never from the body
    const g = await guard(req, body?.tenantId || body?.parsedTenantId || null);
    if (!g.ok) return g.response;
    body.tenantId = g.tenantId;
    if (g.ctx) { body.agentEmail = g.ctx.email; body.agentId = g.ctx.userId; }
    const { to, cc, bcc, subject, message, attachments, agentEmail, agentId, senderPreference, tenantId, companyName, customSender } = body;

    if (!to || !subject || !message) {
      return NextResponse.json({ success: false, error: 'Missing required fields' }, { status: 400, headers: corsHeaders });
    }

    // Fetch Agent Details
    let agent = null;
    if (agentId) {
      const { data } = await supabase.from('profiles').select('email, full_name, inbound_email').eq('tenant_id', tenantId).eq('id', agentId).maybeSingle();
      agent = data;
    }

    // Extract domain from user email if tenant domain not explicitly passed
    const tenantDomain = agentEmail ? agentEmail.split('@')[1] : undefined;
    // only an address this workspace owns (lib/security/sender.ts): never another company's
    const { permittedSender, senderRules, senderAllowed } = await import('@/lib/security/sender');
    const actor = g.ctx ? { id: g.ctx.userId, email: g.ctx.email, role: g.ctx.role } : null;
    const safeName = String(companyName || '').replace(/[<>"\r\n]/g, '').slice(0, 100) || undefined;
    const wanted = customSender || (tenantDomain ? `billing@${tenantDomain}` : '');
    const rules = await senderRules(tenantId);
    // a sender named in the request must be one this workspace may use: otherwise nothing is sent (and it is logged).
    // With none named, billing@ its verified domain, else its own sender.
    let fromEmail: string;
    if (customSender) {
      const sender = await permittedSender(tenantId, customSender, { request: req, actor });
      if (sender.refused) return NextResponse.json({ success: false, error: sender.message }, { status: 400, headers: corsHeaders });
      fromEmail = sender.email;
    } else fromEmail = wanted && senderAllowed(wanted, rules) ? wanted : (rules.own || 'support@bloomgard.co');
    let fromString = getDynamicSender(safeName, fromEmail);

    if (senderPreference === 'personal' && agent && agent.email && tenantDomain && agent.email.endsWith(`@${tenantDomain}`) && senderAllowed(agent.email, rules)) {
      fromString = `${agent.full_name || 'Agent'} <${agent.email}>`;
    }

    const formattedAttachments = (attachments || []).filter((att: any) => att?.base64).map((att: any) => {
      const base64Data = att.base64.includes(',') ? att.base64.split(',')[1] : att.base64;
      return {
        filename: att.filename,
        content: Buffer.from(base64Data, 'base64')
      };
    });
    // files uploaded straight to storage (bigger ones, several at once)
    const { attachmentsFor, ensureBucket, BUCKET } = await import('@/lib/mail/store');
    const uploaded = await attachmentsFor(tenantId, (attachments || []).filter((att: any) => att?.path));
    formattedAttachments.push(...uploaded.attachments);
    // keep a copy of the inline ones too, so Sent mail can open them later
    const sentFiles = [...uploaded.files];
    try {
      const { db } = await import('@/lib/agent/core');
      const crypto = await import('node:crypto');
      if (formattedAttachments.length > uploaded.attachments.length) await ensureBucket();
      for (const att of formattedAttachments.slice(0, formattedAttachments.length - uploaded.attachments.length)) {
        const path = `${tenantId}/out/${crypto.randomUUID()}/${String(att.filename || 'file').replace(/[^\w.\- ()]+/g, '_')}`;
        const { error } = await db.storage.from(BUCKET).upload(path, att.content, { upsert: true });
        if (!error) sentFiles.push({ filename: att.filename || 'file', content_type: 'application/octet-stream', size: att.content.length, path });
      }
    } catch (e) { console.error('Could not keep a copy of the attachments:', e); }

    let replyToAddress = agentEmail;
    if (tenantId) {
      const { data: tenant } = await supabase.from('tenants').select('inbound_routing_id').eq('id', tenantId).single();
      if (tenant?.inbound_routing_id) {
        replyToAddress = `${tenant.inbound_routing_id}@inbound.bloomgard.co`;
      } else {
        replyToAddress = `${tenantId}@inbound.bloomgard.co`;
      }
    }

    if (agent && agent.inbound_email) {
      replyToAddress = agent.inbound_email;
    }

    const emailPayload: any = {
      from: fromString,
      to: to.split(',').map((s: string)=>s.trim()),
      replyTo: replyToAddress,
      subject: subject,
      text: message, 
      attachments: formattedAttachments,
      log: {
        tenantId, sentBy: agentEmail || null, source: body.quoteId ? 'quote' : 'compose',
        quoteId: body.quoteId || null, qn: (String(subject).match(/QN-\d{4}-\d{3}(?:-Rev-\d+)?/) || [])[0] || null,
        files: sentFiles, aiDrafted: !!body.aiDrafted, draft: typeof body.draft === 'string' ? body.draft : null,
      },
    };
    
    if (cc && cc.trim()) emailPayload.cc = cc.split(',').map((s: string)=>s.trim());
    if (bcc && bcc.trim()) emailPayload.bcc = bcc.split(',').map((s: string)=>s.trim());

    let data;
    try {
      data = await sendEmail(emailPayload);
      
      // Log Email Usage
      if (data && tenantId) {
        const { logEmailSent } = await import('@/utils/usageLogger');
        await logEmailSent(tenantId, to, subject);
      }
      
    } catch (sendError: any) {
      console.error('Email Delivery Error:', sendError);
      return NextResponse.json({ success: false, error: sendError.message || 'Failed to send email' }, { status: 400, headers: corsHeaders });
    }

    return NextResponse.json({ success: true, data }, { status: 200, headers: corsHeaders });

  } catch (error: any) {
    console.error('Server Crash:', error);
    return NextResponse.json({ success: false, error: error.message || 'Internal Server Error' }, { status: 500, headers: corsHeaders });
  }
}