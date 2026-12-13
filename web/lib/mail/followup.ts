import { db, clientName, quoteValue } from '@/lib/agent/core';
import { createRec, listRecs, replaceRec } from '@/lib/platform/store';

/**
 * Follow-up drafts for quotes that have gone quiet, one set per quote and per person.
 *
 * Each draft is written from what this quote is actually about (client, contact, items, value,
 * stage, how long it has been quiet, the last messages), in the voice of the person sending it
 * (their reply library and style profile, lib/mail/style.ts), using facts from the workspace's
 * datasheets when they apply. The AI writes three different approaches and picks the one this
 * person is most likely to send without changes; the others stay one click away.
 *
 * Drafts are kept ('followup_draft' records) and reused until the quote or the person's style
 * changes, so opening the page again costs nothing.
 */

export type FollowUpOption = { label: string; text: string };
export type FollowUpDraft = { quote_id: string; user_email: string; fingerprint: string; options: FollowUpOption[]; best: number; reason: string; at: string };

const lc = (s: any) => String(s || '').trim().toLowerCase();
const daysSince = (d: any) => (d ? Math.max(0, Math.floor((Date.now() - new Date(d).getTime()) / 864e5)) : null);

async function loadQuote(tenantId: string, quoteId: string) {
  const { data } = await db.from('quotations')
    .select('id, qn_number, status, created_at, last_contact_date, date, created_by_email, subtotal, total_amount, clients(company_name, contact_person, email_id), quotation_items(item_name, item_code, quantity, uom, item_rate, item_br, display_order), info:custom_metadata->"Client Information", qd:custom_metadata->"Quote Details", conv:custom_metadata->agent_conversations')
    .eq('tenant_id', tenantId).eq('id', quoteId).maybeSingle();
  const q: any = data;
  if (!q) return q;
  // the website and the AI kept Client Information as a one-row list
  if (Array.isArray(q.info)) q.info = q.info[0] || {};
  q.quotation_items = [...(q.quotation_items || [])].sort((a: any, b: any) => (a.display_order ?? 0) - (b.display_order ?? 0));
  // quoteValue reads the form's own subtotal first, as the PDF does
  q.custom_metadata = { 'Quote Details': q.qd || {} };
  return q;
}

async function aiSettings(tenantId: string) {
  const { data } = await db.from('tenant_schemas').select('schema_config').eq('tenant_id', tenantId).maybeSingle();
  const cfg = (data?.schema_config || []).find((s: any) => s?.is_ai_settings) || {};
  return { tone: cfg.tone || 'Professional', englishLevel: cfg.englishLevel || 'Native', instructions: String(cfg.instructions || '').slice(0, 1500) };
}

/** What changes the right follow-up: the quote's state, its conversation, the week, and the writer's style. */
function fingerprintOf(q: any, styleVersion: string) {
  const conv = Array.isArray(q.conv) ? q.conv : [];
  const quiet = daysSince(q.last_contact_date || q.date || q.created_at) ?? 0;
  // what the quote says: an edited rate, quantity or total is a different follow-up, not the cached one
  const says = [q.qn_number, Math.round(quoteValue(q)), ...(q.quotation_items || []).map((i: any) => `${i.item_code || i.item_name}:${i.quantity}:${i.item_rate}`)].join(',');
  return [q.status, q.last_contact_date || '', conv.length, Math.floor(quiet / 7), styleVersion, says].join('|');
}

function brief(q: any) {
  const items = (q.quotation_items || []).slice(0, 12).map((i: any) => `${i.quantity ?? ''} ${i.uom || ''} ${i.item_name || i.item_code}${i.item_rate ? ` @ ₹${i.item_rate}` : ''}`.trim());
  const conv = (Array.isArray(q.conv) ? q.conv : []).slice(-6)
    .map((m: any) => `${m.role === 'client' ? 'Client' : 'Us'} (${String(m.timestamp || '').slice(0, 10)}): ${String(m.content || '').replace(/\s+/g, ' ').slice(0, 500)}`);
  const value = quoteValue(q) || Number(q.total_amount || q.subtotal) || 0;
  const quiet = daysSince(q.last_contact_date || q.date || q.created_at);
  const contact = q.clients?.contact_person || q.info?.contact_person || '';
  return {
    contact,
    text: [
      `Quote ${q.qn_number} for ${clientName(q) || q.info?.client_name || q.info?.company_name || 'the client'}${contact ? ` (contact: ${contact})` : ''}`,
      `Stage: ${q.status || 'unknown'} · value ${value ? `₹${Math.round(value).toLocaleString('en-IN')}` : 'not set'} · quiet for ${quiet ?? '?'} days`,
      `Items: ${items.join('; ') || 'none listed'}`,
      conv.length ? `Conversation so far (oldest first):\n${conv.join('\n')}` : 'No messages exchanged on this quote yet.',
    ].join('\n'),
  };
}

const parse = (s: string) => {
  const t = String(s || '').trim().replace(/^```(?:json)?\s*/i, '').replace(/\s*```$/, '');
  const a = t.indexOf('{'); const b = t.lastIndexOf('}');
  return JSON.parse(a >= 0 && b > a ? t.slice(a, b + 1) : t);
};

/** Write the three drafts for one quote. */
async function write(tenantId: string, q: any, who: { email: string; name: string; signOff: string; company: string }, style: string) {
  const { FAST_MODEL } = await import('@/lib/ai/models');
  const { aiComplete } = await import('@/lib/ai/client');
  const { sheetsFor } = await import('@/lib/datasheets');
  const b = brief(q);
  const [settings, sheets] = await Promise.all([aiSettings(tenantId), sheetsFor(tenantId, b.text, 2500).catch(() => '')]);

  const system = `You write follow-up emails for ${who.name || who.email} at ${who.company}, to a client who has gone quiet on a quotation. Write as that person; never mention AI.

${style || `No writing samples yet. Workspace tone: ${settings.tone}; English level: ${settings.englishLevel}.`}
${settings.instructions ? `\nWORKSPACE INSTRUCTIONS\n${settings.instructions}\n` : ''}${sheets ? `\n${sheets}\n` : ''}
RULES
- Every draft must be specific to THIS quote: name what was quoted, and pick up where the conversation left off (an open question, a pending decision, a delivery date, a sample). Never a generic "just following up".
- Facts only from the quote, the conversation and the datasheets. Never invent prices, discounts, stock, dates or promises.
- Greet the contact by name when known. Short: 2 to 5 sentences. End with this sign-off exactly:
${who.signOff || who.name || ''}
- Write three DIFFERENT approaches, e.g. a friendly check-in on the open point, a helpful nudge that adds something useful from the datasheets or the items, and a direct question that makes replying easy. Choose the angles that suit this quote.
- Then pick "best": the draft this person is most likely to send without changing a word, judged from how they write and what they change in AI drafts.
Answer with JSON only: {"options":[{"label":"2-4 words","text":"the email body"}],"best":0,"reason":"one short sentence"}`;

  const { text } = await aiComplete({ model: FAST_MODEL, system, prompt: b.text, maxTokens: 1400, signal: AbortSignal.timeout(45_000) });
  const out = parse(text);
  const options: FollowUpOption[] = (Array.isArray(out.options) ? out.options : [])
    .map((o: any) => ({ label: String(o?.label || 'Draft').slice(0, 40), text: String(o?.text || '').trim().slice(0, 4000) }))
    .filter((o: FollowUpOption) => o.text.length > 20).slice(0, 3);
  if (!options.length) throw new Error('The AI did not return a draft.');
  const best = Math.min(Math.max(0, Number(out.best) || 0), options.length - 1);
  return { options, best, reason: String(out.reason || '').slice(0, 200) };
}

/**
 * Drafts for these quotes, written by (and for) this person. Kept drafts are reused while nothing
 * relevant has changed; `refresh` writes a new set for that one quote.
 */
export async function followUpDrafts(ctx: { tenantId: string; email: string; userId: string; tenant: any }, quoteIds: string[], refresh?: string | null) {
  const ids = [...new Set(quoteIds.filter((id) => /^[0-9a-f-]{36}$/i.test(String(id))))].slice(0, 12);
  if (!ids.length) return { drafts: {} as Record<string, FollowUpDraft>, written: 0 };
  const { resolveAgentIdentity } = await import('@/lib/ai-reply');
  const { writingStyle, styleProfile } = await import('@/lib/mail/style');
  const identity = await resolveAgentIdentity(ctx.userId, ctx.tenant, ctx.email);
  const profile = await styleProfile(ctx.tenantId, ctx.email, identity.name).catch(() => null);
  const styleVersion = `${profile?.profile?.based_on || 0}:${profile?.profile?.updated_at || ''}:${profile?.profile?.disabled ? 'off' : 'on'}`;
  const style = await writingStyle(ctx.tenantId, ctx.email, identity.name).catch(() => '');
  const kept = await listRecs<FollowUpDraft>(ctx.tenantId, 'followup_draft', { match: { user_email: lc(ctx.email) }, limit: 500 });
  const byQuote = new Map(kept.map((r) => [r.data.quote_id, r]));

  const drafts: Record<string, FollowUpDraft> = {};
  let written = 0;
  const queue = [...ids];
  const worker = async () => {
    for (let id = queue.shift(); id; id = queue.shift()) {
      const q = await loadQuote(ctx.tenantId, id);
      if (!q) continue;
      const fp = fingerprintOf(q, styleVersion);
      const rec = byQuote.get(id);
      if (rec && rec.data.fingerprint === fp && refresh !== id) { drafts[id] = rec.data; continue; }
      try {
        const made = await write(ctx.tenantId, q, { email: ctx.email, name: identity.name, signOff: identity.signOff, company: ctx.tenant?.company_name || '' }, style);
        const data: FollowUpDraft = { quote_id: id, user_email: lc(ctx.email), fingerprint: fp, ...made, at: new Date().toISOString() };
        if (rec) await replaceRec(ctx.tenantId, 'followup_draft', rec.id, data, q.qn_number);
        else await createRec(ctx.tenantId, 'followup_draft', q.qn_number || 'follow-up', data);
        drafts[id] = data; written++;
      } catch (e: any) {
        if (rec) drafts[id] = rec.data;     // an older draft beats none
        console.warn('[followup] could not draft', q.qn_number, e?.message);
      }
    }
  };
  await Promise.all([worker(), worker(), worker()]);
  return { drafts, written };
}
