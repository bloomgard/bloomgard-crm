/**
 * The server's environment, checked when an instance starts (instrumentation.ts). Only names are
 * ever reported, never values. Nothing here stops the server: a deploy with a missing optional key
 * keeps working and says what is missing in the log, at error level for what matters.
 */

/** Without these the app does not work at all. */
export const REQUIRED = ['NEXT_PUBLIC_SUPABASE_URL', 'NEXT_PUBLIC_SUPABASE_ANON_KEY', 'SUPABASE_SERVICE_ROLE_KEY'];
/** Without these a part of it is off or weaker (secrets stored unsealed, no email, no scheduler check). */
export const IMPORTANT = ['CMA_SECRETS_KEY', 'RESEND_API_KEY', 'CRON_SECRET', 'RESEND_WEBHOOK_SECRET'];
/** Secret by nature: must never be given a NEXT_PUBLIC_ name, which ships it to every browser. */
const SECRET_NAME = /SECRET|SERVICE_ROLE|PRIVATE|PASSWORD|PASS$|API_KEY|TOKEN/i;

export type EnvReport = { missing: string[]; weak: string[]; exposed: string[]; ok: boolean };

const roleOfJwt = (jwt: string) => {
  try { return JSON.parse(Buffer.from(String(jwt).split('.')[1] || '', 'base64url').toString('utf8'))?.role || null; } catch { return null; }
};

export function checkEnv(env: Record<string, string | undefined> = process.env as any): EnvReport {
  const missing = [...REQUIRED, ...IMPORTANT].filter((k) => !String(env[k] || '').trim());
  const weak: string[] = [];
  if (env.CMA_SECRETS_KEY && env.CMA_SECRETS_KEY.length < 32) weak.push('CMA_SECRETS_KEY is shorter than 32 characters');
  if (env.CRON_SECRET && env.CRON_SECRET.length < 16) weak.push('CRON_SECRET is shorter than 16 characters');
  if (env.SUPABASE_SECRET_KEY && !env.SUPABASE_SECRET_KEY.startsWith('sb_secret_')) weak.push('SUPABASE_SECRET_KEY is not a Supabase secret key (sb_secret_...), so sign-ins are counted against the server\'s address');
  if (env.SECURITY_ALERT_WEBHOOK_URL && !env.SECURITY_ALERT_WEBHOOK_SECRET) weak.push('SECURITY_ALERT_WEBHOOK_URL is set without SECURITY_ALERT_WEBHOOK_SECRET, so alerts are not signed');
  if (env.NEXT_PUBLIC_SUPABASE_URL && !/^https:\/\//.test(env.NEXT_PUBLIC_SUPABASE_URL) && env.NODE_ENV === 'production') weak.push('NEXT_PUBLIC_SUPABASE_URL is not https');
  const exposed = Object.keys(env).filter((k) => k.startsWith('NEXT_PUBLIC_') && SECRET_NAME.test(k.replace(/^NEXT_PUBLIC_SUPABASE_ANON_KEY$/, '')));
  // the browser key must be the public (anon) key: the service key there would give every visitor the whole database
  if (env.NEXT_PUBLIC_SUPABASE_ANON_KEY && roleOfJwt(env.NEXT_PUBLIC_SUPABASE_ANON_KEY) === 'service_role') exposed.push('NEXT_PUBLIC_SUPABASE_ANON_KEY holds the service-role key');
  if (env.NEXT_PUBLIC_SUPABASE_ANON_KEY && env.SUPABASE_SERVICE_ROLE_KEY && env.NEXT_PUBLIC_SUPABASE_ANON_KEY === env.SUPABASE_SERVICE_ROLE_KEY) exposed.push('NEXT_PUBLIC_SUPABASE_ANON_KEY equals SUPABASE_SERVICE_ROLE_KEY');
  return { missing, weak, exposed, ok: !exposed.length && !missing.some((k) => REQUIRED.includes(k)) };
}

let reported = false;
export function reportEnv() {
  if (reported) return;
  reported = true;
  const r = checkEnv();
  const line = (level: string, what: string, list: string[]) => list.length && console[level === 'error' ? 'error' : 'warn'](JSON.stringify({ bg_security: 1, action: 'env.check', level, what, names: list }));
  line('error', 'exposed to browsers', r.exposed);
  line('error', 'required and missing', r.missing.filter((k) => REQUIRED.includes(k)));
  line(process.env.NODE_ENV === 'production' ? 'error' : 'warn', 'missing', r.missing.filter((k) => !REQUIRED.includes(k)));
  line('warn', 'weak', r.weak);
  return r;
}
