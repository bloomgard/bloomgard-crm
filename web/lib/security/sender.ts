import { db } from '@/lib/agent/core';
import { domainOfEmail, isFreeEmailDomain } from '@/lib/emailDomain';

/**
 * Which From address a workspace may send as. Every workspace's domain is registered in the same
 * Resend account, so Resend would accept any of them from anyone: the check has to be ours. A
 * workspace may send from its own sender address, from any address on its own verified domain, or
 * from Bloomgard's default. Anything else (another company's domain, a made-up address) is replaced
 * by the workspace's own sender, and the attempt is recorded in the security log.
 */
export const DEFAULT_SENDER = 'support@bloomgard.co';

const clean = (e: unknown) => String(e || '').trim().toLowerCase().replace(/^.*<([^>]+)>\s*$/, '$1');

export async function senderRules(tenantId: string) {
  const { data: t } = await db.from('tenants').select('custom_email_sender, features_jsonb').eq('id', tenantId).maybeSingle();
  const own = clean(t?.custom_email_sender);
  const dom = (t?.features_jsonb as any)?.email_domain;
  const domain = dom?.name && String(dom.status || '').toLowerCase() === 'verified' ? String(dom.name).toLowerCase() : '';
  return { own, domain };
}

export function senderAllowed(requested: string, rules: { own: string; domain: string }) {
  const e = clean(requested);
  if (!e) return true;
  if (!/^[^\s@<>"']+@[^\s@<>"']+\.[^\s@<>"']+$/.test(e)) return false;
  if (e === DEFAULT_SENDER || (rules.own && e === rules.own)) return true;
  const d = domainOfEmail(e);
  if (rules.domain && d === rules.domain) return true;
  if (rules.own && d === domainOfEmail(rules.own) && d !== 'bloomgard.co' && !isFreeEmailDomain(d)) return true;
  return false;
}

/**
 * The address to send from: the one asked for if this workspace may use it; none asked for, its own.
 * One it may not use is refused (and logged), never quietly swapped: mail is not sent under an
 * address the person did not choose. `message` says why, for the person sending.
 */
export async function permittedSender(tenantId: string, requested: string | null | undefined, o: {
  request?: Request; actor?: { id?: string | null; email?: string | null; role?: string | null } | null;
} = {}): Promise<{ email: string; refused: boolean; message?: string }> {
  const rules = await senderRules(tenantId);
  const fallback = rules.own || DEFAULT_SENDER;
  const want = clean(requested);
  if (!want) return { email: fallback, refused: false };
  if (senderAllowed(want, rules)) return { email: want, refused: false };
  const { audit } = await import('./audit');
  await audit({
    tenantId, action: 'email.sender_refused', outcome: 'denied', severity: 'high', request: o.request, actor: o.actor || null,
    detail: { requested: want.slice(0, 200), workspace_sender: fallback },
  });
  return {
    email: fallback, refused: true,
    message: `${want.slice(0, 200)} is not a verified sender for this workspace, so nothing was sent. Verify its domain in Settings → Email Settings, or send as ${fallback}.`,
  };
}
