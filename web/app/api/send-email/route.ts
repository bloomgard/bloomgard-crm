import { NextResponse } from 'next/server';
import { guard } from '@/lib/requireTenant';
import { Resend } from 'resend';
import { createClient } from '@supabase/supabase-js';

// Environment Variables Only
const resend = new Resend(process.env.RESEND_API_KEY);
const supabaseUrl = process.env.NEXT_PUBLIC_SUPABASE_URL || '';
const supabaseKey = process.env.SUPABASE_SERVICE_ROLE_KEY || '';
const supabase = createClient(supabaseUrl, supabaseKey);

// Define headers that allow Android WebView/cross-origin to communicate with the server
const corsHeaders = {
  'Access-Control-Allow-Methods': 'GET, POST, OPTIONS',
  'Access-Control-Allow-Headers': 'Content-Type, Authorization, Accept',
};

// The Preflight Handler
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
    const { 
      to, 
      cc, 
      bcc, 
      subject, 
      message, 
      html,
      attachments, 
      tenantId, 
      companyName, 
      customSender,
      inReplyTo,
      references
    } = body;

    if (!to || !subject || (!message && !html)) {
      return NextResponse.json({ success: false, error: 'Missing required fields' }, { status: 400, headers: corsHeaders });
    }

    // 1. Fix the 'From' Address: strictly use the verified domain email address provided by the frontend payload
    const fromName = String(companyName || 'Bloomgard Support').replace(/[<>"\r\n]/g, '').slice(0, 100);
    // only an address this workspace owns (lib/security/sender.ts): never another company's
    const { permittedSender } = await import('@/lib/security/sender');
    const sender = await permittedSender(tenantId, customSender, { request: req, actor: g.ctx ? { id: g.ctx.userId, email: g.ctx.email, role: g.ctx.role } : null });
    if (sender.refused) return NextResponse.json({ success: false, error: sender.message }, { status: 400, headers: corsHeaders });
    const fromEmail = sender.email;
    const fromString = `${fromName} <${fromEmail}>`;

    // 2. Add 'Reply-To': dynamic inbound routing address (from settings/slug)
    let replyToAddress = undefined;
    if (body.routingSlug) {
      replyToAddress = `${body.routingSlug}@inbound.bloomgard.co`;
    } else if (tenantId) {
      const { data: tenant } = await supabase.from('tenants').select('inbound_routing_id').eq('id', tenantId).single();
      if (tenant?.inbound_routing_id) {
        replyToAddress = `${tenant.inbound_routing_id}@inbound.bloomgard.co`;
      } else {
        replyToAddress = `${tenantId}@inbound.bloomgard.co`; // Fallback
      }
    }

    const formattedAttachments = (attachments || []).filter((att: any) => att?.base64).map((att: any) => {
      const base64Data = att.base64.includes(',') ? att.base64.split(',')[1] : att.base64;
      return { filename: att.filename, content: Buffer.from(base64Data, 'base64') };
    });
    const { attachmentsFor } = await import('@/lib/mail/store');
    const uploaded = await attachmentsFor(tenantId, (attachments || []).filter((att: any) => att?.path));
    const { sendEmail } = await import('@/lib/email');
    let data;
    try {
      data = await sendEmail({
        from: fromString,
        to: typeof to === 'string' ? to.split(',').map((s: string) => s.trim()) : to,
        replyTo: replyToAddress,
        subject,
        text: message || String(html || '').replace(/<[^>]+>/g, ''),
        html,
        cc: cc && String(cc).trim() ? String(cc).split(',').map((s: string) => s.trim()) : undefined,
        bcc: bcc && String(bcc).trim() ? String(bcc).split(',').map((s: string) => s.trim()) : undefined,
        attachments: [...formattedAttachments, ...uploaded.attachments],
        log: {
          tenantId, sentBy: g.ctx?.email || null, source: 'compose',
          inReplyTo: inReplyTo || null, references: references ? String(references).split(/\s+/).filter(Boolean) : [],
          files: uploaded.files,
        },
      });
    } catch (error: any) {
      console.error('Email Delivery Error:', error);
      return NextResponse.json({ success: false, error: error.message || 'Failed to send email' }, { status: 400, headers: corsHeaders });
    }

    return NextResponse.json({ success: true, data }, { status: 200, headers: corsHeaders });

  } catch (error: any) {
    console.error('Server Crash:', error);
    return NextResponse.json({ success: false, error: error.message || 'Internal Server Error' }, { status: 500, headers: corsHeaders });
  }
}
