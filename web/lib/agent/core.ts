import { createClient } from '@supabase/supabase-js';
import { domainSummary, refreshDomain, adoptExistingDomain } from '../emailDomain';

/** Service-role client. Every query made through it MUST be scoped to ctx.tenantId. */
export const db = createClient(
  process.env.NEXT_PUBLIC_SUPABASE_URL || '',
  process.env.SUPABASE_SERVICE_ROLE_KEY || ''
);

export type AgentCtx = {
  userId: string;
  email: string;
  tenantId: string;
  role: string;
  isManager: boolean;
  /** what this person may see: managers and admins everything; an agent what an admin allowed */
  access: Access;
  profile: any;
  tenant: any;
  /** two-step sign-in: the session's level, whether this person has a verified factor, and whether they must use one */
  mfa?: { aal: string; enrolled: boolean; required: boolean };
};

/*
 * What an agent may see and change, set per agent by an admin (Settings → User Access, stored in
 * profiles.access). Quotes: their own, all to read, or all to change; the database enforces the same
 * rule (security/agent-access.sql). Company data: none (only what the quote form needs), read, or
 * change. Managers and admins always have everything.
 */
export type QuoteScope = 'own' | 'view_all' | 'edit_all';
export type CompanyScope = 'none' | 'read' | 'write';
export type Access = { quotes: QuoteScope; company: CompanyScope };
export const FULL_ACCESS: Access = { quotes: 'edit_all', company: 'write' };
export const DEFAULT_AGENT_ACCESS: Access = { quotes: 'own', company: 'read' };
export const STAFF_ROLES = ['agent', 'manager', 'admin', 'super_admin'];

export function accessOf(role: string, stored: any): Access {
  if (['manager', 'admin', 'super_admin'].includes(String(role).toLowerCase())) return FULL_ACCESS;
  const q = stored?.quotes, c = stored?.company;
  return {
    quotes: q === 'view_all' || q === 'edit_all' ? q : 'own',
    company: c === 'none' || c === 'write' ? c : 'read',
  };
}
/** Sees every quote in the workspace (else only their own). */
export const seesAllQuotes = (ctx: Pick<AgentCtx, 'isManager' | 'access'>) => ctx.isManager || ctx.access?.quotes !== 'own';
/** May change this quote: their own, or any when allowed. */
export const mayEditQuote = (ctx: Pick<AgentCtx, 'isManager' | 'access' | 'email'>, q: { created_by_email?: string | null } | null | undefined) =>
  !!q && (ctx.isManager || ctx.access?.quotes === 'edit_all' || String(q.created_by_email || '').toLowerCase() === String(ctx.email || '').toLowerCase());
export const mayReadCompany = (ctx: Pick<AgentCtx, 'isManager' | 'access'>) => ctx.isManager || ctx.access?.company !== 'none';
export const mayWriteCompany = (ctx: Pick<AgentCtx, 'isManager' | 'access'>) => ctx.isManager || ctx.access?.company === 'write';
export const NO_COMPANY_WRITE = 'You are not allowed to change company data. An admin can allow it in Settings → User Access.';
export const NO_COMPANY_READ = 'You are not allowed to open company data. An admin can allow it in Settings → User Access.';

/** Resolve the caller from their Supabase access token. Never trust ids sent in the body. */
export type AuthFailure = 'no_token' | 'bad_token' | 'no_workspace' | 'revoked' | 'mfa_required' | 'mfa_enrol_required';

/** The verified token's claims (getUser has already checked its signature, expiry and session). */
export function jwtClaims(token: string): Record<string, any> {
  try { return JSON.parse(Buffer.from(String(token).split('.')[1] || '', 'base64url').toString('utf8')) || {}; } catch { return {}; }
}

/** When this session was signed in: its first authentication method's time, which a refresh keeps. */
export function sessionStartedAt(claims: Record<string, any>): number {
  const amr = Array.isArray(claims.amr) ? claims.amr.map((a: any) => Number(a?.timestamp)).filter((n: number) => n > 0) : [];
  return (amr.length ? Math.min(...amr) : Number(claims.iat) || 0) * 1000;
}

/** Who must use two-step sign-in in this workspace (Settings → Security): nobody, managers and admins, or everyone. */
export function mfaRequiredFor(tenant: any, role: string): boolean {
  const policy = String(tenant?.features_jsonb?.security?.require_mfa || 'none');
  if (policy === 'everyone') return true;
  if (policy === 'managers') return ['manager', 'admin', 'super_admin'].includes(String(role).toLowerCase());
  return false;
}

/**
 * Who is calling, from their session. Refused: no or bad token (expired, tampered, signed out), no
 * seat in a workspace, a session started before an admin reset their password or they signed out
 * everywhere (app_metadata.bg_revoked_before), and a session that has not passed two-step sign-in
 * when this person has it set up or the workspace requires it. `allowAal1` lets the few routes that
 * help someone finish two-step sign-in through.
 */
export async function authenticateDetailed(request: Request, o: { allowAal1?: boolean } = {}): Promise<{ ctx: AgentCtx | null; reason?: AuthFailure }> {
  const token = (request.headers.get('authorization') || '').replace(/^Bearer\s+/i, '').trim();
  if (!token) return { ctx: null, reason: 'no_token' };
  const { data: auth, error } = await db.auth.getUser(token);
  if (error || !auth?.user) return { ctx: null, reason: 'bad_token' };
  const claims = jwtClaims(token);
  const revokedBefore = Date.parse(String((auth.user.app_metadata as any)?.bg_revoked_before || '')) || 0;
  if (revokedBefore && sessionStartedAt(claims) < revokedBefore) return { ctx: null, reason: 'revoked' };
  let { data: profile, error: joinErr } = await db.from('profiles').select('*, tenant:tenants(*)').eq('id', auth.user.id).maybeSingle();
  if (joinErr) ({ data: profile } = await db.from('profiles').select('*').eq('id', auth.user.id).maybeSingle());
  if (!profile?.tenant_id) return { ctx: null, reason: 'no_workspace' };
  let tenant: any = Array.isArray(profile.tenant) ? profile.tenant[0] : profile.tenant;
  if (!tenant) ({ data: tenant } = await db.from('tenants').select('*').eq('id', profile.tenant_id).maybeSingle());
  if (!tenant) return { ctx: null, reason: 'no_workspace' };
  delete profile.tenant;
  const role = String(profile.role || '').toLowerCase();
  if (!STAFF_ROLES.includes(role)) return { ctx: null, reason: 'no_workspace' };   // removed people and anyone else without a seat
  const enrolled = (auth.user.factors || []).some((f: any) => f?.status === 'verified');
  const required = enrolled || mfaRequiredFor(tenant, role);
  const aal = String(claims.aal || 'aal1');
  if (required && aal !== 'aal2' && !o.allowAal1) return { ctx: null, reason: enrolled ? 'mfa_required' : 'mfa_enrol_required' };
  return {
    ctx: {
      userId: auth.user.id,
      email: auth.user.email || profile.email || '',
      tenantId: profile.tenant_id,
      role,
      isManager: role === 'manager' || role === 'admin',
      access: accessOf(role, profile.access),
      profile,
      tenant,
      mfa: { aal, enrolled, required },
    },
  };
}

export const AUTH_MESSAGES: Record<AuthFailure, string> = {
  no_token: 'Not signed in',
  bad_token: 'Not signed in',
  no_workspace: 'Not signed in',
  revoked: 'This session was signed out. Sign in again.',
  mfa_required: 'Enter your two-step sign-in code to continue.',
  mfa_enrol_required: 'Your workspace requires two-step sign-in. Set it up to continue.',
};

export async function authenticate(request: Request, o: { allowAal1?: boolean } = {}): Promise<AgentCtx | null> {
  return (await authenticateDetailed(request, o)).ctx;
}

const MONEY_KEYS = ['subtotal', 'total', 'grandtotal', 'amount'];
const norm = (s: string) => String(s || '').toLowerCase().replace(/[^a-z0-9]/g, '');

import { quoteValue } from '@/lib/quoteValue';
export { quoteValue };

export const clientName = (q: any) =>
  q.clients?.company_name || q.custom_metadata?.['Client Information']?.client_name || '';

/*
 * A quote's form data (custom_metadata) can be huge: attachments are stored inline as base64, so one quote
 * can weigh megabytes. Never pull the whole column for lists. The tenant's form blueprint tells us which
 * sections exist and which field holds the amount; select just those parts as JSON paths.
 */
type LogDef = { title: string; fields: Array<{ name: string; label: string; type: string; options?: string }> };
type MetaPlan = { money: Array<[string, string]>; sections: string[]; logs: LogDef[]; statuses: string[] };
const planCache = new Map<string, { at: number; plan: MetaPlan }>();
const safeKey = (k: string) => String(k).replace(/["\\]/g, '');

export async function metaPlan(tenantId: string): Promise<MetaPlan> {
  const hit = planCache.get(tenantId);
  // short-lived: shared by the tool calls of one request, but configuration changes show up within seconds
  if (hit && Date.now() - hit.at < 5_000) return hit.plan;
  const { data } = await db.from('tenant_schemas').select('schema_config').eq('tenant_id', tenantId).maybeSingle();
  const sections = (Array.isArray(data?.schema_config) ? data!.schema_config : []).filter((x: any) => x?.title && Array.isArray(x.fields));
  const money: Array<[string, string]> = [];
  const keep: string[] = [];
  const logs: LogDef[] = sections.filter((x: any) => x.is_log).map((x: any) => ({ title: x.title, fields: x.fields || [] }));
  /*
   * The pipeline is the workspace's own, never a fixed list. It is the Master Status options plus every
   * stage actually sitting on a quote — workspaces that imported their history have stages nobody typed
   * into the form, and refusing to move a quote to one of its own stages would be nonsense.
   */
  const statuses: string[] = [];
  const add = (s: string) => { const v = String(s || '').trim(); if (v && !statuses.some((x) => x.toLowerCase() === v.toLowerCase())) statuses.push(v); };
  for (const sec of sections) {
    const fields = sec.fields || [];
    const heavy = /attach|file|document|image|logo/i.test(sec.title) || fields.some((f: any) => /attach|file|image/i.test(String(f.type || '')));
    if (!heavy) keep.push(sec.title);
    for (const f of fields) {
      if (MONEY_KEYS.includes(norm(f.name))) money.push([sec.title, f.name]);
      if (f.type === 'master_status') String(f.options || '').split(',').forEach(add);
    }
  }
  const { data: inUse } = await db.from('quotations').select('status').eq('tenant_id', tenantId);
  (inUse || []).forEach((q: any) => add(q.status));
  const plan: MetaPlan = {
    money: money.length ? money : [['Quote Details', 'subtotal']],
    sections: keep.length ? keep : ['Client Information', 'Quote Details', 'Products'],
    logs,
    statuses: statuses.length ? statuses : ['Lead', 'Inquiry', 'Draft', 'Pending', 'Approved', 'Rejected', 'Lost'],
  };
  planCache.set(tenantId, { at: Date.now(), plan });
  return plan;
}

/**
 * Quotes the caller may see: everything for managers/admins, their own otherwise.
 * lean: just enough for stats (amount, client name, item totals); otherwise the readable form sections
 * plus the conversation, but never attachments.
 */
export async function visibleQuotes(ctx: AgentCtx, limit = 1000, lean = false) {
  const plan = await metaPlan(ctx.tenantId);
  const moneySel = plan.money.map(([sec, f], i) => `m${i}:custom_metadata->"${safeKey(sec)}"->>"${safeKey(f)}"`);
  const select = lean
    ? ['id, qn_number, status, date, created_at, created_by_email, last_contact_date, custom_fields, clients(company_name), quotation_items(quantity, item_rate, item_br)',
       'cn:custom_metadata->"Client Information"->>client_name', ...moneySel,
       ...plan.logs.map((l, i) => `l${i}:custom_metadata->"${safeKey(l.title)}"`)].join(', ')
    : ['id, qn_number, status, date, created_at, created_by_email, last_contact_date, follow_up_due_date, client_id, custom_fields, clients(company_name, email_id, contact_person), quotation_items(item_code, item_name, quantity, uom, item_rate, item_br)',
       'ac:custom_metadata->agent_conversations', ...plan.sections.map((t, i) => `s${i}:custom_metadata->"${safeKey(t)}"`)].join(', ');
  let query = db.from('quotations').select(select).eq('tenant_id', ctx.tenantId).order('created_at', { ascending: false }).limit(limit);
  if (!seesAllQuotes(ctx)) query = query.eq('created_by_email', ctx.email);
  const { data, error } = await query;
  if (error) throw new Error(error.message);
  // rebuild a slim custom_metadata so quoteValue / clientName work the same on every shape
  return ((data || []) as any[]).map((q) => {
    const meta: any = {};
    if (lean) {
      plan.money.forEach(([sec, f], i) => { if (q[`m${i}`] != null) (meta[sec] ||= {})[f] = q[`m${i}`]; delete q[`m${i}`]; });
      if (q.cn) meta['Client Information'] = { client_name: q.cn };
      delete q.cn;
      q.__logs = {};
      plan.logs.forEach((l, i) => { q.__logs[l.title] = Array.isArray(q[`l${i}`]) ? q[`l${i}`] : []; delete q[`l${i}`]; });
    } else {
      plan.sections.forEach((t, i) => { if (q[`s${i}`] != null) meta[t] = q[`s${i}`]; delete q[`s${i}`]; });
      if (q.ac) meta.agent_conversations = q.ac;
      delete q.ac;
    }
    q.custom_metadata = meta;
    return q;
  });
}

export const daysSince = (iso?: string | null) => (iso ? (Date.now() - new Date(iso).getTime()) / 86400000 : 999);

export function temperature(q: any, incomingQuoteIds: Set<string>): 'hot' | 'warm' | 'cold' {
  if (incomingQuoteIds.has(q.id)) return 'hot';
  const d = daysSince(q.last_contact_date || q.date || q.created_at);
  return d <= 3 ? 'hot' : d <= 10 ? 'warm' : 'cold';
}

export const quoteCard = (q: any) => ({
  tag: String(q?.custom_fields?.color_tag || 'orange'),
  qn: q.qn_number,
  status: q.status,
  client: clientName(q),
  email: q.clients?.email_id || '',
  value: Math.round(quoteValue(q)),
  date: q.date,
  created_by: q.created_by_email,
  last_contact: q.last_contact_date,
  items: (q.quotation_items || []).length,
});

export async function buildOverview(ctx: AgentCtx) {
  const quotes = (await visibleQuotes(ctx, 1000, true)).filter((q: any) => q.status !== 'Lead');
  const byStatus: Record<string, number> = {};
  const valueByStatus: Record<string, number> = {};
  quotes.forEach((q: any) => {
    const st = q.status || 'Unknown';
    byStatus[st] = (byStatus[st] || 0) + 1;
    valueByStatus[st] = Math.round((valueByStatus[st] || 0) + quoteValue(q));
  });

  const mine = quotes.filter((q: any) => q.created_by_email === ctx.email);
  const totalValue = quotes.reduce((s: number, q: any) => s + quoteValue(q), 0);
  const myValue = mine.reduce((s: number, q: any) => s + quoteValue(q), 0);

  // quotes created per month (last 8), oldest first, for the sparkline
  const weeks: number[] = Array(8).fill(0);
  quotes.forEach((q: any) => {
    const m = Math.floor(daysSince(q.created_at) / 30);
    if (m >= 0 && m < 8) weeks[7 - m] += 1;
  });

  const [unread, { data: threads }] = await Promise.all([
    // unread mail in this person's own account only
    import('@/lib/mail/threads').then(({ mailAccess }) => mailAccess(ctx))
      .then((acc) => acc.all.filter((n) => n.dir === 'in' && !n.read && !n.deleted && acc.canSeeNode(n.id)).length),
    db.from('email_threads').select('quote_id').eq('tenant_id', ctx.tenantId).eq('triage_status', 'incoming'),
  ]);
  const incoming = new Set<string>((threads || []).map((t: any) => t.quote_id).filter(Boolean));

  const open = quotes.filter((q: any) => q.status !== 'Approved' && q.status !== 'Lost' && q.status !== 'Rejected');
  const temps = { hot: 0, warm: 0, cold: 0 };
  open.forEach((q: any) => { temps[temperature(q, incoming)] += 1; });
  const waiting = open.filter((q: any) => incoming.has(q.id)).length;

  const latest = quotes.slice(0, 3).map(quoteCard);

  // Log modules: every entry (who, when, and the value of each dropdown) so Home can filter and count them.
  const plan = await metaPlan(ctx.tenantId);
  const logs = plan.logs.map((l) => {
    const filterFields = l.fields.filter((f) => f.type === 'dropdown' || f.type === 'master_status');
    const entries: any[] = [];
    quotes.forEach((q: any) => (q.__logs?.[l.title] || []).forEach((e: any) => {
      if (!e || typeof e !== 'object') return;
      const v: Record<string, string> = {};
      filterFields.forEach((f) => { if (e[f.name] != null && e[f.name] !== '') v[f.name] = String(e[f.name]); });
      entries.push({ qn: q.qn_number, at: e._at || null, by: e._by || '', v });
    }));
    entries.sort((a, b) => String(b.at).localeCompare(String(a.at)));
    return {
      module: l.title,
      fields: filterFields.map((f) => {
        const configured = String(f.options || '').split(',').map((o) => o.trim()).filter(Boolean);
        const seen = entries.map((e) => e.v[f.name]).filter(Boolean);
        return { name: f.name, label: f.label || f.name, options: Array.from(new Set([...configured, ...seen])) };
      }),
      entries: entries.slice(0, 3000),
    };
  });

  const chips: Array<{ label: string; prompt: string; icon: string; nav?: string }> = [];
  // A company domain that is not connected yet comes first: nothing looks right until mail sends from it.
  // The chip disappears once the domain verifies: if the stored status is stale, ask Resend again first.
  let emailState = (ctx.tenant.features_jsonb || {}).email_domain;
  if (!emailState) emailState = await adoptExistingDomain(ctx.tenantId, ctx.email).catch(() => null);
  if (emailState?.resend_id && emailState.status !== 'verified' && (!emailState.checked_at || Date.now() - Date.parse(emailState.checked_at) > 10 * 60_000)) {
    emailState = (await refreshDomain(ctx.tenantId).catch(() => null)) || emailState;
  }
  const email = domainSummary(emailState);
  if (email && !email.test && email.status !== 'verified') {
    chips.push({ icon: 'settings', nav: 'settings:email', label: email.error ? `Fix ${email.domain} email setup` : `Connect ${email.domain}${email.total ? ` (${email.verified}/${email.total})` : ''}`, prompt: 'Check my company email domain setup and tell me exactly which DNS records are still missing.' });
  }
  if ((unread || 0) > 0) chips.push({ icon: 'mail', label: `Summarize ${unread} unread email${unread === 1 ? '' : 's'}`, prompt: 'Summarize my unread emails and tell me which ones need a reply first.' });
  if (waiting > 0) chips.push({ icon: 'reply', label: `Reply to ${waiting} waiting client${waiting === 1 ? '' : 's'}`, prompt: 'Which clients are waiting on a reply from us? Draft the replies for me to confirm.' });
  if (temps.cold > 0) chips.push({ icon: 'bell', label: `Chase ${temps.cold} cold quote${temps.cold === 1 ? '' : 's'}`, prompt: 'List my cold quotes and draft a short follow-up for the most valuable one.' });
  chips.push(
    { icon: 'plus', label: 'Create a quote from an enquiry', prompt: 'Look at my latest enquiry emails and create a quote from the best one.' },
    { icon: 'chart', label: 'Revenue by status', prompt: 'Show a chart of quote value by status.' },
    { icon: 'sparkle', label: 'What changed this week?', prompt: 'Give me a briefing: what changed in the last 7 days across quotes, emails and follow-ups?' },
    { icon: 'db', label: 'Review catalogue', prompt: 'Review my Master Data catalogue and point out anything that looks inconsistent or incomplete.' },
    { icon: 'settings', label: 'Explain my email setup', prompt: 'Explain how my email settings are configured and whether anything looks wrong.' },
  );

  return {
    user: { name: ctx.profile.full_name || ctx.email.split('@')[0], email: ctx.email, role: ctx.role },
    company: ctx.tenant.company_name,
    stats: {
      total: quotes.length, totalValue: Math.round(totalValue), byStatus, valueByStatus,
      mine: mine.length, myValue: Math.round(myValue), weeks,
    },
    stages: plan.statuses,   // this workspace's own pipeline, the only valid values for a status change
    inbox: { unread: unread || 0, waiting },
    followups: temps,
    latest,
    logs,
    email_domain: email,
    chips: chips.slice(0, 8),
  };
}
