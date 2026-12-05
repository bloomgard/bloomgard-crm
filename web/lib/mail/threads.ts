import { db, AgentCtx } from '@/lib/agent/core';
import { createRec, getRec, listRecs, replaceRec } from '@/lib/platform/store';
import type { Rec } from '@/lib/platform/types';
import { inboundFiles, signedUrl, type OutboundData } from './store';

/**
 * The Inbox as conversations. Incoming mail (inbound_emails) and sent mail ('outbound_email'
 * records) are joined into threads by their message ids; mail from before threading was kept
 * properly, or from clients that drop the headers, is joined by subject and the other party.
 */

export type Folder = 'inbox' | 'unread' | 'starred' | 'sent' | 'trash';

type Node = {
  id: string;                 // i:<inbound id> or o:<record id>
  dir: 'in' | 'out';
  at: string;
  subject: string;
  party: string;              // the other side's address
  from: string;
  snippet: string;
  keys: string[];
  read: boolean; starred: boolean; deleted: boolean;
  email_id?: string;          // inbound only
  files: number;
  sent_by?: string | null;    // outbound only (and copies of mail sent from someone's own mailbox)
  to?: string[];              // those copies: who it went to
  quote_id?: string | null;   // outbound only
};

const norm = (s: any) => String(s ?? '').trim().toLowerCase();
const addr = (s: string) => norm(String(s).match(/<([^>]+)>/)?.[1] || String(s).match(/[^\s<>"']+@[^\s<>"']+/)?.[0] || s);
const subjectKey = (s: string) => norm(s).replace(/^((re|fw|fwd|aw|wg)\s*(\[\d+\])?\s*:\s*)+/i, '').replace(/\s+/g, ' ').trim();
const snip = (t: string) => String(t || '').replace(/\s+/g, ' ').trim().slice(0, 160);

async function nodes(tenantId: string): Promise<{ all: Node[]; recs: Rec<OwnerData>[] }> {
  const [{ data: inbound }, out, files, recs] = await Promise.all([
    db.from('inbound_emails').select('id, sender_email, subject, body_text, thread_id, message_id, is_read, is_starred, is_deleted, created_at')
      .eq('tenant_id', tenantId).order('created_at', { ascending: false }).limit(500),
    listRecs<OutboundData>(tenantId, 'outbound_email', { limit: 500 }),
    listRecs<{ email_id: string }>(tenantId, 'email_file', { limit: 2000 }),
    listRecs<OwnerData>(tenantId, 'email_owner', { limit: 5000 }),
  ]);
  // copies of mail people sent from their own mailbox (Bcc to Bloomgard): shown as their Sent mail
  const sentCopies = new Map(recs.filter((r) => r.data.via === 'sent').map((r) => [r.data.email_id, r.data]));
  const fileCount = new Map<string, number>();
  files.forEach((f) => fileCount.set(f.data.email_id, (fileCount.get(f.data.email_id) || 0) + 1));
  const ins: Node[] = (inbound || []).map((e: any) => {
    const copy = sentCopies.get(e.id);
    return {
      id: `i:${e.id}`, dir: copy ? 'out' : 'in', at: e.created_at, subject: e.subject || '',
      party: copy ? norm((copy.to || [])[0] || '') : addr(e.sender_email), from: e.sender_email || '',
      snippet: snip(e.body_text), keys: [e.thread_id, e.message_id].map((k) => norm(String(k || '').replace(/^<|>$/g, ''))).filter(Boolean),
      read: copy ? true : !!e.is_read, starred: !!e.is_starred, deleted: !!e.is_deleted, email_id: e.id, files: fileCount.get(e.id) || 0,
      ...(copy ? { sent_by: norm(copy.owner), to: copy.to || [] } : {}),
    } as Node;
  });
  const outs: Node[] = out.map((r) => ({
    id: `o:${r.id}`, dir: 'out', at: r.created_at, subject: r.data.subject || '', party: addr((r.data.to || [])[0] || ''), from: r.data.from || '',
    snippet: snip(r.data.text), keys: [r.data.thread_key, r.data.message_id, r.data.in_reply_to, ...(r.data.references || [])].map(norm).filter(Boolean),
    read: true, starred: false, deleted: false, files: (r.data.files || []).length,
    sent_by: r.data.sent_by ? norm(r.data.sent_by) : null, quote_id: r.data.quote_id || null,
  }));
  return { all: [...ins, ...outs], recs };
}

/** Join messages that share a message id, or a subject with the same other party. */
function group(all: Node[]) {
  const parent = new Map<string, string>();
  const find = (x: string): string => { let r = x; while (parent.get(r) !== r) r = parent.get(r)!; parent.set(x, r); return r; };
  const union = (a: string, b: string) => { const ra = find(a), rb = find(b); if (ra !== rb) parent.set(ra, rb); };
  all.forEach((n) => parent.set(n.id, n.id));
  const byKey = new Map<string, string>();
  for (const n of all) for (const k of n.keys) { const seen = byKey.get(k); if (seen) union(seen, n.id); else byKey.set(k, n.id); }
  const bySubject = new Map<string, string>();
  for (const n of all) {
    const sk = subjectKey(n.subject);
    if (sk.length < 4 || !n.party) continue;
    const k = `${sk}|${n.party}`;
    const seen = bySubject.get(k); if (seen) union(seen, n.id); else bySubject.set(k, n.id);
  }
  const groups = new Map<string, Node[]>();
  for (const n of all) { const r = find(n.id); groups.set(r, [...(groups.get(r) || []), n]); }
  return [...groups.values()].map((ms) => ms.sort((a, b) => a.at.localeCompare(b.at)));
}

/* ------------------------------------------------------------------ whose mail it is
 * Every email belongs to one person, whatever their role, and only that person sees it:
 *  1. mail that came in on someone's own forwarding address is theirs (an 'email_owner' record);
 *  2. otherwise the conversation's owner: whoever sent our side of it, else whoever owns the quote
 *     it is about (QN in the subject, or the quote a sent email was for), else whoever owns the
 *     latest quote of the client who wrote;
 *  3. mail nobody owns yet (a new enquiry to the shared address) is the shared pile: the team sees
 *     it until someone answers it, and from then on the conversation is that person's.
 */
export type OwnerData = { email_id: string; owner: string; via: 'personal' | 'taken' | 'sent'; to?: string[] };

/** Mark one incoming email as a person's own (it came in on their address). */
export async function setEmailOwner(tenantId: string, emailId: string, owner: string, via: OwnerData['via'] = 'personal', to?: string[]) {
  if (!emailId || !owner) return;
  await createRec<OwnerData>(tenantId, 'email_owner', emailId, { email_id: emailId, owner: norm(owner), via, ...(to ? { to: to.slice(0, 50) } : {}) });
}

async function ownersOf(tenantId: string, all: Node[], recs: Rec<OwnerData>[]) {
  const explicit = new Map<string, string>();
  recs.slice().reverse().forEach((r) => explicit.set(r.data.email_id, norm(r.data.owner)));   // newest wins
  const threads = group(all);

  // the quotes the conversations point at, and the clients who wrote, in three lookups
  const qnOf = (t: string) => String(t || '').match(/QN-\d{4}-\d{3}(?:-Rev-\d+)?/)?.[0] || null;
  const qns = [...new Set(all.map((n) => qnOf(n.subject)).filter(Boolean) as string[])];
  const qids = [...new Set(all.map((n) => n.quote_id).filter(Boolean) as string[])];
  const senders = [...new Set(all.filter((n) => n.dir === 'in').map((n) => n.party).filter(Boolean))];
  const [byQn, byId, clients] = await Promise.all([
    qns.length ? db.from('quotations').select('qn_number, created_by_email').eq('tenant_id', tenantId).in('qn_number', qns.slice(0, 300)) : Promise.resolve({ data: [] as any[] }),
    qids.length ? db.from('quotations').select('id, created_by_email').eq('tenant_id', tenantId).in('id', qids.slice(0, 300)) : Promise.resolve({ data: [] as any[] }),
    senders.length ? db.from('clients').select('id, email_id').eq('tenant_id', tenantId).not('email_id', 'is', null).limit(5000) : Promise.resolve({ data: [] as any[] }),
  ]);
  const qnOwner = new Map((byQn.data || []).map((q: any) => [q.qn_number, norm(q.created_by_email)]));
  const idOwner = new Map((byId.data || []).map((q: any) => [q.id, norm(q.created_by_email)]));
  const clientOf = new Map<string, string>();
  for (const c of clients.data || []) for (const a of String(c.email_id || '').toLowerCase().match(/[^\s<>"',;]+@[^\s<>"',;]+/g) || []) if (senders.includes(a) && !clientOf.has(a)) clientOf.set(a, c.id);
  const clientIds = [...new Set(clientOf.values())];
  const latest = new Map<string, string>();
  if (clientIds.length) {
    const { data } = await db.from('quotations').select('client_id, created_by_email, created_at').eq('tenant_id', tenantId).in('client_id', clientIds.slice(0, 300)).order('created_at', { ascending: false });
    for (const q of data || []) if (!latest.has(q.client_id) && q.created_by_email) latest.set(q.client_id, norm(q.created_by_email));
  }

  const owner = new Map<string, string | null>();   // node id -> owner (null: shared pile)
  for (const ms of threads) {
    const firstIn = ms.find((m) => m.dir === 'in');
    const threadOwner =
      ms.map((m) => (m.dir === 'in' ? explicit.get(m.email_id as string) : undefined)).find(Boolean)
      || ms.map((m) => (m.dir === 'out' ? m.sent_by : null)).find(Boolean)
      || ms.map((m) => qnOwner.get(qnOf(m.subject) || '') || (m.quote_id ? idOwner.get(m.quote_id) : undefined)).find(Boolean)
      || (firstIn && clientOf.has(firstIn.party) ? latest.get(clientOf.get(firstIn.party)!) : undefined)
      || null;
    for (const m of ms) owner.set(m.id, (m.dir === 'in' ? explicit.get(m.email_id as string) : m.sent_by) || threadOwner);
  }
  return owner;
}

/** What the signed-in person may see: their own mail and the shared pile, never a colleague's. */
export async function mailAccess(ctx: { tenantId: string; email: string }) {
  const { all, recs } = await nodes(ctx.tenantId);
  const owner = await ownersOf(ctx.tenantId, all, recs);
  const me = norm(ctx.email);
  const mine = (id: string) => owner.has(id) && (owner.get(id) === null || owner.get(id) === me);
  return {
    all, owner, me,
    canSeeNode: mine,
    canSeeEmail: (emailId: string) => mine(`i:${emailId}`),
    canSeeSent: (recId: string) => mine(`o:${recId}`),
    visibleEmailIds: () => new Set(all.filter((n) => n.dir === 'in' && mine(n.id)).map((n) => n.email_id as string)),
  };
}

export async function listConversations(ctx: AgentCtx, o: { folder?: Folder; q?: string } = {}) {
  const folder = o.folder || 'inbox';
  const q = norm(o.q);
  const access = await mailAccess(ctx);
  const threads = group(access.all.filter((n) => access.canSeeNode(n.id))).map((ms) => {
    const ins = ms.filter((m) => m.dir === 'in');
    const live = ins.filter((m) => !m.deleted);
    const last = ms[ms.length - 1];
    const lastIn = [...live].pop();
    return {
      id: ms[0].id,
      ids: ms.map((m) => m.id),
      email_ids: ins.map((m) => m.email_id as string),
      subject: ms.find((m) => m.subject)?.subject || '(no subject)',
      party: lastIn?.from || ins[0]?.from || last.party,
      count: ms.length,
      sent: ms.filter((m) => m.dir === 'out').length,
      unread: live.filter((m) => !m.read).length,
      starred: live.some((m) => m.starred),
      files: ms.reduce((a, m) => a + m.files, 0),
      last_at: last.at,
      last_dir: last.dir,
      snippet: last.snippet,
      has_in: live.length > 0,
      all_deleted: ins.length > 0 && live.length === 0,
      text: norm(`${ms.map((m) => m.subject).join(' ')} ${ms.map((m) => m.from).join(' ')} ${ms.map((m) => m.party).join(' ')} ${ms.map((m) => m.snippet).join(' ')}`),
    };
  });
  const inFolder = threads.filter((t) => {
    if (folder === 'sent') return t.sent > 0;
    if (folder === 'trash') return t.all_deleted;
    if (!t.has_in) return false;
    if (folder === 'unread') return t.unread > 0;
    if (folder === 'starred') return t.starred;
    return true;
  }).filter((t) => !q || t.text.includes(q));
  const counts = {
    inbox: threads.filter((t) => t.has_in).length,
    unread: threads.filter((t) => t.has_in && t.unread > 0).length,
    starred: threads.filter((t) => t.has_in && t.starred).length,
    sent: threads.filter((t) => t.sent > 0).length,
    trash: threads.filter((t) => t.all_deleted).length,
  };
  return {
    folder, counts,
    threads: inFolder.sort((a, b) => b.last_at.localeCompare(a.last_at)).slice(0, 300).map(({ text, ...t }) => t),
  };
}

/** Every message of one conversation, oldest first, with its files ready to open. */
export async function getConversation(ctx: AgentCtx, ids: string[]) {
  const access = await mailAccess(ctx);
  ids = (ids || []).filter((x) => access.canSeeNode(String(x)));
  const byId = new Map(access.all.map((n) => [n.id, n]));
  const inIds = ids.filter((x) => x.startsWith('i:')).map((x) => x.slice(2)).filter((x) => /^[0-9a-f-]{36}$/i.test(x)).slice(0, 100);
  const outIds = ids.filter((x) => x.startsWith('o:')).map((x) => x.slice(2)).slice(0, 100);
  const [{ data: inbound }, outbound, files] = await Promise.all([
    inIds.length ? db.from('inbound_emails').select('*').eq('tenant_id', ctx.tenantId).in('id', inIds) : Promise.resolve({ data: [] as any[] }),
    Promise.all(outIds.map((id) => getRec<OutboundData>(ctx.tenantId, 'outbound_email', id))),
    inboundFiles(ctx.tenantId, inIds),
  ]);
  const withUrls = async (fs: Array<{ filename: string; content_type: string; size: number; path: string; content_id?: string | null; inline?: boolean }>) =>
    Promise.all(fs.map(async (f) => ({ ...f, url: await signedUrl(f.path, 3600), download: await signedUrl(f.path, 3600, f.filename) })));

  // a message we sent whose provider id was not known yet: look it up once, so replies can find it
  const needId = outbound.filter((r) => r && String(r.data.message_id).startsWith('resend:') && r.data.resend_id);
  if (needId.length && process.env.RESEND_API_KEY) {
    const { Resend } = await import('resend');
    const resend = new Resend(process.env.RESEND_API_KEY);
    await Promise.all(needId.slice(0, 5).map(async (r) => {
      try {
        const { data } = await resend.emails.get(r!.data.resend_id as string);
        const mid = String(data?.message_id || '').replace(/^<|>$/g, '');
        if (mid) { r!.data.message_id = mid; if (String(r!.data.thread_key).startsWith('resend:')) r!.data.thread_key = mid; await replaceRec(ctx.tenantId, 'outbound_email', r!.id, r!.data, r!.title); }
      } catch { /* try again next time */ }
    }));
  }

  const messages = [
    ...await Promise.all((inbound || []).map(async (e: any) => ({
      id: `i:${e.id}`, email_id: e.id, at: e.created_at, from: e.sender_email, cc: [] as string[],
      // a copy of mail the person sent from their own mailbox reads as sent, to whom it went
      ...(byId.get(`i:${e.id}`)?.dir === 'out'
        ? { dir: 'out' as const, to: byId.get(`i:${e.id}`)!.to || [], sent_by: byId.get(`i:${e.id}`)!.sent_by, source: 'other' as const }
        : { dir: 'in' as const, to: [] as string[] }),
      subject: e.subject || '', text: e.body_text || '', html: e.body_html || '', message_id: e.message_id,
      read: !!e.is_read, starred: !!e.is_starred, deleted: !!e.is_deleted,
      files: await withUrls(files.filter((f) => f.email_id === e.id)),
    }))),
    ...await Promise.all(outbound.filter(Boolean).map(async (r) => ({
      id: `o:${r!.id}`, dir: 'out' as const, at: r!.created_at, from: r!.data.from, to: r!.data.to || [], cc: r!.data.cc || [],
      subject: r!.data.subject, text: r!.data.text, html: r!.data.html || '', message_id: r!.data.message_id,
      sent_by: r!.data.sent_by, source: r!.data.source, qn: r!.data.qn || null,
      files: await withUrls(r!.data.files || []),
    }))),
  ].sort((a, b) => String(a.at).localeCompare(String(b.at)));
  return { messages };
}

/** Read, star, bin or restore incoming mail, a whole conversation at a time. */
export async function markEmails(ctx: AgentCtx, emailIds: string[], change: 'read' | 'unread' | 'star' | 'unstar' | 'trash' | 'restore') {
  const access = await mailAccess(ctx);
  const ids = (emailIds || []).filter((x) => /^[0-9a-f-]{36}$/i.test(String(x)) && access.canSeeEmail(String(x))).slice(0, 200);
  if (!ids.length) return { ok: true, changed: 0 };
  const patch = ({ read: { is_read: true }, unread: { is_read: false }, star: { is_starred: true }, unstar: { is_starred: false }, trash: { is_deleted: true }, restore: { is_deleted: false } } as const)[change];
  if (!patch) throw new Error('Unknown change.');
  const { data, error } = await db.from('inbound_emails').update(patch).eq('tenant_id', ctx.tenantId).in('id', ids).select('id');
  if (error) throw new Error(error.message);
  return { ok: true, changed: (data || []).length };
}
