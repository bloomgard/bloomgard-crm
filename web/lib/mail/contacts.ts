import { db, AgentCtx, seesAllQuotes } from '@/lib/agent/core';
import { mailAccess } from '@/lib/mail/threads';
import { teamMembers } from '@/lib/platform/store';

export type Contact = { email: string; name: string; uses: number; last_at: string; kind: 'mail' | 'client' | 'team' };

const EMAIL = /^[^\s@<>"',;]+@[^\s@<>"',;]+\.[^\s@<>"',;]+$/;
const norm = (s: any) => String(s ?? '').trim().toLowerCase();
const parse = (s: string) => {
  const raw = String(s || '');
  const email = norm(raw.match(/<([^>]+)>/)?.[1] || raw.match(/[^\s<>"']+@[^\s<>"']+/)?.[0] || '');
  const name = raw.match(/^\s*"?([^"<]+?)"?\s*</)?.[1]?.trim() || '';
  return { email, name };
};

/**
 * Addresses this person has written to or heard from, for the New message suggestions: their own
 * mail only (the same rule as the Inbox), the clients on quotes they can see, and their colleagues.
 * Most used first. Never a colleague's correspondents.
 */
export async function mailContacts(ctx: AgentCtx): Promise<Contact[]> {
  const by = new Map<string, Contact>();
  const add = (email: string, name: string, at: string, kind: Contact['kind']) => {
    const e = norm(email);
    if (!EMAIL.test(e) || /no-?reply|mailer-daemon|postmaster|@inbound\.bloomgard\.co$/i.test(e) || e === norm(ctx.email)) return;
    const cur = by.get(e) || { email: e, name: '', uses: 0, last_at: '', kind };
    cur.uses += kind === 'mail' ? 1 : 0;
    if (name && !cur.name) cur.name = name.slice(0, 80);
    if (at && at > cur.last_at) cur.last_at = at;
    if (kind === 'mail') cur.kind = 'mail';
    by.set(e, cur);
  };

  const access = await mailAccess(ctx);
  for (const n of access.all) {
    if (!access.canSeeNode(n.id)) continue;
    if (n.dir === 'in' && !n.sent_by) { const p = parse(n.from); add(p.email, p.name, n.at, 'mail'); }
    else for (const t of [n.party, ...(n.to || [])]) { const p = parse(t); add(p.email || norm(t), p.name, n.at, 'mail'); }
  }

  let q = db.from('quotations').select('created_at, clients(company_name, email_id, contact_person)').eq('tenant_id', ctx.tenantId).order('created_at', { ascending: false }).limit(500);
  if (!seesAllQuotes(ctx)) q = q.eq('created_by_email', ctx.email);
  const { data: quotes } = await q;
  for (const r of (quotes || []) as any[]) {
    const c = Array.isArray(r.clients) ? r.clients[0] : r.clients;
    if (c?.email_id) for (const e of String(c.email_id).split(/[,;\s]+/)) add(e, c.contact_person || c.company_name || '', r.created_at, 'client');
  }

  for (const m of await teamMembers(ctx.tenantId).catch(() => [] as any[])) add((m as any).email, (m as any).full_name || '', '', 'team');

  const rank = { mail: 0, client: 1, team: 2 } as const;
  return [...by.values()].sort((a, b) => b.uses - a.uses || rank[a.kind] - rank[b.kind] || b.last_at.localeCompare(a.last_at)).slice(0, 400);
}
