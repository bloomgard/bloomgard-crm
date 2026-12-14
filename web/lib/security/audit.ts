import crypto from 'crypto';
import { createRec, listRecs } from '@/lib/platform/store';
import type { Rec } from '@/lib/platform/types';
import { ipOf } from '@/lib/rateLimit';
import { maskEmail, redact } from './redact';

/**
 * The security log: sign-ins and their failures, lockouts, permission denials, role and access
 * changes, password resets, exports and anything flagged as an attack. One record per event, in the
 * workspace it concerns (master_data, kind security_event), and one structured line in the server
 * log for every event, including those that belong to no workspace (a failed sign-in for an address
 * nobody has).
 *
 * Tamper-evident: each record carries an HMAC over its own content and the HMAC of the record before
 * it in the same workspace (`prev`), under a key derived from CMA_SECRETS_KEY that is never in the
 * database. Someone who can write to the database but not read the server's environment cannot
 * change a record, forge one or remove one from the middle without verifyEvents() noticing. Removing
 * the newest records leaves no gap in the chain; the server log line written for every event is the
 * copy outside the database for that case.
 */

export type Severity = 'info' | 'low' | 'medium' | 'high' | 'critical';
export type Outcome = 'success' | 'failure' | 'denied' | 'blocked' | 'flagged';

export type SecurityEventData = {
  v: 1;
  action: string;                                   // e.g. auth.login.failed, team.role_changed
  outcome: Outcome;
  severity: Severity;
  at: string;                                       // ISO time, set by the server
  actor: { id: string | null; email: string | null; role: string | null };
  ip: string;
  ua: string;
  target: { type: string; id: string | null; label?: string | null } | null;
  detail: Record<string, any>;
  prev: string;                                     // mac of the previous record in this workspace, '' for the first
  kid: string;                                      // which key signed it
  mac: string;
};

export type AuditInput = {
  tenantId?: string | null;
  action: string;
  outcome: Outcome;
  severity?: Severity;
  actor?: { id?: string | null; email?: string | null; role?: string | null } | null;
  request?: Request | null;
  ip?: string | null;
  ua?: string | null;
  target?: { type: string; id?: string | null; label?: string | null } | null;
  detail?: Record<string, any>;
  /** Alerts raise their own events; those must not be evaluated again. */
  noAlert?: boolean;
};

export const SEVERITIES: Severity[] = ['info', 'low', 'medium', 'high', 'critical'];
export const severityRank = (s: Severity) => SEVERITIES.indexOf(s);

// ---------------------------------------------------------------------------------------------
// Keys and signatures

type Key = { id: string; key: Buffer };
const deriveKey = (raw: string): Key => ({
  id: crypto.createHash('sha256').update(`bloomgard audit key id\0${raw}`).digest('hex').slice(0, 8),
  key: Buffer.from(crypto.hkdfSync('sha256', Buffer.from(raw, 'utf8'), Buffer.from('bloomgard-cma'), Buffer.from('security audit v1'), 32)),
});
let keyCache: { sig: string; keys: Key[] } | null = null;
/** The signing keys: CMA_SECRETS_KEY (then its previous value); without it, one derived from the service key. */
export function auditKeys(): Key[] {
  const raws = [process.env.CMA_SECRETS_KEY, process.env.CMA_SECRETS_KEY_OLD, process.env.SUPABASE_SERVICE_ROLE_KEY].filter(Boolean) as string[];
  const sig = raws.map((r) => crypto.createHash('sha256').update(r).digest('hex').slice(0, 6)).join(':');
  if (keyCache?.sig === sig) return keyCache.keys;
  keyCache = { sig, keys: raws.map(deriveKey) };
  return keyCache.keys;
}

/** JSON with keys in a fixed order, so the same content always gives the same signature. */
export function canonical(v: any): string {
  if (v === undefined) return 'null';
  if (v === null || typeof v !== 'object') return JSON.stringify(v);
  if (Array.isArray(v)) return `[${v.map(canonical).join(',')}]`;
  return `{${Object.keys(v).filter((k) => v[k] !== undefined).sort().map((k) => `${JSON.stringify(k)}:${canonical(v[k])}`).join(',')}}`;
}

export function macOf(e: Omit<SecurityEventData, 'mac'>, key: Buffer) {
  const { mac: _drop, ...rest } = e as any;
  return crypto.createHmac('sha256', key).update(canonical(rest)).digest('hex');
}

// ---------------------------------------------------------------------------------------------
// Writing

export const requestInfo = (req?: Request | null) => ({
  ip: req ? ipOf(req.headers) : 'unknown',
  ua: req ? String(req.headers.get('user-agent') || '').slice(0, 300) : '',
});

/** One write at a time per workspace on this instance, so records chain one after another. */
const chains = new Map<string, Promise<any>>();

async function append(tenantId: string, e: Omit<SecurityEventData, 'prev' | 'mac' | 'kid'>): Promise<Rec<SecurityEventData>> {
  const run = async () => {
    const [last] = await listRecs<SecurityEventData>(tenantId, 'security_event', { limit: 1 });
    const key = auditKeys()[0];
    const body = { ...e, prev: last?.data?.mac || '', kid: key?.id || 'none' };
    const mac = key ? macOf(body as any, key.key) : '';
    return createRec<SecurityEventData>(tenantId, 'security_event', e.action, { ...body, mac });
  };
  const next = (chains.get(tenantId) || Promise.resolve()).catch(() => {}).then(run);
  chains.set(tenantId, next);
  try { return await next; } finally { if (chains.get(tenantId) === next) chains.delete(tenantId); }
}

/**
 * Record a security event. Never throws: a failure to log must not fail (or reveal anything about)
 * the request that caused it. Returns the stored record, or null when it belongs to no workspace.
 */
export async function audit(input: AuditInput): Promise<Rec<SecurityEventData> | null> {
  try {
    const info = requestInfo(input.request);
    const e: Omit<SecurityEventData, 'prev' | 'mac' | 'kid'> = {
      v: 1,
      action: String(input.action).slice(0, 80),
      outcome: input.outcome,
      severity: input.severity || 'info',
      at: new Date().toISOString(),
      actor: { id: input.actor?.id || null, email: input.actor?.email ? String(input.actor.email).toLowerCase().slice(0, 200) : null, role: input.actor?.role || null },
      ip: String(input.ip || info.ip).slice(0, 64),
      ua: String(input.ua ?? info.ua).slice(0, 300),
      target: input.target ? { type: input.target.type, id: input.target.id || null, label: input.target.label ? String(input.target.label).slice(0, 200) : null } : null,
      detail: redact(input.detail || {}),
    };
    // the server log: one JSON line, credentials removed and addresses shortened
    const line = { bg_security: 1, tenant: input.tenantId || null, ...e, actor: { ...e.actor, email: e.actor.email ? maskEmail(e.actor.email) : null } };
    (severityRank(e.severity) >= severityRank('high') ? console.error : console.log)(JSON.stringify(redact(line, { emails: 'mask' })));
    const rec = input.tenantId ? await append(input.tenantId, e) : null;
    if (!input.noAlert) {
      const { observe } = await import('./alerts');
      await observe({ tenantId: input.tenantId || null, event: e as SecurityEventData });
    }
    return rec;
  } catch (err: any) {
    console.error('[security] could not record an event:', err?.message || err);
    return null;
  }
}

/** For events that can repeat quickly (denials): at most one record per key per window on this instance. */
const lastWritten = new Map<string, number>();
const suppressed = new Map<string, number>();
export async function auditThrottled(key: string, windowMs: number, input: AuditInput) {
  const now = Date.now();
  const last = lastWritten.get(key) || 0;
  if (now - last < windowMs) { suppressed.set(key, (suppressed.get(key) || 0) + 1); return null; }
  lastWritten.set(key, now);
  const repeats = suppressed.get(key) || 0;
  suppressed.delete(key);
  if (lastWritten.size > 5000) for (const k of [...lastWritten.keys()].slice(0, 2500)) lastWritten.delete(k);
  return audit({ ...input, detail: { ...(input.detail || {}), ...(repeats ? { repeats_since_last_record: repeats } : {}) } });
}

// ---------------------------------------------------------------------------------------------
// Reading and checking

export async function listEvents(tenantId: string, o: { limit?: number; minSeverity?: Severity } = {}) {
  const limit = Math.min(Math.max(Number(o.limit) || 100, 1), 500);
  const recs = await listRecs<SecurityEventData>(tenantId, 'security_event', { limit });
  return o.minSeverity ? recs.filter((r) => severityRank(r.data.severity) >= severityRank(o.minSeverity!)) : recs;
}

export type ChainReport = {
  checked: number;
  valid: number;
  tampered: string[];            // content changed after it was written (or forged)
  missing_before: string[];      // the record it points back to is not there: something was removed
  unknown_key: number;           // signed under a key this server does not have (another environment, an old key)
  ok: boolean;
};

/**
 * Check a run of records (any order). The oldest one's back-link is not checked: its predecessor is
 * outside the run. Two records pointing at the same predecessor are writes that raced on different
 * server instances, not tampering.
 */
export function verifyEvents(recs: Rec<SecurityEventData>[]): ChainReport {
  const keys = auditKeys();
  const sorted = [...recs].sort((a, b) => a.created_at.localeCompare(b.created_at) || a.data.at.localeCompare(b.data.at));
  const seen = new Set<string>();
  const out: ChainReport = { checked: 0, valid: 0, tampered: [], missing_before: [], unknown_key: 0, ok: true };
  sorted.forEach((r, i) => {
    out.checked++;
    const d = r.data || ({} as SecurityEventData);
    const key = keys.find((k) => k.id === d.kid);
    if (!key) { out.unknown_key++; if (d.mac) seen.add(d.mac); return; }
    const good = typeof d.mac === 'string' && d.mac.length === 64
      && crypto.timingSafeEqual(Buffer.from(macOf(d, key.key)), Buffer.from(d.mac))
      && r.title === d.action;
    // its stored link still stands for it, so the next record is not also reported as a gap
    if (!good) { out.tampered.push(r.id); if (d.mac) seen.add(d.mac); return; }
    // an empty back-link only belongs to the workspace's first record (or two that raced to be first)
    if (i > 0 && d.prev && !seen.has(d.prev)) out.missing_before.push(r.id);
    seen.add(d.mac);
    out.valid++;
  });
  out.ok = !out.tampered.length && !out.missing_before.length;
  return out;
}
