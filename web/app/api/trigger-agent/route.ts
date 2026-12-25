import { NextResponse } from 'next/server';
import { likeExact } from '@/lib/sql';
import { guard } from '@/lib/requireTenant';
import { createClient } from '@supabase/supabase-js';
import { getDynamicSender, sendEmail } from '@/lib/email';
import { FAST_MODEL } from '@/lib/ai/models';
const supabaseUrl = process.env.NEXT_PUBLIC_SUPABASE_URL || 'https://dummy.supabase.co';
const supabaseKey = process.env.SUPABASE_SERVICE_ROLE_KEY || 'dummy_key';
const supabase = createClient(supabaseUrl, supabaseKey);

const AI_API_KEY = process.env.ANTHROPIC_API_KEY || process.env.OPENROUTER_API_KEY || '';
const AI_MODEL = FAST_MODEL;

export async function POST(request: Request) {
  try {
    const body = await request.json();
    // the workspace comes from the caller's session (or an in-process server call), never from the body
    const g = await guard(request, body?.tenantId || body?.parsedTenantId || null);
    if (!g.ok) return g.response;
    body.tenantId = g.tenantId;
    if (g.ctx) body.agentEmail = g.ctx.email;
    const { quoteId, tenantId, agentEmail, customMessage } = body;
    // a signed-in person sends as themselves; another caller may name an agent of this workspace
    const agentId = g.ctx?.userId || body.agentId || null;
    // the message a person approved on the Follow ups page goes out exactly as they left it
    const personal = !!(g.ctx && typeof customMessage === 'string' && customMessage.trim().length > 10);
    const draft = typeof body.draft === 'string' ? body.draft : null;

    if (!quoteId || !tenantId) {
      return NextResponse.json({ success: false, error: 'Missing quoteId or tenantId' }, { status: 400 });
    }

    const { data: quote, error: quoteError } = await supabase
      .from('quotations')
      .select(`*, clients (*), quotation_items (*)`)
      .eq('id', quoteId)
      .eq('tenant_id', tenantId)
      .single();

    if (quoteError || !quote) {
      throw new Error(`Failed to fetch quote context: ${quoteError?.message || 'Not found'}`);
    }

    const clientName = quote.clients?.company_name || quote.custom_metadata?.client_name || 'Client';
    let clientEmail = quote.client_email || quote.clients?.email || quote.clients?.email_id || quote.custom_metadata?.client_email || quote.custom_metadata?.email_id || quote.custom_metadata?.['Client Information']?.email;

    if (!clientEmail) {
      // Fallback: Check if we have received any inbound emails for this quote
      const { data: inboundEmails } = await supabase
        .from('inbound_emails')
        .select('sender_email')
        .eq('tenant_id', tenantId)                       // only this workspace's mail
        .ilike('subject', `%${likeExact(quote.qn_number)}%`)
        .order('created_at', { ascending: false })
        .limit(1);

      if (inboundEmails && inboundEmails.length > 0) {
        clientEmail = inboundEmails[0].sender_email;
      }
    }

    if (!clientEmail) {
      throw new Error('No email address found for this client. Cannot dispatch agent.');
    }
    const itemsSummary = quote.quotation_items?.map((item: any) => `${item.quantity}x ${item.item_name}`).join(', ') || 'the requested items';

    const { data: schema } = await supabase
      .from('tenant_schemas')
      .select('schema_config')
      .eq('tenant_id', tenantId)
      .single();

    const { data: tenantData } = await supabase
      .from('tenants')
      .select('*')
      .eq('id', tenantId)
      .single();

    let tone = 'Professional', englishLevel = 'Native', desperation = 'Low';
    if (schema?.schema_config) {
      const aiSettingsConfig = schema.schema_config.find((s: any) => s.is_ai_settings);
      if (aiSettingsConfig) {
        tone = aiSettingsConfig.tone || tone;
        englishLevel = aiSettingsConfig.englishLevel || englishLevel;
        desperation = aiSettingsConfig.desperation || desperation;
      }
    }

    let emailBody = '';
    if (personal) emailBody = customMessage.trim();
    else {
    const systemPrompt = `You are an automated sales assistant named Bloomgard AI, working on behalf of ${agentEmail}. 
    Your task is to write a follow-up email to a client who hasn't responded to a quote.
    
    Personality & Style:
    - Tone: ${tone}
    - English Level: ${englishLevel}
    - Desperation Level: ${desperation}
    
    CONTEXT:
    Client Name: ${clientName}
    Quote Number: ${quote.qn_number}
    Items Quoted: ${itemsSummary}
    
    ${customMessage ? `BASE MESSAGE (From User):
    "${customMessage}"` : ''}
    
    RULES:
    ${customMessage ? '- Use the BASE MESSAGE provided above as the exact core of your email.' : '- Write a polite, professional, and concise follow-up email.'}
    - Refine the text according to the Personality & Style settings.
    - Keep it under 3 paragraphs.
    - Output ONLY the email body. Do not include subject lines or conversational filler.`;

    // retries, and the backup provider, are handled in lib/ai/client.ts
    const { aiChatCompat } = await import('@/lib/ai/client');
    let aiData: any;
    try { aiData = await aiChatCompat({ model: AI_MODEL, max_tokens: 1500, messages: [{ role: "system", content: systemPrompt }] }); }
    catch (e: any) { console.error('trigger-agent: AI generation failed:', e.message); throw new Error(`AI Generation failed (${e.message})`); }
    
    if (aiData.usage) {
      const { logAiUsage } = await import('@/utils/usageLogger');
      await logAiUsage(tenantId, null, 'trigger-agent', aiData.usage);
    }
    
    emailBody = aiData.choices[0].message.content.trim();
    }

    // Transporter removed in favor of native Resend

    const tenantDomain = tenantData?.website ? new URL(tenantData.website).hostname.replace('www.', '') : undefined;
    
    // Fetch Agent Details
    let agent = null;
    if (agentId) {
      const { data } = await supabase.from('profiles').select('email, full_name, inbound_email').eq('tenant_id', tenantId).eq('id', agentId).maybeSingle();
      agent = data;
    }

    // Determine From Address
    let fromString = getDynamicSender(tenantData?.company_name, tenantData?.custom_email_sender, tenantDomain);
    if (agent && agent.email && tenantDomain && agent.email.endsWith(`@${tenantDomain}`)) {
      fromString = `${agent.full_name || 'Agent'} <${agent.email}>`;
    }

    // Determine Reply-To
    let replyTo = tenantData?.inbound_routing_id ? `${tenantData.inbound_routing_id}@inbound.bloomgard.co` : `${tenantId}@inbound.bloomgard.co`;
    if (agent && agent.inbound_email) {
      replyTo = agent.inbound_email;
    }

    const mailOptions = {
      from: fromString,
      to: clientEmail,
      replyTo: replyTo,
      subject: `Following up on Quote ${quote.qn_number}`,
      text: emailBody,
      log: personal
        ? { tenantId, sentBy: g.ctx!.email, source: 'followup' as const, quoteId: quote.id, qn: quote.qn_number, draft, aiDrafted: false }
        : { tenantId, sentBy: null, source: 'agent' as const, quoteId: quote.id, qn: quote.qn_number, aiDrafted: true },
    };

    const sentData = await sendEmail(mailOptions);
    
    if (sentData) {
      const { logEmailSent } = await import('@/utils/usageLogger');
      await logEmailSent(tenantId, clientEmail, mailOptions.subject);
    }
    
    const now = new Date().toISOString();

    // read again: the quote may have been edited while the email was written and sent
    const { data: latest } = await supabase.from('quotations').select('custom_metadata').eq('id', quoteId).single();
    let meta: any = latest ? latest.custom_metadata : quote.custom_metadata;
    if (typeof meta === 'string') { try { meta = JSON.parse(meta); } catch (e) { meta = {}; } }
    if (!meta) meta = {};
    if (!meta.agent_conversations) meta.agent_conversations = [];

    meta.agent_conversations.push({
      role: 'agent',
      content: emailBody,
      timestamp: now
    });

    if (!meta.agent_summary) {
      meta.agent_summary = "Initial Follow-up Email Sent.";
    }

    await supabase.from('quotations').update({ follow_up_status: 'Agent Dispatched', last_contact_date: now, custom_metadata: meta }).eq('id', quoteId);
    await supabase.from('status_logs').insert([{ quotation_id: quoteId, old_status: quote.status, new_status: quote.status, comments: personal ? `Follow-up email sent by ${agentEmail}.` : `AI Agent dispatched automated follow-up email. Triggered by ${agentEmail}.` }]);

    // Create or update email_threads
    if (agentId) {
      const { data: existingThread } = await supabase.from('email_threads').select('id').eq('quote_id', quoteId).eq('agent_id', agentId).maybeSingle();
      if (existingThread) {
        await supabase.from('email_threads').update({ triage_status: 'outgoing', last_updated: now, ai_draft_text: null }).eq('id', existingThread.id);
      } else {
        await supabase.from('email_threads').insert({
          tenant_id: tenantId,
          quote_id: quoteId,
          agent_id: agentId,
          triage_status: 'outgoing',
          last_updated: now
        });
      }
    }

    return NextResponse.json({ success: true, message: 'Agent dispatched successfully' });

  } catch (error: any) {
    console.error('Agent Trigger Error:', error);
    return NextResponse.json({ success: false, error: error.message }, { status: 500 });
  }
}