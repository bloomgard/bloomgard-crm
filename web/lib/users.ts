import crypto from 'crypto';
import { likeExact } from '@/lib/sql';
import { db } from '@/lib/agent/core';
import { DEFAULT_SCHEMA } from '@/lib/defaultSchema';
import { QUOTE_TEMPLATES } from '@/lib/quoteTemplates';
import { domainOfEmail, isFreeEmailDomain, ensureRoutingId, startDomainSetup, ensureInboundWebhook } from '@/lib/emailDomain';

export const ROLES = ['agent', 'manager', 'admin'] as const;
const EMAIL_RE = /^[^\s@<>"']+@[^\s@<>"']+\.[^\s@<>"']+$/;

/** A readable, strong one-time password, e.g. "kora-7Q4mX9-neel". */
export function generatePassword() {
  const words = ['kora', 'neel', 'raat', 'jaali', 'kajal', 'akash', 'sindoor', 'marigold'];
  const pick = () => words[crypto.randomInt(words.length)];
  return `${pick()}-${crypto.randomBytes(5).toString('base64url')}-${pick()}`;
}

/**
 * Create a sign-in for someone in a workspace. Never touches an existing account: an email that is
 * already registered is refused (re-using it would let anyone reset someone else's password).
 */
export async function createWorkspaceUser(o: { tenantId: string; email: string; role: string; fullName?: string; password?: string }) {
  const email = String(o.email || '').trim().toLowerCase();
  if (!EMAIL_RE.test(email)) throw new Error(`"${o.email}" is not a valid email address.`);
  const role = String(o.role || 'agent').toLowerCase();
  if (!(ROLES as readonly string[]).includes(role)) throw new Error(`Role must be one of ${ROLES.join(', ')}.`);
  const password = o.password || generatePassword();
  if (password.length < 8) throw new Error('A password needs at least 8 characters.');

  const { data: taken } = await db.from('profiles').select('id').ilike('email', likeExact(email)).maybeSingle();
  if (taken) throw new Error(`${email} already has a Bloomgard account.`);
  const { data, error } = await db.auth.admin.createUser({ email, password, email_confirm: true, user_metadata: { full_name: o.fullName || '' } });
  if (error || !data?.user) throw new Error(/registered|exists/i.test(error?.message || '') ? `${email} already has a Bloomgard account.` : (error?.message || 'Could not create the user.'));
  const userId = data.user.id;
  // No personal forwarding address by default: everyone shares the workspace address until they ask
  // for one of their own in Email Settings. An auto-assigned one would only ever be a raw user id.
  const { error: pErr } = await db.from('profiles').upsert({
    id: userId, email, tenant_id: o.tenantId, role, full_name: o.fullName || null, inbound_email: null,
  }, { onConflict: 'id' });
  if (pErr) { await db.auth.admin.deleteUser(userId).catch(() => {}); throw new Error(pErr.message); }
  return { userId, email, role, password };
}

/** Sign-up: a new workspace with the default form, and its first user as admin. Undone if any step fails. */
export async function provisionWorkspace(o: { companyName: string; fullName: string; email: string; password: string }) {
  const companyName = String(o.companyName || '').trim();
  if (companyName.length < 2) throw new Error('Enter your company name.');
  if (!String(o.fullName || '').trim()) throw new Error('Enter your name.');
  // Workspaces are for organisations: a company email, and one workspace per company domain.
  const email = String(o.email || '').trim().toLowerCase();
  const domain = domainOfEmail(email);
  const allow = (process.env.SIGNUP_ALLOWED_EMAILS || '').split(',').map((x) => x.trim().toLowerCase()).filter(Boolean);
  const personal = isFreeEmailDomain(domain);
  if (personal && !allow.includes(email)) throw new Error(`Please sign up with your company email. ${domain} is a personal email provider.`);
  if (!personal) {
    const [{ data: claimed }, { data: colleague }] = await Promise.all([
      db.from('tenants').select('id').eq('features_jsonb->email_domain->>name', domain).limit(1),
      db.from('profiles').select('id').ilike('email', `%@${likeExact(domain)}`).limit(1),
    ]);
    if ((claimed && claimed.length) || (colleague && colleague.length)) {
      throw new Error(`A Bloomgard workspace for ${domain} already exists. Ask your admin to add you.`);
    }
  }
  const tenantId = crypto.randomUUID();
  const { error: tErr } = await db.from('tenants').insert([{ id: tenantId, company_name: companyName, ai_enabled: true }]);
  if (tErr) throw new Error(tErr.message);
  try {
    // A workspace starts with a working PDF: an empty template would make the first Preview, Download
    // and emailed quote a blank page. Settings → Quote Template can replace it at any time.
    const starter = QUOTE_TEMPLATES.find((t) => t.id === 'classic') || QUOTE_TEMPLATES[0];
    const { error: sErr } = await db.from('tenant_schemas').insert([{ tenant_id: tenantId, company_name: companyName, schema_config: DEFAULT_SCHEMA, html_template: starter?.html || '' }]);
    if (sErr) throw new Error(sErr.message);
    const user = await createWorkspaceUser({ tenantId, email: o.email, role: 'admin', fullName: o.fullName.trim(), password: o.password });
    // Email: a routing address straight away, and the company domain registered for sending.
    const routing = await ensureRoutingId(tenantId, companyName);
    const setup = personal ? null : await startDomainSetup(tenantId, domain).catch((e) => ({ name: domain, status: 'error', error: e.message }));
    ensureInboundWebhook().catch(() => {});
    return { tenantId, userId: user.userId, routing: `${routing}@inbound.bloomgard.co`, domain: setup };
  } catch (e) {
    await db.from('tenant_schemas').delete().eq('tenant_id', tenantId);
    await db.from('tenants').delete().eq('id', tenantId);
    throw e;
  }
}

/* ------------------------------------------------------------------ team changes (server only)
 * The browser never writes another person's profile: roles and removals come here, checked against
 * the caller's own sign-in and workspace. Nobody changes their own role or removes themselves, a
 * manager handles agents and managers only, and the platform owner's account is never touched.
 */
type Caller = { tenantId: string; userId: string; role: string };

async function teammate(caller: Caller, targetId: string) {
  if (!targetId) throw new Error('Who?');
  if (targetId === caller.userId) throw new Error('You cannot change your own role or remove yourself. Ask another admin.');
  const { data: t } = await db.from('profiles').select('id, email, role, tenant_id').eq('id', targetId).maybeSingle();
  if (!t || t.tenant_id !== caller.tenantId) throw new Error('That person is not in this workspace.');
  const theirs = String(t.role || '').toLowerCase();
  if (theirs === 'super_admin') throw new Error('That account cannot be changed here.');
  if (caller.role !== 'admin' && theirs === 'admin') throw new Error('Only an admin can change an admin. That is not allowed for your role.');
  if (caller.role !== 'admin' && caller.role !== 'manager') throw new Error('Only managers and admins can change the team. That is not allowed for your role.');
  return t;
}

export async function setMemberRole(caller: Caller, targetId: string, role: string) {
  const next = String(role || '').toLowerCase();
  if (!(ROLES as readonly string[]).includes(next)) throw new Error(`Role must be one of ${ROLES.join(', ')}.`);
  if (next === 'admin' && caller.role !== 'admin') throw new Error('Only an admin can make someone an admin. That is not allowed for your role.');
  const t = await teammate(caller, targetId);
  const { error } = await db.from('profiles').update({ role: next }).eq('id', t.id).eq('tenant_id', caller.tenantId);
  if (error) throw new Error(error.message);
  return { id: t.id, email: t.email, role: next };
}

/** Take someone out of the workspace: their sign-in is blocked and they leave the team. Their quotes and mail stay. */
export async function removeMember(caller: Caller, targetId: string) {
  const t = await teammate(caller, targetId);
  const { error: banErr } = await db.auth.admin.updateUserById(t.id, { ban_duration: '876000h' });
  if (banErr) throw new Error(banErr.message);
  const { error } = await db.from('profiles').update({ tenant_id: null, role: 'removed', inbound_email: null }).eq('id', t.id).eq('tenant_id', caller.tenantId);
  if (error) throw new Error(error.message);
  return { id: t.id, email: t.email, removed: true };
}

/**
 * What one agent may see, set by an admin: quotes own / view_all / edit_all, company data none / read /
 * write. Managers and admins always have everything, so it is set on agents only. The database reads
 * the same field for quotes (security/agent-access.sql).
 */
export async function setMemberAccess(caller: Caller, targetId: string, access: { quotes?: string; company?: string }) {
  if (caller.role !== 'admin') throw new Error('Only an admin can change what an agent may see. That is not allowed for your role.');
  const t = await teammate(caller, targetId);
  if (String(t.role || '').toLowerCase() !== 'agent') throw new Error('Managers and admins always see everything. Set this on agents.');
  const { data: cur } = await db.from('profiles').select('access').eq('id', t.id).maybeSingle();
  const next: Record<string, string> = { ...(cur?.access || {}) };
  if (access.quotes !== undefined) {
    if (!['own', 'view_all', 'edit_all'].includes(String(access.quotes))) throw new Error('Quotes must be own, view_all or edit_all.');
    next.quotes = String(access.quotes);
  }
  if (access.company !== undefined) {
    if (!['none', 'read', 'write'].includes(String(access.company))) throw new Error('Company data must be none, read or write.');
    next.company = String(access.company);
  }
  const { error } = await db.from('profiles').update({ access: next }).eq('id', t.id).eq('tenant_id', caller.tenantId);
  if (error) throw new Error(/access/.test(error.message) ? 'Run security/agent-access.sql in Supabase first (the access column is missing).' : error.message);
  return { id: t.id, email: t.email, access: { quotes: next.quotes || 'own', company: next.company || 'read' } };
}
