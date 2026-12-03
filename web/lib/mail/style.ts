import { listRecs } from '@/lib/platform/store';
import type { OutboundData } from './store';

/**
 * How a person writes, learned from emails they actually wrote: their recent sent mail, with
 * anything the AI wrote and they sent unchanged left out (that would teach the AI its own voice).
 * Each person's style is their own; drafts made for them use theirs.
 */

const HUMAN_SOURCES = new Set(['inbox', 'compose', 'quote', 'followup']);
const cache = new Map<string, { at: number; text: string }>();

/** Drop the quoted thread under a reply ("On … wrote:", "> …") and the bulky bits. */
function ownWords(text: string) {
  const lines = String(text || '').replace(/\r/g, '').split('\n');
  const cut = lines.findIndex((l) => /^\s*>/.test(l) || /^on .{6,120} wrote:\s*$/i.test(l.trim()) || /^-{2,}\s*original message/i.test(l.trim()) || /^from: .+@/i.test(l.trim()));
  return (cut > 0 ? lines.slice(0, cut) : lines).join('\n').replace(/\n{3,}/g, '\n\n').trim();
}

export async function writingSamples(tenantId: string, email: string | null | undefined, max = 5) {
  const who = String(email || '').trim().toLowerCase();
  if (!who) return [] as string[];
  const rows = await listRecs<OutboundData>(tenantId, 'outbound_email', { limit: 300 });
  return rows
    .filter((r) => String(r.data.sent_by || '').toLowerCase() === who && !r.data.ai_drafted && HUMAN_SOURCES.has(r.data.source))
    .map((r) => ownWords(r.data.text))
    .filter((t) => t.length >= 40)
    .slice(0, max)
    .map((t) => (t.length > 700 ? `${t.slice(0, 700)}…` : t));
}

/**
 * A block for a drafting prompt: "write the way this person writes", with their own emails as
 * examples. Empty until they have sent a few, so a new user gets the workspace's default tone.
 */
export async function writingStyle(tenantId: string, email: string | null | undefined, name?: string | null) {
  const key = `${tenantId}|${String(email || '').toLowerCase()}`;
  const hit = cache.get(key);
  if (hit && Date.now() - hit.at < 10 * 60 * 1000) return hit.text;
  let text = '';
  try {
    const samples = await writingSamples(tenantId, email);
    if (samples.length >= 2) {
      text = `HOW ${String(name || email).toUpperCase()} WRITES
These are emails they wrote themselves. Write as they would: match their greeting, length, warmth or brevity, sentence style, the words they favour, and how they sign off. Use them for voice only: never copy facts, prices, names or promises from them.
${samples.map((t, i) => `--- example ${i + 1} ---\n${t}`).join('\n')}
--- end of examples ---`;
    }
  } catch { /* no samples: the default tone applies */ }
  cache.set(key, { at: Date.now(), text });
  return text;
}
