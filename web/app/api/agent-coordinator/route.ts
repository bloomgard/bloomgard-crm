import { NextResponse } from 'next/server';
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
    // a signed-in manager or admin of this workspace (or an in-process server call) runs its agents
    const g = await guard(request, body?.tenantId || null);
    if (!g.ok) return g.response;
    if (g.ctx && !g.ctx.isManager) return NextResponse.json({ success: false, error: 'Only managers and admins run the follow-up agents.' }, { status: 403 });
    const tenantId = g.tenantId;

    if (!tenantId) {
      return NextResponse.json({ success: false, error: 'Missing tenantId' }, { status: 400 });
    }

    // 1. Fetch Custom Agents from schema
    const { data: schema, error: schemaErr } = await supabase
      .from('tenant_schemas')
      .select('schema_config')
      .eq('tenant_id', tenantId)
      .single();

    const { data: tenantData } = await supabase
      .from('tenants')
      .select('company_name, custom_email_sender')
      .eq('id', tenantId)
      .single();

    if (schemaErr || !schema) throw new Error("Could not load schema.");
    
    const agentConfig = schema.schema_config.find((s: any) => s.is_agent_config);
    const customAgents = agentConfig ? agentConfig.agents : [];

    const aiSettingsConfig = schema.schema_config.find((s: any) => s.is_ai_settings);
    const tone = aiSettingsConfig?.tone || 'Professional';
    const englishLevel = aiSettingsConfig?.englishLevel || 'Native';
    const desperation = aiSettingsConfig?.desperation || 'Low';

    if (!customAgents || customAgents.length === 0) {
       return NextResponse.json({ success: true, message: 'No autonomous agents configured in this workspace.' });
    }

    // 2. Fetch all quotes needing follow-up (Inquiry status, not dispatched)
    const { data: quotes, error: quotesErr } = await supabase
      .from('quotations')
      .select(`*, clients (*), quotation_items (*)`)
      .eq('tenant_id', tenantId)
      .is('follow_up_status', null);

    if (quotesErr || !quotes) throw new Error("Could not load quotes.");

    // 3. Filter quotes that have an assigned custom agent
    let tasks: any[] = [];
    quotes.forEach((q: any) => {
      let meta = q.custom_metadata;
      if (typeof meta === 'string') { try { meta = JSON.parse(meta); } catch(e) { meta = {}; } }
      if (meta && meta.agent_id) {
         const assignedAgent = customAgents.find((a: any) => a.id === meta.agent_id);
         if (assignedAgent) {
             // Respect manual control (auto_send)
             if (assignedAgent.auto_send === false) return;
             
             // Respect frequency
             const freq = assignedAgent.frequency;
             let isDue = true;
             if (freq !== 0 && freq !== 'Immediate') {
                 const targetDate = new Date(q.created_at);
                 if (typeof freq === 'number') {
                    targetDate.setDate(targetDate.getDate() + freq);
                 } else {
                    if (freq === 'Daily') targetDate.setDate(targetDate.getDate() + 1);
                    if (freq === '3 Days') targetDate.setDate(targetDate.getDate() + 3);
                    if (freq === 'Weekly') targetDate.setDate(targetDate.getDate() + 7);
                 }
                 if (new Date() < targetDate) isDue = false;
             }
             
             if (isDue) {
                 tasks.push({ quote: q, agent: assignedAgent });
             }
         }
      }
    });

    if (tasks.length === 0) {
      return NextResponse.json({ success: true, message: 'No pending actions required. All assigned quotes have already been followed up on.' });
    }

    // 4. Group by Agent Email & Rank by Importance
    // We want agents with higher importance (10) to process first to not overwhelm the client
    tasks.sort((a, b) => (b.agent.importance || 5) - (a.agent.importance || 5));
    
    let processedCount = 0;

    // 5. Execute scheduled follow-ups
    // Transporter removed in favor of native Resend
    // Try to extract domain from tenant data or website if available
    // If not, it will fallback inside getDynamicSender
    const tenantDomain = (tenantData as any)?.website ? new URL((tenantData as any).website).hostname.replace('www.', '') : undefined;
    const fromString = getDynamicSender(tenantData?.company_name, tenantData?.custom_email_sender, tenantDomain);

    for (const task of tasks) {
      const { quote, agent } = task;

      const clientName = quote.clients?.company_name || quote.custom_metadata?.client_name || 'Client';
      const clientEmail = quote.clients?.email_id || quote.custom_metadata?.email_id;
      
      if (!clientEmail) continue;

      const itemsSummary = quote.quotation_items?.map((item: any) => `${item.quantity}x ${item.item_name}`).join(', ') || 'the requested items';
      
      const mode = agent.mode || 'email';

      const promptContext = `
      Your Identity: 
      - Name: ${agent.name}
      - Email: ${agent.email}
      - Phone: ${agent.phone}
      
      Your Primary Task: ${agent.task}
      
      Personality & Style:
      - Tone: ${tone}
      - English Level: ${englishLevel}
      - Desperation Level: ${desperation}
      
      Core Instructions & Policy: 
      ${agent.instructions}
      
      CONTEXT:
      Client Name: ${clientName}
      Quote Number: ${quote.qn_number}
      Items Quoted: ${itemsSummary}
      `;

      try {
        if (mode === 'call') {
          const clientPhone = quote.clients?.phone_number || quote.custom_metadata?.phone_number;
          if (!clientPhone) {
            console.warn(`No phone number for quote ${quote.qn_number}, skipping voice call.`);
            continue;
          }

          const callTaskPrompt = `You are an automated voice agent acting on behalf of a company. 
          ${promptContext}
          RULES:
          - Speak naturally and professionally to the client on the phone.
          - Strictly follow your core instructions and tone.
          - Achieve the assigned task over this phone call.`;

          // Nothing reaches a client without a person's OK. An AI phone call is client-facing, so
          // instead of dialing it goes in Permissions with its script; a person makes (or approves)
          // the call. Automatic AI calls come back once a calls provider is connected in Plugins.
          const { createTask } = await import('@/lib/platform/tasks');
          const callTask = {
            title: `Call ${clientName || 'the client'} about ${quote.qn_number}`,
            type: 'todo' as const, source: 'workflow' as const, source_label: `Follow-up agent: ${agent.name}`,
            note: `Phone: ${clientPhone}. Task: ${agent.task}.\n\nSuggested script:\n${callTaskPrompt}`.slice(0, 4000),
            quote_id: quote.id, qn: quote.qn_number, created_by: agent.email || null,
          };
          // the quote's owner if they are a member; otherwise leave it for whoever picks it up
          await createTask(tenantId, { ...callTask, assigned_to: quote.created_by_email || null })
            .catch(() => createTask(tenantId, { ...callTask, assigned_to: null }));
          await supabase.from('quotations').update({ follow_up_status: 'Call Task Created', last_contact_date: new Date().toISOString() }).eq('id', quote.id);
          await supabase.from('status_logs').insert([{ quotation_id: quote.id, old_status: quote.status, new_status: quote.status, comments: `Follow-up agent [${agent.name}] asked for a call; it is in Permissions for a person.` }]);
          
          processedCount++;

        } else {
          // Email Mode
          const systemPrompt = `You are an automated agent acting on behalf of a company.
          ${promptContext}
          RULES:
          - Write a highly personalized, professional email to the client to achieve your Task.
          - Follow the core instructions and tone strictly.
          - Output ONLY the email body. Do not include subject lines or conversational filler.`;

          const { aiChatCompat } = await import('@/lib/ai/client');
          const aiData: any = await aiChatCompat({ model: AI_MODEL, max_tokens: 1500, messages: [{ role: "system", content: systemPrompt }] }).catch((e) => { console.error('agent-coordinator AI:', e.message); return null; });
          if (aiData) {
            
            // Log AI usage
            if (aiData.usage) {
              const { logAiUsage } = await import('@/utils/usageLogger');
              await logAiUsage(tenantId, null, 'agent-coordinator', aiData.usage);
            }
            
            const emailBody = aiData.choices[0].message.content.trim();

            const mailOptions = {
              from: fromString, 
              to: clientEmail,
              subject: `Regarding Quote ${quote.qn_number}`,
              text: emailBody,
              log: { tenantId: tenantId, sentBy: null, source: 'agent' as const, quoteId: quote.id, qn: quote.qn_number, aiDrafted: true },
            };

            const sentData = await sendEmail(mailOptions);
            
            // Log Email Usage
            const { logEmailSent } = await import('@/utils/usageLogger');
            await logEmailSent(tenantId, clientEmail, mailOptions.subject);
            
            const now = new Date().toISOString();
            // read again: the quote may have been edited while the email was written and sent
            const { data: latest } = await supabase.from('quotations').select('custom_metadata').eq('id', quote.id).single();
            let meta: any = latest ? latest.custom_metadata : quote.custom_metadata;
            if (typeof meta === 'string') { try { meta = JSON.parse(meta); } catch(e) { meta = {}; } }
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

            await supabase.from('quotations').update({ follow_up_status: 'Email Dispatched', last_contact_date: now, custom_metadata: meta }).eq('id', quote.id);
            await supabase.from('status_logs').insert([{ quotation_id: quote.id, old_status: quote.status, new_status: quote.status, comments: `Autonomous Agent [${agent.name}] dispatched EMAIL based on Importance Level ${agent.importance}.` }]);
            
            processedCount++;
          }
        }
      } catch (err: any) {
        console.error(`Error processing task for quote ${quote.qn_number}:`, err);
      }
    }

    return NextResponse.json({ success: true, message: `Coordinator successfully executed ${processedCount} agent tasks.` });

  } catch (error: any) {
    console.error('Coordinator Trigger Error:', error);
    return NextResponse.json({ success: false, error: error.message }, { status: 500 });
  }
}
