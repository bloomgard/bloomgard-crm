import crypto from 'crypto';
import { db } from '@/lib/agent/core';
import { createRec, deleteRec, listRecs, replaceRec } from '@/lib/platform/store';
import { likeExact } from '@/lib/sql';

/**
 * Wrong-password protection for one account, kept across server instances in the workspace's store
 * (master_data, kind auth_guard, one record per person):
 *  - after 3 wrong passwords in 30 minutes, each further try waits 1, 2, 4 … seconds (up to a minute)
 *    after the last wrong one;
 *  - after 10, the account is locked for 15 minutes, except on devices it has signed in from before,
 *    so someone who knows a colleague's email cannot keep them out; after 30 those are locked out too
 *    (a shared office computer is a known device, and must not be a way to keep guessing);
 *  - the waiting between tries applies on every device;
 *  - a right password clears the count.
 * Devices are a random id the browser keeps (never the raw id: a keyed hash of it), so a sign-in
 * from a new one can be flagged.
 */

export const LOGIN_POLICY = { windowMs: 30 * 60_000, delayAfter: 3, lockAfter: 10, hardLockAfter: 30, lockMs: 15 * 60_000, maxDelayMs: 60_000, devices: 10 };

export type Device = { h: string; ua: string; ip: string; first: string; last: string };
export type GuardState = { user_id: string; fails: number[]; locked_until: string | null; devices: Device[]; mfa_fails?: number[]; mfa_locked_until?: string | null };
export const emptyGuard = (userId: string): GuardState => ({ user_id: userId, fails: [], locked_until: null, devices: [] });

const recent = (s: GuardState, now: number) => (s.fails || []).filter((t) => now - t < LOGIN_POLICY.windowMs);

/** May this try go ahead? */
export function assess(s: GuardState, now: number, deviceHash: string | null):
  { ok: true } | { ok: false; reason: 'locked' | 'slow_down'; retryAfterMs: number } {
  const known = !!deviceHash && (s.devices || []).some((d) => d.h === deviceHash);
  const lockedUntil = Date.parse(s.locked_until || '') || 0;
  const fails = recent(s, now);
  if (lockedUntil > now && (!known || fails.length >= LOGIN_POLICY.hardLockAfter)) return { ok: false, reason: 'locked', retryAfterMs: lockedUntil - now };
  if (fails.length >= LOGIN_POLICY.delayAfter) {
    const wait = Math.min(1000 * 2 ** (fails.length - LOGIN_POLICY.delayAfter), LOGIN_POLICY.maxDelayMs);
    const since = now - Math.max(...fails);
    if (since < wait) return { ok: false, reason: 'slow_down', retryAfterMs: wait - since };
  }
  return { ok: true };
}

export function afterFailure(s: GuardState, now: number): { state: GuardState; lockedNow: boolean; fails: number } {
  const fails = [...recent(s, now), now].slice(-50);
  const alreadyLocked = (Date.parse(s.locked_until || '') || 0) > now;
  const lockedNow = (!alreadyLocked && fails.length >= LOGIN_POLICY.lockAfter) || fails.length === LOGIN_POLICY.hardLockAfter;
  return {
    state: { ...s, fails, locked_until: lockedNow ? new Date(now + LOGIN_POLICY.lockMs).toISOString() : s.locked_until },
    lockedNow, fails: fails.length,
  };
}

export function afterSuccess(s: GuardState, now: number, device: { h: string; ua: string; ip: string } | null):
  { state: GuardState; newDevice: boolean; firstDevice: boolean } {
  const at = new Date(now).toISOString();
  const devices = [...(s.devices || [])];
  let newDevice = false;
  const firstDevice = devices.length === 0;
  if (device?.h) {
    const i = devices.findIndex((d) => d.h === device.h);
    if (i >= 0) devices[i] = { ...devices[i], ua: device.ua, ip: device.ip, last: at };
    else { newDevice = true; devices.push({ ...device, first: at, last: at }); }
  }
  devices.sort((a, b) => b.last.localeCompare(a.last));
  return { state: { ...s, fails: [], locked_until: null, devices: devices.slice(0, LOGIN_POLICY.devices) }, newDevice: newDevice && !firstDevice, firstDevice };
}

/** A device id the browser sent, as stored: keyed, so the stored value cannot be replayed as an id. */
export function deviceHash(raw: unknown): string | null {
  const id = String(raw || '');
  if (!/^[A-Za-z0-9_-]{16,128}$/.test(id)) return null;
  const salt = process.env.CMA_SECRETS_KEY || process.env.SUPABASE_SERVICE_ROLE_KEY || '';
  return crypto.createHmac('sha256', `bloomgard device\0${salt}`).update(id).digest('hex').slice(0, 32);
}

/** A stable, non-reversible tag for an email address (for counting accounts without storing them). */
export const accountTag = (email: string) =>
  crypto.createHmac('sha256', `bloomgard account\0${process.env.SUPABASE_SERVICE_ROLE_KEY || ''}`).update(String(email).trim().toLowerCase()).digest('hex').slice(0, 16);

/** A short description of a browser for people to recognise ("Chrome on macOS"). */
export function deviceLabel(ua: string): string {
  const u = String(ua || '');
  const browser = /Edg\//.test(u) ? 'Edge' : /OPR\//.test(u) ? 'Opera' : /Chrome\//.test(u) ? 'Chrome' : /Firefox\//.test(u) ? 'Firefox' : /Safari\//.test(u) ? 'Safari' : /curl|python|node|axios|go-http|java/i.test(u) ? 'a script' : 'a browser';
  const os = /Windows/.test(u) ? 'Windows' : /Android/.test(u) ? 'Android' : /iPhone|iPad/.test(u) ? 'iOS' : /Mac OS X|Macintosh/.test(u) ? 'macOS' : /Linux/.test(u) ? 'Linux' : '';
  return os ? `${browser} on ${os}` : browser;
}

// ---------------------------------------------------------------------------------------------
// Storage

export type Account = { id: string; tenant_id: string | null; role: string; email: string };

export async function findAccount(email: string): Promise<Account | null> {
  const e = String(email || '').trim().toLowerCase();
  if (!e) return null;
  const { data } = await db.from('profiles').select('id, tenant_id, role, email').ilike('email', likeExact(e)).limit(2);
  return data?.length === 1 ? (data[0] as Account) : null;
}

export async function loadGuard(tenantId: string, userId: string): Promise<{ id: string | null; state: GuardState }> {
  const [rec] = await listRecs<GuardState>(tenantId, 'auth_guard', { match: { user_id: userId }, limit: 1 });
  return rec ? { id: rec.id, state: { ...emptyGuard(userId), ...rec.data } } : { id: null, state: emptyGuard(userId) };
}

export async function saveGuard(tenantId: string, id: string | null, state: GuardState) {
  if (id) return replaceRec<GuardState>(tenantId, 'auth_guard', id, state, state.user_id);
  return createRec<GuardState>(tenantId, 'auth_guard', state.user_id, state);
}

/** Clear wrong-password counts and any lock (after an admin resets the password). Devices stay. */
export async function clearGuard(tenantId: string, userId: string) {
  const g = await loadGuard(tenantId, userId);
  if (g.id) await saveGuard(tenantId, g.id, { ...g.state, fails: [], locked_until: null });
}

export async function dropGuard(tenantId: string, userId: string) {
  const g = await loadGuard(tenantId, userId);
  if (g.id) await deleteRec(tenantId, 'auth_guard', g.id);
}

/** One sign-in at a time per account on this instance, so two parallel guesses both count. */
const locks = new Map<string, Promise<any>>();
export async function withAccountLock<T>(key: string, fn: () => Promise<T>): Promise<T> {
  const prev = locks.get(key) || Promise.resolve();
  const next = prev.catch(() => {}).then(fn);
  locks.set(key, next);
  try { return await next; } finally { if (locks.get(key) === next) locks.delete(key); }
}

// ---------------------------------------------------------------------------------------------
// Ending sessions

/**
 * End every session this person has: sessions that started before now are refused by the server
 * (authenticate checks bg_revoked_before), and, once web/security/sessions.sql has been run, the
 * sessions are deleted in Supabase too, so their refresh tokens stop working and the database's own
 * rules refuse them as well.
 */
export async function revokeAllSessions(userId: string): Promise<{ server: boolean; database: boolean }> {
  const { data } = await db.auth.admin.getUserById(userId);
  // on a whole second: Supabase records sign-in times in seconds, and a sign-in made right after this must count as new
  const meta = { ...(data?.user?.app_metadata || {}), bg_revoked_before: new Date(Math.floor(Date.now() / 1000) * 1000).toISOString() };
  const { error } = await db.auth.admin.updateUserById(userId, { app_metadata: meta });
  const { error: rpcErr } = await db.rpc('bg_revoke_user_sessions', { uid: userId });
  return { server: !error, database: !rpcErr };
}
