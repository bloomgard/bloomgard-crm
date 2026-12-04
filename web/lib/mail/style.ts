import { db } from '@/lib/agent/core';
import { createRec, deleteRec, getRec, listRecs, replaceRec } from '@/lib/platform/store';
import type { OutboundData } from './store';

/**
 * The reply library: every reply a person sends, kept per person, so Bloomgard AI writes the way
 * they do.
 *
 *  - Sent mail ('outbound_email' records). A reply they wrote themselves is a sample of their
 *    writing. A reply that started as an AI draft and was changed is a correction: the pair
 *    (what the AI wrote → what they sent) shows what they prefer. An AI draft sent unchanged
 *    teaches nothing and is left out, or the AI would only learn its own voice.
 *  - Earlier replies ('reply_example' records), imported once from the conversation history on
 *    their quotes, for people who replied before sent mail was kept.
 *  - A style profile ('style_profile' record): a short description of how they write, made by
 *    the AI from the above and refreshed as they send more. Each person can turn learning off,
 *    or make the AI forget a reply.
 */

type ExampleData = { sent_by: string; text: string; at: string; qn?: string | null; subject?: string; origin: 'history'; excluded?: boolean };
type ProfileData = { user_email: string; summary: string; based_on: number; disabled?: boolean; updated_at?: string };

const HUMAN_SOURCES = new Set(['inbox', 'compose', 'quote', 'followup']);
const lc = (s: any) => String(s || '').trim().toLowerCase();

/** Drop the quoted thread under a reply ("On … wrote:", "> …"). */
export function ownWords(text: string) {
  const lines = String(text || '').replace(/\r/g, '').split('\n');
  const cut = lines.findIndex((l) => /^\s*>/.test(l) || /^on .{6,120} wrote:\s*$/i.test(l.trim()) || /^-{2,}\s*original message/i.test(l.trim()) || /^from: .+@/i.test(l.trim()));
  return (cut > 0 ? lines.slice(0, cut) : lines).join('\n').replace(/\n{3,}/g, '\n\n').trim();
}
const clip = (t: string, n = 700) => (t.length > n ? `${t.slice(0, n)}…` : t);

/** Replies people wrote before sent mail was kept: once per workspace, from their quotes' conversations. */
async function importHistory(tenantId: string) {
  const marker = await listRecs<any>(tenantId, 'reply_example', { match: { origin: 'marker' }, limit: 1 });
  if (marker.length) return;
  await createRec(tenantId, 'reply_example', 'imported', { origin: 'marker', at: new Date().toISOString() });
  const sent = await listRecs<OutboundData>(tenantId, 'outbound_email', { limit: 1, newestFirst: false });
  const keptSince = sent[0]?.created_at || new Date().toISOString();
  const { data: quotes } = await db.from('quotations').select('qn_number, created_by_email, conv:custom_metadata->agent_conversations')
    .eq('tenant_id', tenantId).not('created_by_email', 'is', null).order('created_at', { ascending: false }).limit(300);
  const rows: ExampleData[] = [];
  for (const q of quotes || []) {
    for (const m of (Array.isArray((q as any).conv) ? (q as any).conv : [])) {
      const text = ownWords(String(m?.content || ''));
      if (m?.role !== 'agent' || text.length < 40 || !m.timestamp || m.timestamp >= keptSince) continue;
      rows.push({ sent_by: lc((q as any).created_by_email), text: text.slice(0, 4000), at: m.timestamp, qn: (q as any).qn_number, origin: 'history' });
    }
  }
  rows.sort((a, b) => b.at.localeCompare(a.at));
  for (const r of rows.slice(0, 200)) await createRec(tenantId, 'reply_example', r.qn || 'reply', r);
}

export type LibraryEntry = { id: string; at: string; subject: string; kind: 'written' | 'edited' | 'history'; text: string; draft?: string; excluded: boolean };

/** One person's reply library, newest first. */
export async function replyLibrary(tenantId: string, email: string | null | undefined): Promise<LibraryEntry[]> {
  const who = lc(email);
  if (!who) return [];
  await importHistory(tenantId).catch(() => {});
  const [sent, history] = await Promise.all([
    listRecs<OutboundData>(tenantId, 'outbound_email', { limit: 500 }),
    listRecs<ExampleData>(tenantId, 'reply_example', { match: { sent_by: who }, limit: 200 }),
  ]);
  const out: LibraryEntry[] = [];
  for (const r of sent) {
    const d = r.data;
    if (lc(d.sent_by) !== who || !HUMAN_SOURCES.has(d.source) || d.ai_drafted) continue;
    const text = ownWords(d.text);
    if (text.length < 20) continue;
    out.push({ id: r.id, at: r.created_at, subject: d.subject || '', kind: d.edited ? 'edited' : 'written', text, draft: d.edited ? ownWords(d.draft_text || '') : undefined, excluded: !!d.excluded });
  }
  for (const r of history) {
    if (r.data.origin !== 'history') continue;
    out.push({ id: r.id, at: r.data.at, subject: r.data.qn ? `Reply on ${r.data.qn}` : 'Earlier reply', kind: 'history', text: r.data.text, excluded: !!r.data.excluded });
  }
  return out.sort((a, b) => String(b.at).localeCompare(String(a.at)));
}

async function profileRec(tenantId: string, email: string) {
  const [r] = await listRecs<ProfileData>(tenantId, 'style_profile', { match: { user_email: lc(email) }, limit: 1 });
  return r || null;
}

/** Ask the AI to describe how this person writes, from their library. */
async function summarise(entries: LibraryEntry[], name: string) {
  const key = process.env.OPENROUTER_API_KEY;
  if (!key) return '';
  const { FAST_MODEL } = await import('@/lib/ai/models');
  const own = entries.filter((e) => e.kind !== 'edited').slice(0, 12).map((e, i) => `--- reply ${i + 1} ---\n${clip(e.text, 900)}`);
  const pairs = entries.filter((e) => e.kind === 'edited' && e.draft).slice(0, 6).map((e, i) => `--- change ${i + 1} ---\nAI draft:\n${clip(e.draft!, 600)}\nWhat ${name} sent instead:\n${clip(e.text, 600)}`);
  const prompt = `Below are emails ${name} wrote to clients, and AI drafts they changed before sending. Describe how ${name} writes, as 5 to 8 short bullet points another writer could follow: greeting, length, tone and formality, how they structure a reply, words and phrases they use, how they sign off, and what they consistently change in AI drafts. Describe style only; never repeat facts, prices or names from the emails. Plain text bullets starting with "- ", nothing else.

${own.join('\n')}
${pairs.length ? `\nAI DRAFTS THEY CHANGED\n${pairs.join('\n')}` : ''}`;
  try {
    const res = await fetch('https://openrouter.ai/api/v1/chat/completions', {
      method: 'POST',
      headers: { Authorization: `Bearer ${key}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({ model: FAST_MODEL, max_tokens: 500, temperature: 0.2, messages: [{ role: 'user', content: prompt }] }),
      signal: AbortSignal.timeout(15_000),
    });
    if (!res.ok) return '';
    const out = await res.json();
    return String(out?.choices?.[0]?.message?.content || '').trim().slice(0, 2000);
  } catch { return ''; }
}

/** The style profile, made or refreshed when the library has grown or it is a week old. */
export async function styleProfile(tenantId: string, email: string, name?: string | null, force = false) {
  const lib = (await replyLibrary(tenantId, email)).filter((e) => !e.excluded);
  const cur = await profileRec(tenantId, email);
  if (cur?.data.disabled) return { profile: cur.data, library: lib };
  const stale = !cur || force || lib.length >= (cur.data.based_on || 0) + 3 || Date.now() - new Date(cur.data.updated_at || 0).getTime() > 7 * 864e5;
  if (lib.length >= 3 && stale) {
    const summary = await summarise(lib, name || email);
    if (summary) {
      const data: ProfileData = { user_email: lc(email), summary, based_on: lib.length, updated_at: new Date().toISOString() };
      if (cur) await replaceRec(tenantId, 'style_profile', cur.id, data, lc(email));
      else await createRec(tenantId, 'style_profile', lc(email), data);
      return { profile: data, library: lib };
    }
  }
  return { profile: cur?.data || null, library: lib };
}

const cache = new Map<string, { at: number; text: string }>();

/**
 * A block for any drafting prompt: how this person writes (their profile), a few of their own
 * replies, and what they changed in recent AI drafts. Empty when they have turned learning off or
 * have not replied enough yet; the workspace's tone from AI Settings applies then.
 */
export async function writingStyle(tenantId: string, email: string | null | undefined, name?: string | null) {
  if (!email) return '';
  const key = `${tenantId}|${lc(email)}`;
  const hit = cache.get(key);
  if (hit && Date.now() - hit.at < 10 * 60 * 1000) return hit.text;
  let text = '';
  try {
    const { profile, library } = await styleProfile(tenantId, email, name);
    if (!profile?.disabled && library.length >= 2) {
      const own = library.filter((e) => e.kind === 'written').slice(0, 3);
      const fill = own.length < 3 ? library.filter((e) => e.kind === 'history').slice(0, 3 - own.length) : [];
      const pairs = library.filter((e) => e.kind === 'edited' && e.draft).slice(0, 3);
      const who = String(name || email).toUpperCase();
      text = [
        `HOW ${who} WRITES (learned from replies they sent; follow it for voice only, never copy facts, prices, names or promises from the examples)`,
        profile?.summary ? profile.summary : '',
        ...[...own, ...fill].map((e, i) => `--- their reply ${i + 1} ---\n${clip(e.text)}`),
        ...pairs.map((e, i) => `--- an AI draft they changed (${i + 1}) ---\nAI wrote:\n${clip(e.draft!, 500)}\nThey sent:\n${clip(e.text, 500)}`),
        '--- end ---',
      ].filter(Boolean).join('\n');
    }
  } catch { /* no samples: the default tone applies */ }
  cache.set(key, { at: Date.now(), text });
  return text;
}

/** The person's own controls: learning on or off, forget one reply, refresh the profile. */
export async function setLearning(tenantId: string, email: string, enabled: boolean) {
  const cur = await profileRec(tenantId, email);
  const data: ProfileData = { ...(cur?.data || { user_email: lc(email), summary: '', based_on: 0 }), disabled: !enabled, updated_at: new Date().toISOString() };
  if (cur) await replaceRec(tenantId, 'style_profile', cur.id, data, lc(email)); else await createRec(tenantId, 'style_profile', lc(email), data);
  cache.delete(`${tenantId}|${lc(email)}`);
}

export async function forgetReply(tenantId: string, email: string, id: string) {
  const sent = await getRec<OutboundData>(tenantId, 'outbound_email', id);
  if (sent) {
    if (lc(sent.data.sent_by) !== lc(email)) throw new Error('You can only remove your own replies.');
    await replaceRec(tenantId, 'outbound_email', id, { ...sent.data, excluded: true }, sent.title);
  } else {
    const ex = await getRec<ExampleData>(tenantId, 'reply_example', id);
    if (!ex || lc(ex.data.sent_by) !== lc(email)) throw new Error('No such reply of yours.');
    await deleteRec(tenantId, 'reply_example', id);
  }
  cache.delete(`${tenantId}|${lc(email)}`);
}

export const clearStyleCache = (tenantId: string, email: string) => cache.delete(`${tenantId}|${lc(email)}`);
