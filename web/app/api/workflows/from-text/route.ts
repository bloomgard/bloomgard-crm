import { withCtx } from '@/lib/platform/route';
import { metaPlan } from '@/lib/agent/core';
import { teamMembers } from '@/lib/platform/store';
import { validateWorkflow, validationEnv } from '@/lib/platform/workflows';
import { ACTION_OPTIONS, BASE_FIELDS, STAT_METRICS, TRIGGER_OPTIONS, WEEKDAYS, describeWorkflow } from '@/lib/platform/workflowTemplates';
import { TAGS } from '@/lib/tags';
import { SMART_MODEL, parseModelJson } from '@/lib/ai/models';

export const maxDuration = 60;

/**
 * POST { text } — "when a website order over 1 lakh comes in, tag it red and tell Priya" → a draft
 * automation for the builder. Nothing is saved: the person reviews it in the form and saves it.
 */
export const POST = withCtx(async (ctx, _req, body) => {
  const text = String(body.text || '').trim().slice(0, 1500);
  if (text.length < 8) throw new Error('Describe what should happen, and when.');
  if (!process.env.OPENROUTER_API_KEY) throw new Error('AI is not configured.');
  const [plan, members, env] = await Promise.all([metaPlan(ctx.tenantId), teamMembers(ctx.tenantId), validationEnv(ctx.tenantId)]);
  const { listSheets } = await import('@/lib/datasheets');
  const sheets = (await listSheets(ctx.tenantId).catch(() => [])).filter((s) => s.tab_type !== 'auto').map((s) => s.name);

  const prompt = `Turn the request into ONE automation for a quotation app, as JSON only:
{"name": "short name", "workflow": {"trigger": {...}, "conditions": [{"field","op","value"}], "actions": [{"type","params":{...},"approval":false}]}, "notes": "one sentence on anything you assumed"}

TRIGGERS (trigger.type, with its own keys):
${TRIGGER_OPTIONS.map((t) => `- ${t.type}: ${t.label}`).join('\n')}
  quote.status_changed {from?, to?: stage} · quote.quiet {days} · log.added {module?} · schedule.weekly {weekday: 0 Sunday … 6 Saturday} · schedule.monthly {day: 1-28} · stats.threshold {metric: ${STAT_METRICS.map((m) => m.key).join('|')}, op: gt|gte|lt|lte, value: number}

CONDITIONS: field is one of ${BASE_FIELDS.map((f) => `${f.key} (${f.label})`).join(', ')}, or "Section.field" for a form field; op is eq|neq|gt|gte|lt|lte|contains|not_contains|empty|not_empty|in. Dates as YYYY-MM-DD with gt (after) / lt (before). source is website|email|manual|lead. weekday values: ${WEEKDAYS.join(', ')}.

ACTIONS (type: params):
${ACTION_OPTIONS.map((a) => `- ${a.type}: ${a.label}`).join('\n')}
  change_status {status} · add_log_entry {module, values:{field: value}} · set_tag {color} · assign {to: email} · add_note {body} · send_email {to: "client"|email, subject, body} · send_quote_link {subject?, message?} · create_task {title, assign_to?: email|"owner", due_in_days?, note?} · notify {to: "managers"|"owner"|email, title, body?} · ai_follow_up {instructions?} · ai_reply {datasheet?: name, instructions?} · ai_summary {to: "note"|"notify", instructions?} · ai_tag {rules} · webhook {text} · slack {text} · http_request {url: https, method: POST|GET|PUT|PATCH, body?} · stats_report {to: "managers"|"slack"|email, title?}
  Text can use {{client}} {{contact}} {{qn}} {{amount}} {{status}} {{days_quiet}} {{owner}} {{tag}} {{reference}} {{from}} {{subject}}.
  approval:true makes a step wait on the OK list for a person; leave it false unless the request asks for a check.

THIS WORKSPACE
Stages: ${plan.statuses.join(', ')}
Log modules: ${plan.logs.map((l) => `${l.title} (${l.fields.map((f) => f.name).join(', ')})`).join('; ') || 'none'}
People: ${members.map((m) => `${m.full_name || ''} <${m.email}> ${m.role}`).join('; ')}
Colour tags: ${TAGS.join(', ')}
Datasheets: ${sheets.join(', ') || 'none'}

Use only stages, people, modules and datasheets that exist above. If the request is impossible with these pieces, still return the closest automation and say what is missing in notes.

REQUEST: ${text}`;

  const res = await fetch('https://openrouter.ai/api/v1/chat/completions', {
    method: 'POST',
    headers: { Authorization: `Bearer ${process.env.OPENROUTER_API_KEY}`, 'Content-Type': 'application/json' },
    body: JSON.stringify({ model: SMART_MODEL, max_tokens: 1500, temperature: 0.1, messages: [{ role: 'user', content: prompt }] }),
    signal: AbortSignal.timeout(45_000),
  });
  if (res.status === 402) throw new Error('The AI account is out of credit. An admin needs to top up the OpenRouter balance.');
  if (!res.ok) throw new Error(`The AI service returned ${res.status}.`);
  const out = parseModelJson((await res.json())?.choices?.[0]?.message?.content);
  const workflow = validateWorkflow({ enabled: true, source: 'ai', ...(out.workflow || {}) }, env);
  return { name: String(out.name || 'New automation').slice(0, 80), workflow, notes: String(out.notes || '').slice(0, 400), sentence: describeWorkflow(workflow) };
});
