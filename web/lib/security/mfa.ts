import { db } from '@/lib/agent/core';

/**
 * Two-step sign-in (TOTP: an authenticator app's six-digit code), on Supabase's own MFA. Codes are
 * checked through the server rather than straight from the browser, so wrong codes are counted per
 * person (5 in 15 minutes locks code entry for 15 minutes) and every outcome is in the security log.
 * The server calls Supabase's auth API with the person's own session; it never sees their secret.
 */

export const MFA_POLICY = { windowMs: 15 * 60_000, lockAfter: 5, lockMs: 15 * 60_000 };
export const MFA_POLICIES = ['none', 'managers', 'everyone'] as const;
export type MfaPolicy = typeof MFA_POLICIES[number];

const AUTH = () => `${process.env.NEXT_PUBLIC_SUPABASE_URL}/auth/v1`;
const headers = (token: string) => ({
  apikey: process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY || '',
  Authorization: `Bearer ${token}`,
  'Content-Type': 'application/json',
});

async function call(token: string, path: string, init: { method: string; body?: any }) {
  const res = await fetch(`${AUTH()}${path}`, { method: init.method, headers: headers(token), body: init.body ? JSON.stringify(init.body) : undefined, cache: 'no-store' });
  const out = await res.json().catch(() => ({}));
  if (!res.ok) {
    const err: any = new Error(out?.msg || out?.message || out?.error_description || `Supabase refused (${res.status})`);
    err.status = res.status; err.code = out?.error_code || out?.code;
    throw err;
  }
  return out;
}

/** Check a code for one of the caller's factors; on success Supabase returns a session at aal2. */
export async function verifyCode(token: string, factorId: string, code: string) {
  const challenge = await call(token, `/factors/${encodeURIComponent(factorId)}/challenge`, { method: 'POST', body: {} });
  return call(token, `/factors/${encodeURIComponent(factorId)}/verify`, { method: 'POST', body: { challenge_id: challenge.id, code } });
}

export async function removeOwnFactor(token: string, factorId: string) {
  return call(token, `/factors/${encodeURIComponent(factorId)}`, { method: 'DELETE' });
}

/** An admin clears a teammate's factors (a lost phone). Their sessions end too. */
export async function removeAllFactors(userId: string) {
  const { data, error } = await (db.auth.admin.mfa as any).listFactors({ userId });
  if (error) throw new Error(error.message);
  const factors = data?.factors || [];
  for (const f of factors) {
    const { error: e } = await (db.auth.admin.mfa as any).deleteFactor({ id: f.id, userId });
    if (e) throw new Error(e.message);
  }
  return factors.length;
}

/** Wrong codes per person, in their auth_guard record next to the password counts. */
export function mfaAssess(state: { mfa_fails?: number[]; mfa_locked_until?: string | null }, now: number) {
  const lockedUntil = Date.parse(state.mfa_locked_until || '') || 0;
  if (lockedUntil > now) return { ok: false as const, retryAfterMs: lockedUntil - now };
  return { ok: true as const };
}

export function mfaAfterFailure(state: { mfa_fails?: number[]; mfa_locked_until?: string | null }, now: number) {
  const fails = [...(state.mfa_fails || []).filter((t) => now - t < MFA_POLICY.windowMs), now].slice(-20);
  const lockedNow = fails.length >= MFA_POLICY.lockAfter;
  return { mfa_fails: lockedNow ? [] : fails, mfa_locked_until: lockedNow ? new Date(now + MFA_POLICY.lockMs).toISOString() : state.mfa_locked_until || null, lockedNow, fails: fails.length };
}
