import { db } from '@/lib/agent/core';
import { claimRec, createRec, getRec, listRecs, replaceRec, teamMembers, updateRec } from '@/lib/platform/store';
import { AUTO_FOLDER, type SheetData } from '@/lib/datasheets';

/**
 * Bloomgard AI's own notebook: the Auto-captured folder in Company data. It keeps what it learns
 * about the workspace in four tables that people read but do not edit:
 *
 *   Contacts — every address it has seen: who they are (customer, supplier, our company…) and how to
 *              answer them. Mail from the company's own people and domain is filed on its own.
 *   Clients  — the clients quoted before, with what is known about each.
 *   Products — what each product is for.
 *   Notes    — anything else it was told ("we close on the second Saturday").
 *
 * When it meets something it cannot place (an unknown sender, a product with no description, a big
 * client with no notes) it asks a short question ('ai_question'). A question about someone's email
 * goes only to that person; the rest to managers. Answers fill the tables.
 */

export const TABLES = {
  Contacts: ['Email', 'Name', 'Who', 'Company', 'How to reply', 'Learned from', 'Updated'],
  Clients: ['Client', 'Email', 'Phone', 'Quotes', 'Last quote', 'Notes', 'Updated'],
  Products: ['Product', 'What it does', 'Notes', 'Updated'],
  Notes: ['Topic', 'Note', 'Learned from', 'Updated'],
} as const;
export type TableName = keyof typeof TABLES;

export type QuestionData = {
  about: 'contact' | 'reply' | 'product' | 'client' | 'note';
  subject: string;                 // the address, product or client it is about
  question: string;
  options: string[];               // quick answers; a typed answer is always allowed
  free?: boolean;                  // asks for a typed answer
  ask_to: string | null;           // the one person it is for; null: managers
  status: 'open' | 'answered' | 'dismissed';
  answer?: string | null;
  answered_by?: string | null;
  answered_at?: string | null;
  context?: string;                // what prompted it ("wrote: Price for 200 GSM")
  email_id?: string | null;
};

export const WHO = ['Customer', 'New enquiry', 'Supplier', 'Our company', 'Newsletter or service', 'Spam'];
const REPLY = ["Don't reply", 'Short polite acknowledgement', 'Pass it to a colleague', 'Reply normally'];
const PUBLIC_DOMAINS = new Set(['gmail.com', 'googlemail.com', 'yahoo.com', 'yahoo.co.in', 'outlook.com', 'hotmail.com', 'live.com', 'icloud.com', 'me.com', 'rediffmail.com', 'proton.me', 'protonmail.com', 'aol.com', 'zoho.com', 'yandex.com']);
const MAX_OPEN = 10;
const today = () => new Date().toISOString().slice(0, 10);
const bare = (a: string) => String(a || '').match(/<([^>]+)>/)?.[1]?.trim().toLowerCase() || String(a || '').trim().toLowerCase();
const nameOf = (a: string) => String(a || '').match(/^\s*"?([^"<]+?)"?\s*</)?.[1]?.trim() || '';
const domainOf = (e: string) => e.split('@')[1] || '';

/* ------------------------------------------------------------------ the AI's tables */

async function table(tenantId: string, name: TableName) {
  const recs = await listRecs<SheetData>(tenantId, 'datasheet', { match: { owner: 'ai', folder: AUTO_FOLDER }, limit: 20 });
  let rec = recs.find((r) => r.title === name);
  if (!rec) {
    const tab = `s_${Math.random().toString(16).slice(2, 10).padEnd(8, '0')}`;
    rec = await createRec<SheetData>(tenantId, 'datasheet', name, {
      tab_type: tab, type: 'table', folder: AUTO_FOLDER, owner: 'ai', columns: [...TABLES[name]], rows: [],
      description: { Contacts: 'Everyone who has written in, who they are and how to answer them. Kept by Bloomgard AI.', Clients: 'Clients quoted before and what is known about each. Kept by Bloomgard AI.', Products: 'What each product is for. Kept by Bloomgard AI.', Notes: 'Facts about the company Bloomgard AI was told. Kept by Bloomgard AI.' }[name],
      use_when: name === 'Notes' ? 'always' : '', ai_access: true, created_by: null,
    });
  }
  return rec;
}

/** Add or merge one row, matched on the first column (case ignored). Empty values never overwrite. */
export async function upsertRow(tenantId: string, name: TableName, values: Record<string, string>) {
  const rec = await table(tenantId, name);
  const cols = rec.data.columns || [...TABLES[name]];
  const rows = [...(rec.data.rows || [])];
  const key = String(values[cols[0]] || '').trim();
  if (!key) return;
  const i = rows.findIndex((r) => String(r[0] || '').trim().toLowerCase() === key.toLowerCase());
  const cur = i >= 0 ? rows[i] : cols.map(() => '');
  const next = cols.map((c, j) => (c === 'Updated' ? today() : values[c] != null && String(values[c]).trim() !== '' ? String(values[c]).trim().slice(0, 600) : cur[j] || ''));
  if (i >= 0 && next.every((v, j) => cols[j] === 'Updated' || v === cur[j])) return;
  if (i >= 0) rows[i] = next; else rows.push(next);
  await replaceRec(tenantId, 'datasheet', rec.id, { ...rec.data, rows: rows.slice(-5000), updated_at: new Date().toISOString() }, rec.title);
}

export async function rowsOf(tenantId: string, name: TableName) {
  const rec = await table(tenantId, name);
  const cols = rec.data.columns || [...TABLES[name]];
  return (rec.data.rows || []).map((r) => Object.fromEntries(cols.map((c, i) => [c, r[i] || '']))) as Record<string, string>[];
}

/** What the AI knows about one address, for drafting a reply. */
export async function contactFor(tenantId: string, email: string) {
  const e = bare(email);
  if (!e) return null;
  return (await rowsOf(tenantId, 'Contacts')).find((r) => r.Email.toLowerCase() === e) || null;
}

/** A short block for an email draft: who the sender is and how the team answers them, when known. */
export async function senderBlock(tenantId: string, email: string) {
  const c = await contactFor(tenantId, email).catch(() => null);
  if (!c) return '';
  const lines = [c.Name && `Name: ${c.Name}`, c.Company && `Company: ${c.Company}`, c.Who && `Who they are: ${c.Who}`, c['How to reply'] && `How to answer them: ${c['How to reply']}`].filter(Boolean);
  return lines.length ? `ABOUT THE SENDER (${c.Email}), as the team told Bloomgard:\n${lines.join('\n')}\nFollow "How to answer them" when it is given.` : '';
}

/** Search all four tables, for the assistant. */
export async function searchKnowledge(tenantId: string, query: string, limit = 25) {
  const words = String(query || '').toLowerCase().split(/\s+/).filter((w) => w.length >= 2);
  const out: Array<{ table: TableName; row: Record<string, string> }> = [];
  for (const t of Object.keys(TABLES) as TableName[]) {
    for (const row of await rowsOf(tenantId, t)) {
      const hay = Object.values(row).join(' ').toLowerCase();
      if (!words.length || words.every((w) => hay.includes(w))) out.push({ table: t, row });
    }
  }
  return out.slice(0, limit);
}

/* ------------------------------------------------------------------ questions */

async function ask(tenantId: string, q: Omit<QuestionData, 'status'>) {
  const all = await listRecs<QuestionData>(tenantId, 'ai_question', { limit: 1000 });
  // one question per thing, ever; and never more than a handful open at once
  if (all.some((x) => x.data.about === q.about && x.data.subject.toLowerCase() === q.subject.toLowerCase())) return null;
  if (all.filter((x) => x.data.status === 'open').length >= MAX_OPEN) return null;
  return createRec<QuestionData>(tenantId, 'ai_question', q.question.slice(0, 300), { ...q, status: 'open' });
}

/** The open questions this person should answer: their own, and (managers) the workspace's. */
export async function questionsFor(ctx: { tenantId: string; email: string; isManager: boolean }, o: { all?: boolean } = {}) {
  const me = ctx.email.toLowerCase();
  const list = await listRecs<QuestionData>(ctx.tenantId, 'ai_question', { limit: 500 });
  return list
    .filter((q) => (q.data.ask_to ? q.data.ask_to.toLowerCase() === me : ctx.isManager))
    .filter((q) => o.all || q.data.status === 'open')
    .map((q) => ({ id: q.id, created_at: q.created_at, ...q.data }));
}

/** Answer (or dismiss) one question; the answer goes into the right table. */
export async function answerQuestion(ctx: { tenantId: string; email: string; isManager: boolean }, id: string, answer: string | null) {
  const rec = await getRec<QuestionData>(ctx.tenantId, 'ai_question', id);
  if (!rec) throw new Error('That question is no longer here.');
  const q = rec.data;
  if (q.ask_to ? q.ask_to.toLowerCase() !== ctx.email.toLowerCase() : !ctx.isManager) throw new Error('That question is for someone else.');
  const a = String(answer ?? '').trim().slice(0, 600);
  await updateRec<QuestionData>(ctx.tenantId, 'ai_question', id, { status: a ? 'answered' : 'dismissed', answer: a || null, answered_by: ctx.email, answered_at: new Date().toISOString() });
  if (!a) return { ok: true, dismissed: true };
  const by = `asked ${ctx.email}`;
  if (q.about === 'contact') {
    await upsertRow(ctx.tenantId, 'Contacts', { Email: q.subject, Who: a, 'Learned from': by });
    // someone who is not a customer: how should mail from them be answered?
    if (!/^(customer|new enquiry|our company)$/i.test(a)) {
      await ask(ctx.tenantId, {
        about: 'reply', subject: q.subject, ask_to: q.ask_to, options: REPLY, email_id: q.email_id,
        question: `How should Bloomgard AI answer mail from ${q.subject} (${a.toLowerCase()})?`,
      });
    }
  } else if (q.about === 'reply') {
    await upsertRow(ctx.tenantId, 'Contacts', { Email: q.subject, 'How to reply': a });
  } else if (q.about === 'product') {
    await upsertRow(ctx.tenantId, 'Products', { Product: q.subject, 'What it does': a });
  } else if (q.about === 'client') {
    await upsertRow(ctx.tenantId, 'Clients', { Client: q.subject, Notes: a });
  } else {
    await upsertRow(ctx.tenantId, 'Notes', { Topic: q.subject, Note: a, 'Learned from': by });
  }
  return { ok: true };
}

/** A fact the person told the assistant to remember. */
export async function rememberNote(tenantId: string, topic: string, note: string, by: string) {
  await upsertRow(tenantId, 'Notes', { Topic: String(topic || 'General').slice(0, 80), Note: String(note || '').slice(0, 600), 'Learned from': by });
}

/* ------------------------------------------------------------------ learning from mail */

async function companyDomains(tenantId: string) {
  const members = await teamMembers(tenantId);
  const emails = members.map((m: any) => String(m.email || '').toLowerCase()).filter(Boolean);
  const domains = new Set(emails.map(domainOf).filter((d) => d && !PUBLIC_DOMAINS.has(d) && !/bloomgard\.co$/.test(d)));
  return { emails: new Set(emails), domains };
}

/**
 * An email just came in. Our own people and domain are filed as "Our company"; known clients as
 * customers; anyone else gets one question, to the person whose mail it is.
 */
export async function learnFromEmail(tenantId: string, m: { from: string; subject?: string; emailId?: string | null; owner?: string | null }) {
  const email = bare(m.from);
  if (!email || !email.includes('@') || /no-?reply|mailer-daemon|postmaster/i.test(email)) return;
  const name = nameOf(m.from);
  const known = await contactFor(tenantId, email);
  if (known?.Who) return;
  const us = await companyDomains(tenantId);
  if (us.emails.has(email) || us.domains.has(domainOf(email))) {
    await upsertRow(tenantId, 'Contacts', { Email: email, Name: name, Who: 'Our company', 'Learned from': 'their address' });
    return;
  }
  const { data: client } = await db.from('clients').select('company_name, email').eq('tenant_id', tenantId).ilike('email', email).limit(1).maybeSingle();
  if (client) {
    await upsertRow(tenantId, 'Contacts', { Email: email, Name: name, Who: 'Customer', Company: client.company_name || '', 'Learned from': 'client list' });
    return;
  }
  await upsertRow(tenantId, 'Contacts', { Email: email, Name: name, 'Learned from': 'an email' });
  await ask(tenantId, {
    about: 'contact', subject: email, ask_to: m.owner ? m.owner.toLowerCase() : null, options: WHO, email_id: m.emailId || null,
    context: m.subject ? `wrote: “${String(m.subject).slice(0, 120)}”` : '',
    question: `Who is ${name ? `${name} (${email})` : email}?`,
  });
}

/* ------------------------------------------------------------------ the sweep */

/**
 * Every 20 minutes at most per workspace (from the scheduler tick): refresh the Clients table from
 * quotes, and ask about the products and clients it knows least about. At most three new questions.
 */
export async function learnSweep(tenantId: string, force = false) {
  let [state] = await listRecs<any>(tenantId, 'ai_learn', { limit: 1 });
  if (!state) state = await createRec<any>(tenantId, 'ai_learn', 'Bloomgard AI learning', { last_run: null });
  const last = state.data.last_run as string | null;
  if (!force && last && Date.now() - new Date(last).getTime() < 20 * 60_000) return { skipped: true };
  if (!(await claimRec(tenantId, 'ai_learn', state.id, 'last_run', last, { last_run: new Date().toISOString() }))) return { skipped: true };

  let asked = 0;
  // clients, from the quotes
  const { data: quotes } = await db.from('quotations').select('qn_number, created_at, client_id, clients(company_name, email, phone), custom_metadata->"Client Information"').eq('tenant_id', tenantId).neq('status', 'Lead').order('created_at', { ascending: false }).limit(2000);
  const byClient = new Map<string, { email: string; phone: string; n: number; last: string }>();
  for (const q of (quotes || []) as any[]) {
    const ci = q['Client Information'] || {};
    const c = Array.isArray(q.clients) ? q.clients[0] : q.clients;
    const nm = String(c?.company_name || ci.client_name || ci.company_name || '').trim();
    if (!nm) continue;
    const cur = byClient.get(nm) || { email: '', phone: '', n: 0, last: '' };
    cur.n += 1;
    cur.email ||= String(c?.email || ci.email || ci.email_id || '').trim();
    cur.phone ||= String(c?.phone || ci.phone || ci.mobile || '').trim();
    cur.last ||= String(q.qn_number || '');
    byClient.set(nm, cur);
  }
  const rec = await table(tenantId, 'Clients');
  const cols = rec.data.columns || [...TABLES.Clients];
  const rows = [...(rec.data.rows || [])];
  for (const [nm, c] of byClient) {
    const i = rows.findIndex((r) => String(r[0]).toLowerCase() === nm.toLowerCase());
    const cur = i >= 0 ? rows[i] : cols.map(() => '');
    const vals: Record<string, string> = { Client: nm, Email: c.email, Phone: c.phone, Quotes: String(c.n), 'Last quote': c.last };
    const next = cols.map((col, j) => (col === 'Updated' ? (i >= 0 && cols.every((cc, k) => cc === 'Updated' || (vals[cc] ?? cur[k]) === cur[k]) ? cur[j] : today()) : vals[col] || cur[j] || ''));
    if (i >= 0) rows[i] = next; else rows.push(next);
  }
  await replaceRec(tenantId, 'datasheet', rec.id, { ...rec.data, rows: rows.slice(-5000) }, rec.title);

  // the biggest client nobody has told it about
  const notes = new Map(rows.map((r) => [String(r[0]).toLowerCase(), r[cols.indexOf('Notes')] || '']));
  const top = [...byClient.entries()].sort((a, b) => b[1].n - a[1].n).find(([nm, c]) => c.n >= 2 && !notes.get(nm.toLowerCase()));
  if (top && await ask(tenantId, { about: 'client', subject: top[0], ask_to: null, options: [], free: true, question: `What should Bloomgard AI know about ${top[0]} (${top[1].n} quotes) when replying to them? For example what they buy, who to speak to, payment terms.` })) asked++;

  // products in the catalogue with no description, that nobody has explained
  const { data: entries } = await db.from('master_data_entries').select('id, key_name, ai_description').eq('tenant_id', tenantId).eq('tab_type', 'manual');
  const nameKey = (entries || []).find((e: any) => /name|product|item_desc|description/i.test(e.key_name) && !/code/i.test(e.key_name)) as any;
  if (nameKey) {
    const known = new Set((await rowsOf(tenantId, 'Products')).map((r) => r.Product.toLowerCase()));
    const { data: vals } = await db.from('master_data_values').select('value_text').eq('entry_id', nameKey.id).limit(500);
    const already = new Set((await listRecs<QuestionData>(tenantId, 'ai_question', { limit: 1000 })).filter((q) => q.data.about === 'product').map((q) => q.data.subject.toLowerCase()));
    for (const v of ((vals || []) as any[]).slice(0, 300)) {
      if (asked >= 3) break;
      const p = String(v.value_text || '').trim();
      if (!p || known.has(p.toLowerCase()) || already.has(p.toLowerCase())) continue;
      if (await ask(tenantId, { about: 'product', subject: p, ask_to: null, options: [], free: true, question: `What is ${p} used for? One line helps Bloomgard AI answer enquiries about it.` })) asked++;
      else break;   // the open questions are full
    }
  }
  return { asked };
}
