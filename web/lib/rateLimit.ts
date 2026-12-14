/**
 * Request limits, counted per caller over a sliding window. Kept in memory on each server instance:
 * a first line of defence against floods, guessing and runaway AI spend, not an exact quota (each
 * instance counts on its own). Used by proxy.ts for every API route and directly by routes that
 * need a finer key.
 */
const buckets = new Map<string, number[]>();

/** Record one request under `key`; false when it is over `limit` in the last `windowMs`. */
export function hit(key: string, limit: number, windowMs: number, now = Date.now()) {
  const recent = (buckets.get(key) || []).filter((t) => now - t < windowMs);
  if (recent.length >= limit) { buckets.set(key, recent); return false; }
  recent.push(now);
  buckets.set(key, recent);
  if (buckets.size > 20_000) for (const k of [...buckets.keys()].slice(0, 10_000)) buckets.delete(k);
  return true;
}

/** AI work started by one person: 20 a minute. */
export const aiAllowed = (who: string) => hit(`ai-user:${who}`, 20, 60_000);

/** The rules proxy.ts applies, most specific first. */
export const RULES: Array<{ name: string; match: RegExp; limit: number; windowMs: number; perSession?: number }> = [
  // limit: per IP (an office shares one). perSession: also per signed-in person.
  // signing in: per address, on top of the per-account counts in lib/security/loginGuard.ts (an office shares one address)
  { name: 'login', match: /^\/api\/auth\/login(\/|$)/, limit: 60, windowMs: 10 * 60_000 },
  // two-step codes and sign-out-everywhere: per address and per session
  { name: 'mfa', match: /^\/api\/auth\/(mfa|sessions)(\/|$)/, limit: 120, windowMs: 10 * 60_000, perSession: 20 },
  // sign-up, password resets and new users: guessing and abuse
  { name: 'auth', match: /^\/api\/(signup|reset-password|create-user)(\/|$)/, limit: 20, windowMs: 10 * 60_000 },
  // anything that asks the AI: cost
  { name: 'ai', match: /^\/api\/(agent\/chat|ask-ai|ai-auto-reply|ai\/|trigger-agent|agent-coordinator|workflows\/from-text|master-data\/ai-map|followups\/drafts)(\/|$)/, limit: 60, windowMs: 60_000, perSession: 30 },
  // Plugins (BeC-P and any other company's) call from shared cloud addresses for every shop and every
  // signed-in person: a wider allowance per address, and per person for sign-in checks. The routes
  // also limit each key on their own, and its keys are far too long to guess.
  { name: 'integration', match: /^\/api\/public\/(integration|plugin|quotes|automations)(\/|$)/, limit: 1200, windowMs: 60_000, perSession: 120 },
  // links and tokens anyone can try
  { name: 'public', match: /^\/api\/public\//, limit: 60, windowMs: 60_000 },
  // email webhooks come from Resend in bursts
  { name: 'webhook', match: /^\/api\/inbound-email(\/|$)/, limit: 300, windowMs: 60_000 },
  // everything else
  { name: 'api', match: /^\/api\//, limit: 600, windowMs: 60_000 },
];

export const ruleFor = (path: string) => RULES.find((r) => r.match.test(path)) || null;

/** The caller's IP, as Vercel reports it. Always counted: a made-up token must not buy a fresh allowance. */
export const ipOf = (headers: Headers) => (headers.get('x-real-ip') || headers.get('x-forwarded-for') || '').split(',')[0].trim() || 'unknown';

/** The caller's session, when they send one: the JWT signature, unique per session. */
export const sessionOf = (headers: Headers) => {
  const auth = (headers.get('authorization') || '').replace(/^Bearer\s+/i, '').trim();
  return auth.length > 40 ? auth.slice(-32) : null;
};

/**
 * The largest request body each route takes. Sign-in and sign-up are tiny; quotes, mail and uploads
 * carry files inline (Vercel's own cap is 4.5 MB, a local server buffers up to 10 MB).
 */
export const BODY_LIMITS: Array<{ match: RegExp; max: number }> = [
  { match: /^\/api\/(auth|signup|reset-password|create-user)(\/|$)/, max: 16 * 1024 },
  { match: /^\/api\/security(\/|$)/, max: 16 * 1024 },
  { match: /^\/api\//, max: 10 * 1024 * 1024 },
];
export const maxBodyFor = (path: string) => (BODY_LIMITS.find((b) => b.match.test(path))?.max ?? 10 * 1024 * 1024);

/** A list size from a request, kept between 1 and `max`. */
export const clampLimit = (raw: unknown, fallback: number, max: number) => {
  const n = Math.floor(Number(raw));
  return Number.isFinite(n) && n > 0 ? Math.min(n, max) : fallback;
};
