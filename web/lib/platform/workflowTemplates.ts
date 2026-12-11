/**
 * Ready-made automations for a quote desk, and the plain-English sentence for any workflow.
 * Pure data and string helpers: safe to import from the browser (AutomationsView) and the server.
 */
import type { StatMetric, ActionType, Condition, ConditionOp, Trigger, TriggerType, WorkflowAction, WorkflowData } from './types';

/* ------------------------------------------------------------------ vocabulary */

/** What can start an automation, in classes. quoteBound: the run is about one quote. */
export const TRIGGER_GROUPS = ['Quote', 'Email', 'Date & time', 'API', 'Stats', 'Team', 'Manual'] as const;
export const TRIGGER_OPTIONS: Array<{ type: TriggerType; label: string; quoteBound: boolean; group: (typeof TRIGGER_GROUPS)[number] }> = [
  { type: 'quote.created', label: 'A quote is created', quoteBound: true, group: 'Quote' },
  { type: 'quote.status_changed', label: 'A quote changes stage', quoteBound: true, group: 'Quote' },
  { type: 'quote.quiet', label: 'A quote goes quiet (checked daily)', quoteBound: true, group: 'Quote' },
  { type: 'quote.due', label: "A quote's follow-up date arrives (checked daily)", quoteBound: true, group: 'Quote' },
  { type: 'log.added', label: 'A log entry is added', quoteBound: true, group: 'Quote' },
  { type: 'comment.added', label: 'A team note is added', quoteBound: true, group: 'Quote' },
  { type: 'email.received', label: 'A client email arrives', quoteBound: false, group: 'Email' },
  { type: 'schedule.daily', label: 'Every day, at a time', quoteBound: false, group: 'Date & time' },
  { type: 'schedule.weekly', label: 'Every week, on a day and time', quoteBound: false, group: 'Date & time' },
  { type: 'schedule.monthly', label: 'Every month, on a date and time', quoteBound: false, group: 'Date & time' },
  { type: 'schedule.hourly', label: 'Every few hours', quoteBound: false, group: 'Date & time' },
  { type: 'schedule.once', label: 'Once, on a date and time', quoteBound: false, group: 'Date & time' },
  { type: 'api.received', label: 'An order or enquiry arrives through the Inbound API', quoteBound: true, group: 'API' },
  { type: 'webhook.in', label: 'Another system calls this automation', quoteBound: false, group: 'API' },
  { type: 'stats.threshold', label: 'A number crosses a line (checked daily)', quoteBound: false, group: 'Stats' },
  { type: 'task.completed', label: 'A to-do or approval is done', quoteBound: false, group: 'Team' },
  { type: 'manual', label: 'Only when run by hand', quoteBound: true, group: 'Manual' },
];

export const STAT_METRICS: Array<{ key: StatMetric; label: string; money?: boolean }> = [
  { key: 'pipeline', label: 'Open pipeline value (₹)', money: true },
  { key: 'open_quotes', label: 'Open quotes' },
  { key: 'quiet_quotes', label: 'Quotes quiet for 5+ days' },
  { key: 'created_week', label: 'Quotes created in the last 7 days' },
  { key: 'won_month', label: 'Quotes won this month' },
  { key: 'won_value_month', label: 'Value won this month (₹)', money: true },
  { key: 'unread_emails', label: 'Unread client emails' },
  { key: 'new_leads', label: 'New leads not yet handled' },
];
export const WEEKDAYS = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'];

/** What an automation can do, in classes. */
export const ACTION_GROUPS = ['Quote', 'Email', 'Team', 'AI', 'API', 'Stats'] as const;
export const ACTION_OPTIONS: Array<{ type: ActionType; label: string; needsQuote: boolean; clientFacing?: boolean; approvable?: boolean; group: (typeof ACTION_GROUPS)[number] }> = [
  { type: 'change_status', label: 'Move the quote to a stage', needsQuote: true, approvable: true, group: 'Quote' },
  { type: 'add_log_entry', label: 'Add a log entry', needsQuote: true, approvable: true, group: 'Quote' },
  { type: 'set_tag', label: 'Set the colour tag', needsQuote: true, group: 'Quote' },
  { type: 'assign', label: 'Hand the quote to someone', needsQuote: true, group: 'Quote' },
  { type: 'add_note', label: 'Add a team note to the quote', needsQuote: true, group: 'Quote' },
  { type: 'send_email', label: 'Send an email', needsQuote: false, clientFacing: true, group: 'Email' },
  { type: 'send_quote_link', label: 'Email the client a link to the quote', needsQuote: true, clientFacing: true, group: 'Email' },
  { type: 'create_task', label: 'Create a task', needsQuote: false, group: 'Team' },
  { type: 'notify', label: 'Notify people in the app', needsQuote: false, group: 'Team' },
  { type: 'ai_follow_up', label: 'AI writes a follow-up to the client', needsQuote: true, clientFacing: true, group: 'AI' },
  { type: 'ai_reply', label: 'AI replies to the email, using company data', needsQuote: false, clientFacing: true, group: 'AI' },
  { type: 'ai_summary', label: 'AI summarises it for the team', needsQuote: false, group: 'AI' },
  { type: 'ai_tag', label: 'AI picks the colour tag by your rule', needsQuote: true, group: 'AI' },
  { type: 'ai_check', label: 'AI checks something; stop here if not', needsQuote: false, group: 'AI' },
  { type: 'ai_task', label: 'AI does it: any instruction, in your words', needsQuote: false, approvable: true, group: 'AI' },
  { type: 'webhook', label: 'Call your webhook (Plugins)', needsQuote: false, group: 'API' },
  { type: 'slack', label: 'Post to Slack', needsQuote: false, group: 'API' },
  { type: 'http_request', label: 'Call a web address (any https API)', needsQuote: false, group: 'API' },
  { type: 'stats_report', label: 'Send the numbers (pipeline, wins, quiet quotes)', needsQuote: false, group: 'Stats' },
];

export const CLIENT_FACING: ReadonlySet<ActionType> = new Set(['send_email', 'ai_follow_up', 'send_quote_link', 'ai_reply']);
export const APPROVABLE: ReadonlySet<ActionType> = new Set(['change_status', 'add_log_entry', 'send_email', 'ai_follow_up', 'send_quote_link', 'ai_reply', 'ai_task']);

/** Times of day are India time, "HH:MM". */
export const DEFAULT_TIME = '09:00';
export function timeLabel(hhmm?: string | null) {
  const m = String(hhmm || DEFAULT_TIME).match(/^(\d{1,2}):(\d{2})$/);
  if (!m) return '9:00 am';
  const h = Number(m[1]), min = m[2];
  return `${h % 12 || 12}:${min} ${h < 12 ? 'am' : 'pm'}`;
}
export function dateTimeLabel(at?: string | null) {
  const m = String(at || '').match(/^(\d{4})-(\d{2})-(\d{2})T(\d{2}:\d{2})/);
  if (!m) return 'a date and time';
  const month = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'][Number(m[2]) - 1];
  return `${Number(m[3])} ${month} ${m[1]} at ${timeLabel(m[4])}`;
}

/**
 * What conditions can test, in classes. `source` says which list the value comes from in the
 * builder (a dropdown); `type` picks the input and the comparisons that make sense.
 */
export type FieldDef = { key: string; label: string; type: 'text' | 'number' | 'date' | 'select'; group: string; source?: 'stages' | 'members' | 'tags' | 'sources' | 'products' | 'clients' | 'weekdays' };
export const BASE_FIELDS: FieldDef[] = [
  { key: 'status', label: 'Stage', type: 'select', group: 'Quote', source: 'stages' },
  { key: 'amount', label: 'Amount (₹)', type: 'number', group: 'Quote' },
  { key: 'client', label: 'Client', type: 'text', group: 'Quote', source: 'clients' },
  { key: 'created_by', label: 'Owner', type: 'select', group: 'Quote', source: 'members' },
  { key: 'qn', label: 'Quote number', type: 'text', group: 'Quote' },
  { key: 'tag', label: 'Colour tag', type: 'select', group: 'Quote', source: 'tags' },
  { key: 'source', label: 'Came from', type: 'select', group: 'Quote', source: 'sources' },
  { key: 'reference', label: 'Reference (e.g. website order no.)', type: 'text', group: 'Quote' },
  { key: 'product', label: 'Has the product', type: 'text', group: 'Quote', source: 'products' },
  { key: 'items', label: 'Number of line items', type: 'number', group: 'Quote' },
  { key: 'quote_date', label: 'Quote date', type: 'date', group: 'Quote' },
  { key: 'follow_up_date', label: 'Follow-up date', type: 'date', group: 'Quote' },
  { key: 'days_quiet', label: 'Days quiet', type: 'number', group: 'Quote' },
  { key: 'email_from', label: 'Email is from', type: 'text', group: 'Email' },
  { key: 'email_subject', label: 'Email subject', type: 'text', group: 'Email' },
  { key: 'email_body', label: 'Email text', type: 'text', group: 'Email' },
  { key: 'weekday', label: 'Today is', type: 'select', group: 'Date & time', source: 'weekdays' },
  { key: 'month_day', label: 'Day of the month', type: 'number', group: 'Date & time' },
];
/** Condition fields that do not need a quote (an email or a schedule can be tested on its own). */
export const QUOTE_FREE_FIELDS = new Set(['email_from', 'email_subject', 'email_body', 'weekday', 'month_day']);

export const OP_OPTIONS: Array<{ op: ConditionOp; label: string; needsValue: boolean; numeric?: boolean }> = [
  { op: 'eq', label: 'is', needsValue: true },
  { op: 'neq', label: 'is not', needsValue: true },
  { op: 'gt', label: 'is over', needsValue: true, numeric: true },
  { op: 'gte', label: 'is at least', needsValue: true, numeric: true },
  { op: 'lt', label: 'is under', needsValue: true, numeric: true },
  { op: 'lte', label: 'is at most', needsValue: true, numeric: true },
  { op: 'contains', label: 'contains', needsValue: true },
  { op: 'not_contains', label: "doesn't contain", needsValue: true },
  { op: 'in', label: 'is one of', needsValue: true },
  { op: 'empty', label: 'is empty', needsValue: false },
  { op: 'not_empty', label: 'is filled in', needsValue: false },
];

export const PLACEHOLDERS = ['{{client}}', '{{contact}}', '{{qn}}', '{{amount}}', '{{status}}', '{{days_quiet}}', '{{owner}}', '{{from}}', '{{subject}}', '{{open_quotes}}', '{{quiet_quotes}}', '{{pipeline}}'];

export const inr = (n: any) => {
  const v = Number(String(n ?? '').replace(/[^0-9.-]/g, ''));
  return Number.isFinite(v) ? `₹${Math.round(v).toLocaleString('en-IN')}` : String(n ?? '');
};

/* ------------------------------------------------------------------ the sentence */

const who = (to: string) => {
  const t = String(to || '').trim();
  if (!t || t === 'unassigned') return '';
  if (t === 'owner') return 'the quote owner';
  if (t === 'creator') return 'whoever made this';
  if (t === 'managers') return 'the managers';
  if (t === 'client') return 'the client';
  return t;
};

export function describeTrigger(t: Trigger): string {
  switch (t?.type) {
    case 'quote.created': return 'When a quote is created';
    case 'quote.status_changed':
      return `When a quote moves${t.from ? ` out of ${t.from}` : ''}${t.to ? ` to ${t.to}` : ' to any stage'}`;
    case 'quote.quiet': return `When a quote goes quiet for ${t.days || 5} day${(t.days || 5) === 1 ? '' : 's'} (checked daily at ${timeLabel(t.time)})`;
    case 'quote.due': return `When a quote's follow-up date arrives (checked daily at ${timeLabel(t.time)})`;
    case 'log.added': return `When an entry is added to ${t.module || 'any log'}`;
    case 'email.received': return 'When a client email arrives';
    case 'comment.added': return 'When a team note is added';
    case 'schedule.daily': return `Every day at ${timeLabel(t.time)}`;
    case 'schedule.weekly': return `Every ${WEEKDAYS[t.weekday ?? 1]} at ${timeLabel(t.time)}`;
    case 'schedule.monthly': return `On day ${t.day || 1} of every month at ${timeLabel(t.time)}`;
    case 'schedule.hourly': return (t.hours || 1) === 1 ? 'Every hour' : `Every ${t.hours} hours`;
    case 'schedule.once': return `Once, on ${dateTimeLabel(t.at)}`;
    case 'task.completed': return 'When a to-do or approval is done';
    case 'api.received': return 'When an order or enquiry arrives through the Inbound API';
    case 'webhook.in': return 'When another system calls this automation';
    case 'stats.threshold': {
      const m = STAT_METRICS.find((x) => x.key === t.metric);
      const sign = ({ gt: 'goes over', gte: 'reaches', lt: 'drops below', lte: 'is at most' } as any)[t.op || 'gt'];
      return `When ${m ? m.label.replace(/ \(₹\)$/, '').toLowerCase() : 'a number'} ${sign} ${m?.money ? inr(t.value || 0) : t.value ?? 0} (checked daily at ${timeLabel(t.time)})`;
    }
    case 'manual': return 'When run by hand';
    default: return 'When something happens';
  }
}

export function describeCondition(c: Condition, fieldLabel?: (key: string) => string): string {
  const base = BASE_FIELDS.find((f) => f.key === c.field);
  const label = base ? base.label.replace(' (₹)', '').replace(' (email)', '').toLowerCase()
    : (fieldLabel?.(c.field) || String(c.field || '').split('.').pop()?.replace(/_/g, ' ') || 'a field');
  const op = OP_OPTIONS.find((o) => o.op === c.op);
  if (!op) return label;
  if (!op.needsValue) return `${label} ${op.label}`;
  const value = c.field === 'amount' ? inr(c.value) : Array.isArray(c.value) ? c.value.join(', ') : String(c.value ?? '');
  return `${label} ${op.label} ${value}`;
}

export function describeAction(a: WorkflowAction): string {
  const p = a.params || {};
  let s: string;
  switch (a.type) {
    case 'change_status': s = `move it to ${p.status || '…'}`; break;
    case 'add_log_entry': s = `log it in ${p.module || '…'}`; break;
    case 'create_task': s = p.done ? `note${p.title ? ` "${p.title}"` : ' it'} in Done` : `create a task${p.title ? ` "${p.title}"` : ''}${who(p.assign_to) ? ` for ${who(p.assign_to)}` : ''}`; break;
    case 'notify': s = `notify ${who(p.to) || 'the managers'}`; break;
    case 'send_email': s = `draft an email to ${who(p.to) || 'the client'}`; break;
    case 'ai_follow_up': s = 'draft an AI follow-up to the client'; break;
    case 'assign': s = `hand it to ${p.to || '…'}`; break;
    case 'add_note': s = 'add a team note'; break;
    case 'set_tag': s = `tag it ${p.color || '…'}`; break;
    case 'send_quote_link': s = 'email the client a link to the quote'; break;
    case 'http_request': s = `call ${p.url ? String(p.url).replace(/^https?:\/\//, '').split('/')[0] : 'a web address'}`; break;
    case 'ai_reply': s = `have the AI reply${p.datasheet ? ` using "${p.datasheet}"` : ''}`; break;
    case 'ai_summary': s = 'have the AI summarise it for the team'; break;
    case 'ai_tag': s = 'have the AI pick the colour tag'; break;
    case 'ai_check': s = `go on only if the AI finds ${p.question ? `"${String(p.question).slice(0, 80)}"` : '…'}`; break;
    case 'ai_task': s = `have the AI ${p.instructions ? `"${String(p.instructions).slice(0, 100)}"` : 'do it'}`; break;
    case 'stats_report': s = `send the numbers to ${p.to === 'slack' ? 'Slack' : who(p.to) || 'the managers'}`; break;
    case 'slack': s = 'post to Slack'; break;
    case 'webhook': s = 'call your webhook'; break;
    default: s = String(a.type);
  }
  return a.approval ? `${s} (needs OK)` : s;
}

export function describeWorkflow(w: Pick<WorkflowData, 'trigger' | 'conditions' | 'actions'>, fieldLabel?: (key: string) => string): string {
  const conds = (w.conditions || []).map((c) => describeCondition(c, fieldLabel));
  const acts = (w.actions || []).map(describeAction);
  return `${describeTrigger(w.trigger)}${conds.length ? `, if ${conds.join(' and ')}` : ''} → ${acts.length ? acts.join(', then ') : 'nothing yet'}.`;
}

/* ------------------------------------------------------------------ templates */

export type WorkflowTemplate = { id: string; name: string; blurb: string; workflow: Omit<WorkflowData, 'enabled'> };

export const WORKFLOW_TEMPLATES: WorkflowTemplate[] = [
  {
    id: 'website-order',
    name: 'Website orders: tag and confirm',
    blurb: 'When an order arrives from your website (the Inbound API), tag it blue, email the customer a link to their quote, and tell its owner.',
    workflow: {
      trigger: { type: 'quote.created' }, conditions: [{ field: 'source', op: 'eq', value: 'website' }],
      actions: [
        { type: 'set_tag', params: { color: 'blue' } },
        { type: 'send_quote_link', params: { subject: 'Your order {{reference}}: quotation {{qn}}' }, approval: false },
        { type: 'notify', params: { to: 'owner', title: 'Website order {{qn}} from {{client}}', body: '{{amount}}' } },
      ],
      source: 'template',
    },
  },
  {
    id: 'chase-quiet',
    name: 'Chase quiet quotes',
    blurb: 'After 5 days with no contact, the AI writes a follow-up from the quote itself and sends it. Turn on “wait for an OK” to check each one first.',
    workflow: { trigger: { type: 'quote.quiet', days: 5 }, conditions: [], actions: [{ type: 'ai_follow_up', params: { to: 'client', instructions: '' }, approval: false }], source: 'template' },
  },
  {
    id: 'approved-po',
    name: 'Approved: raise the PO',
    blurb: 'When a quote is approved, the owner gets a task to raise the PO or invoice, and the managers hear about it.',
    workflow: {
      trigger: { type: 'quote.status_changed', to: 'Approved' }, conditions: [],
      actions: [
        { type: 'create_task', params: { title: 'Raise PO / invoice for {{qn}} ({{client}})', assign_to: 'owner', due_in_days: 2 } },
        { type: 'notify', params: { to: 'managers', title: '{{qn}} approved: {{client}}, {{amount}}' } },
      ],
      source: 'template',
    },
  },
  {
    id: 'big-quote',
    name: 'Big quotes get a second look',
    blurb: 'A new quote over ₹5,00,000 puts a pricing check in Permissions for the managers before it goes out.',
    workflow: {
      trigger: { type: 'quote.created' }, conditions: [{ field: 'amount', op: 'gt', value: 500000 }],
      actions: [
        { type: 'create_task', params: { title: 'Check pricing on {{qn}} ({{amount}}) before it goes out', assign_to: 'unassigned', note: '{{client}} — created by {{owner}}.', due_in_days: 1 } },
        { type: 'notify', params: { to: 'managers', title: 'Big quote: {{qn}} for {{client}}, {{amount}}' } },
      ],
      source: 'template',
    },
  },
  {
    id: 'new-enquiry',
    name: 'Every enquiry gets an owner',
    blurb: 'When a client email arrives, a task to reply goes to the quote owner, or to the team when no quote matches.',
    workflow: { trigger: { type: 'email.received' }, conditions: [], actions: [{ type: 'create_task', params: { title: 'Reply to {{from}}: {{subject}}', assign_to: 'owner', due_in_days: 1 } }], source: 'template' },
  },
  {
    id: 'lost-reason',
    name: 'Learn from lost quotes',
    blurb: 'When a quote is marked Lost, the owner is asked to note the reason so the team can see patterns.',
    workflow: {
      trigger: { type: 'quote.status_changed', to: 'Lost' }, conditions: [],
      actions: [
        { type: 'add_note', params: { body: 'Marked Lost. Add the reason here (price, delivery, competitor, no reply) so the team can learn from it.' } },
        { type: 'create_task', params: { title: 'Note why {{qn}} ({{client}}) was lost', assign_to: 'owner', due_in_days: 1 } },
      ],
      source: 'template',
    },
  },
  {
    id: 'due-reached',
    name: 'Follow-up date reminders',
    blurb: "On a quote's follow-up date, its owner gets a reminder in the app.",
    workflow: { trigger: { type: 'quote.due' }, conditions: [], actions: [{ type: 'notify', params: { to: 'owner', title: 'Follow up today: {{qn}} ({{client}}, {{amount}})', body: 'Quiet for {{days_quiet}} days.' } }], source: 'template' },
  },
  {
    id: 'daily-digest',
    name: 'Morning pipeline digest',
    blurb: 'Every morning the managers get one line: how many quotes are open, how many have gone quiet, and the pipeline value.',
    workflow: { trigger: { type: 'schedule.daily' }, conditions: [], actions: [{ type: 'notify', params: { to: 'managers', title: 'Today: {{open_quotes}} open quotes, {{quiet_quotes}} quiet', body: '{{pipeline}} in the pipeline.' } }], source: 'template' },
  },
];
