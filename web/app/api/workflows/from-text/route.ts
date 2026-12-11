import { withCtx } from '@/lib/platform/route';
import { metaPlan } from '@/lib/agent/core';
import { teamMembers } from '@/lib/platform/store';
import { validateWorkflow, validationEnv } from '@/lib/platform/workflows';
import { ACTION_OPTIONS, BASE_FIELDS, STAT_METRICS, TRIGGER_OPTIONS, WEEKDAYS, describeWorkflow } from '@/lib/platform/workflowTemplates';
import { TAGS } from '@/lib/tags';
import { SMART_MODEL, parseModelJson } from '@/lib/ai/models';
import { aiComplete, aiConfigured } from '@/lib/ai/client';

export const maxDuration = 60;

/**
 * POST { text } — "when a website order over 1 lakh comes in, tag it red and tell Priya" → a draft
 * automation for the builder. Nothing is saved: the person reviews it in the form and saves it.
 */
export const POST = withCtx(async (ctx, _req, body) => {
  const text = String(body.text || '').trim().slice(0, 1500);
  if (text.length < 8) throw new Error('Describe what should happen, and when.');
  if (!aiConfigured(SMART_MODEL)) throw new Error('AI is not configured.');
  const [plan, members, env] = await Promise.all([metaPlan(ctx.tenantId), teamMembers(ctx.tenantId), validationEnv(ctx.tenantId)]);
  const { listSheets } = await import('@/lib/datasheets');
  const sheets = (await listSheets(ctx.tenantId).catch(() => [])).filter((s) => s.tab_type !== 'auto').map((s) => s.name);

  const nowIst = new Date(Date.now() + 5.5 * 3600e3).toISOString().slice(0, 16).replace('T', ' ');
  const prompt = `Turn the request into ONE automation for a quotation app, as JSON only:
{"name": "short name", "workflow": {"trigger": {...}, "conditions": [{"field","op","value"}], "actions": [{"type","params":{...},"approval":false}]}, "notes": "one sentence on anything you assumed"}

TRIGGERS (trigger.type, with its own keys):
${TRIGGER_OPTIONS.map((t) => `- ${t.type}: ${t.label}`).join('\n')}
  quote.status_changed {from?, to?: stage} · quote.quiet {days, time?} · quote.due {time?} · log.added {module?} · schedule.daily {time} · schedule.weekly {weekday: 0 Sunday … 6 Saturday, time} · schedule.monthly {day: 1-28, time} · schedule.hourly {hours: 1-12} · schedule.once {at: "YYYY-MM-DDTHH:MM"} · stats.threshold {metric: ${STAT_METRICS.map((m) => m.key).join('|')}, op: gt|gte|lt|lte, value: number, time?}
  time is "HH:MM", 24-hour, India time (default "09:00"): "6:30 in the evening" is "18:30". Now it is ${nowIst} in India.

CONDITIONS: field is one of ${BASE_FIELDS.map((f) => `${f.key} (${f.label})`).join(', ')}, or "Section.field" for a form field; op is eq|neq|gt|gte|lt|lte|contains|not_contains|empty|not_empty|in. Dates as YYYY-MM-DD with gt (after) / lt (before). source is website|email|manual|lead. weekday values: ${WEEKDAYS.join(', ')}.

ACTIONS (type: params):
${ACTION_OPTIONS.map((a) => `- ${a.type}: ${a.label}`).join('\n')}
  change_status {status} · add_log_entry {module, values:{field: value}} · set_tag {color} · assign {to: email} · add_note {body} · send_email {to: "client"|email, subject, body} · send_quote_link {subject?, message?} · create_task {title, assign_to?: email|"owner", due_in_days?, note?, done?: true (a record in Done, not a to-do)} · notify {to: "managers"|"owner"|email, title, body?} · ai_follow_up {instructions?} · ai_reply {datasheet?: name, instructions?} · ai_summary {to: "note"|"notify", instructions?} · ai_tag {rules} · ai_check {question} · ai_task {instructions} · webhook {text} · slack {text} · http_request {url: https, method: POST|GET|PUT|PATCH, body?} · stats_report {to: "managers"|"slack"|email, title?}
  Text can use {{client}} {{contact}} {{qn}} {{amount}} {{status}} {{days_quiet}} {{owner}} {{tag}} {{reference}} {{from}} {{subject}}.
  approval:true makes a step wait in Permissions for a person; leave it false unless the request asks for a check.

WHEN NOTHING READY-MADE FITS
  Never drop part of the request. For anything the steps above cannot do as asked (several quotes at once, reading data and deciding, writing something custom, a mix of steps), use ai_task with the instructions in plain words: Bloomgard AI carries them out with the same tools as the chat (quotes, emails, company data, tasks, notes, tags, leads, sending email). It cannot change users, settings, the form or the catalogue.
  For an "only if" that the condition fields cannot test (what an email is about, the client's mood, anything that needs judgement), put an ai_check {question} step first: on a no, the later steps are skipped.
  Prefer ready-made steps where they fit exactly; use ai_task for the rest.

THIS WORKSPACE
Stages: ${plan.statuses.join(', ')}
Log modules: ${plan.logs.map((l) => `${l.title} (${l.fields.map((f) => f.name).join(', ')})`).join('; ') || 'none'}
People: ${members.map((m) => `${m.full_name || ''} <${m.email}> ${m.role}`).join('; ')}
Colour tags: ${TAGS.join(', ')}
Datasheets: ${sheets.join(', ') || 'none'}

Use only stages, people, modules and datasheets that exist above. If the request is impossible with these pieces, still return the closest automation and say what is missing in notes.

REQUEST: ${text}`;

  const { text: answer } = await aiComplete({ model: SMART_MODEL, prompt, maxTokens: 2500, signal: AbortSignal.timeout(55_000) });
  const out = parseModelJson(answer);
  const workflow = validateWorkflow({ enabled: true, source: 'ai', ...(out.workflow || {}) }, env);
  return { name: String(out.name || 'New automation').slice(0, 80), workflow, notes: String(out.notes || '').slice(0, 400), sentence: describeWorkflow(workflow) };
});
