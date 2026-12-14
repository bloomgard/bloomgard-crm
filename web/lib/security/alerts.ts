import crypto from 'crypto';
import { audit, auditThrottled, requestInfo, severityRank, type SecurityEventData, type Severity } from './audit';
export { suspiciousIn } from './patterns';

/**
 * Turning security events into alerts. Patterns are counted per caller over a sliding window, in
 * memory on each server instance (like the request limits): a first line of detection, not an exact
 * count. When one crosses its line, a `threat.*` event is recorded and delivered:
 *  - to the workspace's managers and admins, as an in-app notification, when the workspace is known;
 *  - to SECURITY_ALERT_WEBHOOK_URL, if set, as a signed JSON POST (for an on-call channel or a SIEM);
 *  - always to the server log, as an error line that log alerting can match on (bg_security).
 * Each alert is sent at most once per caller and kind every 15 minutes.
 */

export const THRESHOLDS = {
  /** 401s and 403s from one address. */
  denials: { count: 20, windowMs: 5 * 60_000 },
  /** Failed sign-ins for different accounts from one address: credential stuffing. */
  stuffing: { accounts: 5, windowMs: 10 * 60_000 },
  /** Requests carrying attack patterns from one address. */
  payloads: { count: 3, windowMs: 10 * 60_000 },
  /** The same caller held back by the request limits. */
  limited: { count: 5, windowMs: 10 * 60_000 },
};
const REALERT_MS = 15 * 60_000;

const series = new Map<string, number[]>();
/** Add one occurrence under `key`; how many in the last `windowMs`. */
export function tally(key: string, windowMs: number, now = Date.now()) {
  const recent = (series.get(key) || []).filter((t) => now - t < windowMs);
  recent.push(now);
  series.set(key, recent);
  if (series.size > 20_000) for (const k of [...series.keys()].slice(0, 10_000)) series.delete(k);
  return recent.length;
}

const distinctSeen = new Map<string, Map<string, number>>();
/** Add `value` to the set under `key`; how many different values in the last `windowMs`. */
export function tallyDistinct(key: string, value: string, windowMs: number, now = Date.now()) {
  const m = distinctSeen.get(key) || new Map<string, number>();
  m.set(value, now);
  for (const [v, t] of m) if (now - t >= windowMs) m.delete(v);
  distinctSeen.set(key, m);
  if (distinctSeen.size > 20_000) for (const k of [...distinctSeen.keys()].slice(0, 10_000)) distinctSeen.delete(k);
  return m.size;
}

const alerted = new Map<string, number>();
const fresh = (key: string, now = Date.now()) => {
  if (now - (alerted.get(key) || 0) < REALERT_MS) return false;
  alerted.set(key, now);
  return true;
};

/** Reset the in-memory counters (tests). */
export function resetDetection() { series.clear(); distinctSeen.clear(); alerted.clear(); }

const TITLES: Record<string, string> = {
  denial_spike: 'Many refused requests from one address',
  credential_stuffing: 'Failed sign-ins for several accounts from one address',
  brute_force: 'Repeated wrong passwords for one account',
  account_locked: 'An account was locked after wrong passwords',
  suspicious_payload: 'Requests with attack patterns',
  rate_limited: 'One address kept hitting the request limits',
  audit_tampered: 'The security log failed its integrity check',
  new_device: 'A sign-in from a new device',
};

/** Record a threat and deliver it. */
export async function raise(kind: string, o: {
  tenantId?: string | null; severity?: Severity; ip?: string; ua?: string; request?: Request | null;
  actor?: { id?: string | null; email?: string | null; role?: string | null } | null; detail?: Record<string, any>;
  notifyUserIds?: string[];
}) {
  const severity = o.severity || 'high';
  const rec = await audit({
    tenantId: o.tenantId || null, action: `threat.${kind}`, outcome: 'flagged', severity, request: o.request,
    ip: o.ip, ua: o.ua, actor: o.actor, detail: o.detail, noAlert: true,
  });
  await deliver(kind, { ...o, severity, recordId: rec?.id || null });
  return rec;
}

async function deliver(kind: string, o: {
  tenantId?: string | null; severity: Severity; ip?: string; detail?: Record<string, any>; recordId: string | null;
  notifyUserIds?: string[];
}) {
  const title = `Security alert: ${TITLES[kind] || kind.replace(/_/g, ' ')}`;
  const body = [o.ip && o.ip !== 'unknown' ? `From ${o.ip}.` : '', describe(o.detail)].filter(Boolean).join(' ');
  if (o.tenantId) {
    try {
      const { notify } = await import('@/lib/platform/notify');
      const link = { view: 'settings', sub: 'security' };
      if (severityRank(o.severity) >= severityRank('high')) await notify(o.tenantId, 'managers', { title, body, link });
      if (o.notifyUserIds?.length) await notify(o.tenantId, o.notifyUserIds, { title, body, link });
    } catch { /* an alert must never fail the request */ }
  }
  const url = process.env.SECURITY_ALERT_WEBHOOK_URL;
  if (url && severityRank(o.severity) >= severityRank('high')) {
    try {
      const { safeFetch } = await import('@/lib/net/safeFetch');
      const payload = JSON.stringify({ type: `threat.${kind}`, title, severity: o.severity, tenant_id: o.tenantId || null, ip: o.ip || null, detail: o.detail || {}, record_id: o.recordId, at: new Date().toISOString() });
      const sig = crypto.createHmac('sha256', process.env.SECURITY_ALERT_WEBHOOK_SECRET || '').update(payload).digest('hex');
      await safeFetch(url, { method: 'POST', body: payload, timeoutMs: 5000, headers: { 'Content-Type': 'application/json', 'X-Bloomgard-Signature': `sha256=${sig}` } });
    } catch (e: any) { console.error('[security] alert webhook failed:', e?.message || e); }
  }
}

const describe = (d?: Record<string, any>) => {
  if (!d) return '';
  const parts: string[] = [];
  if (d.count) parts.push(`${d.count} times in ${Math.round((d.window_ms || 0) / 60_000)} minutes.`);
  if (d.accounts) parts.push(`${d.accounts} different accounts.`);
  if (d.device) parts.push(`Device: ${d.device}.`);
  if (d.locked_minutes) parts.push(`Locked for ${d.locked_minutes} minutes.`);
  return parts.join(' ');
};

/**
 * Called for every security event as it is recorded: counts the ones that make up an attack and
 * raises the alert when a line is crossed. High-severity events are delivered as they are.
 */
export async function observe({ tenantId, event }: { tenantId: string | null; event: SecurityEventData }) {
  const ip = event.ip || 'unknown';
  if (event.action === 'auth.login.failed' && event.detail?.account) {
    const n = tallyDistinct(`stuff:${ip}`, String(event.detail.account), THRESHOLDS.stuffing.windowMs);
    if (n >= THRESHOLDS.stuffing.accounts && fresh(`stuffing:${ip}`)) {
      await raise('credential_stuffing', { tenantId: null, severity: 'high', ip, ua: event.ua, detail: { accounts: n, window_ms: THRESHOLDS.stuffing.windowMs } });
    }
  }
  if (severityRank(event.severity) >= severityRank('high') && !event.action.startsWith('threat.')) {
    await deliver(event.action.replace(/\./g, '_'), { tenantId, severity: event.severity, ip, detail: event.detail, recordId: null });
  }
}

/**
 * A refused request (401 or 403). 403s from a signed-in person are recorded (at most once a minute
 * for the same person and route); 401s are only counted, so a flood of anonymous requests cannot
 * fill the log. Either way a run of them from one address raises denial_spike.
 */
export async function noteDenial(o: {
  request: Request; status: number; reason?: string;
  ctx?: { tenantId: string; userId: string; email: string; role: string } | null;
}) {
  try {
    const { ip, ua } = requestInfo(o.request);
    const path = new URL(o.request.url).pathname;
    if (o.status === 403 && o.ctx) {
      await auditThrottled(`denied:${o.ctx.userId}:${path}`, 60_000, {
        tenantId: o.ctx.tenantId, action: 'access.denied', outcome: 'denied', severity: 'medium', request: o.request,
        actor: { id: o.ctx.userId, email: o.ctx.email, role: o.ctx.role }, target: { type: 'route', id: `${o.request.method} ${path}` },
        detail: { status: 403, reason: String(o.reason || '').slice(0, 200) }, noAlert: true,
      });
    }
    const n = tally(`deny:${ip}`, THRESHOLDS.denials.windowMs);
    if (n >= THRESHOLDS.denials.count && fresh(`denials:${ip}`)) {
      await raise('denial_spike', {
        tenantId: o.ctx?.tenantId || null, severity: 'high', ip, ua, actor: o.ctx ? { id: o.ctx.userId, email: o.ctx.email, role: o.ctx.role } : null,
        detail: { count: n, window_ms: THRESHOLDS.denials.windowMs, last_path: path, last_status: o.status },
      });
    }
  } catch { /* never fail the request */ }
}

export async function noteSuspicious(o: { request: Request; kinds: string[]; where: string }) {
  try {
    const { ip, ua } = requestInfo(o.request);
    console.warn(JSON.stringify({ bg_security: 1, action: 'request.suspicious', ip, kinds: o.kinds, where: o.where.slice(0, 200) }));
    const n = tally(`payload:${ip}`, THRESHOLDS.payloads.windowMs);
    if (n >= THRESHOLDS.payloads.count && fresh(`payloads:${ip}`)) {
      await raise('suspicious_payload', { severity: 'high', ip, ua, detail: { count: n, window_ms: THRESHOLDS.payloads.windowMs, kinds: o.kinds, where: o.where.slice(0, 200) } });
    }
  } catch { /* never fail the request */ }
}

export async function noteRateLimited(o: { request: Request; rule: string }) {
  try {
    const { ip, ua } = requestInfo(o.request);
    const n = tally(`limited:${ip}`, THRESHOLDS.limited.windowMs);
    if (n >= THRESHOLDS.limited.count && fresh(`limited:${ip}`)) {
      await raise('rate_limited', { severity: 'medium', ip, ua, detail: { count: n, window_ms: THRESHOLDS.limited.windowMs, rule: o.rule } });
    }
  } catch { /* never fail the request */ }
}
