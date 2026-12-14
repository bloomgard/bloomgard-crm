import { withCtx } from '@/lib/platform/route';
import { auditThrottled, listEvents, verifyEvents, SEVERITIES, type Severity } from '@/lib/security/audit';
import { raise } from '@/lib/security/alerts';

/**
 * The workspace's security log, newest first, with its integrity check (managers and admins).
 *   GET ?limit=100&severity=medium
 * Reading it is itself recorded, at most once a minute per person.
 */
export const GET = withCtx(async (ctx, req) => {
  const q = new URL(req.url).searchParams;
  const sev = q.get('severity');
  const minSeverity = sev && (SEVERITIES as string[]).includes(sev) ? (sev as Severity) : undefined;
  const all = await listEvents(ctx.tenantId, { limit: Number(q.get('limit')) || 100 });
  const integrity = verifyEvents(all);
  if (!integrity.ok) {
    await raise('audit_tampered', {
      tenantId: ctx.tenantId, severity: 'critical', request: req, actor: { id: ctx.userId, email: ctx.email, role: ctx.role },
      detail: { tampered: integrity.tampered.length, missing_before: integrity.missing_before.length },
    });
  }
  await auditThrottled(`read-log:${ctx.userId}`, 60_000, {
    tenantId: ctx.tenantId, action: 'security.log_viewed', outcome: 'success', severity: 'info', request: req,
    actor: { id: ctx.userId, email: ctx.email, role: ctx.role }, noAlert: true,
  });
  const events = (minSeverity ? all.filter((r) => SEVERITIES.indexOf(r.data.severity) >= SEVERITIES.indexOf(minSeverity)) : all)
    .map((r) => {
      const { mac, prev, kid, ...rest } = r.data;
      return { id: r.id, ...rest, verified: !integrity.tampered.includes(r.id) };
    });
  return { events, integrity };
}, { managerOnly: true });

/**
 * Things the browser does on its own that belong in the log: only these, so a page cannot write
 * anything else into it. POST { action: 'data.exported', format, count }
 */
const FROM_BROWSER: Record<string, { severity: 'medium'; keep: string[] }> = {
  'data.exported': { severity: 'medium', keep: ['format', 'count'] },
};
export const POST = withCtx(async (ctx, req, body) => {
  const action = String(body?.action || '');
  const rule = FROM_BROWSER[action];
  if (!rule) throw new Error('That event cannot be recorded from the browser.');
  const detail = Object.fromEntries(rule.keep.map((k) => [k, typeof body?.[k] === 'number' ? body[k] : String(body?.[k] ?? '').slice(0, 40)]));
  await auditThrottled(`browser:${ctx.userId}:${action}:${detail.format}`, 5_000, {
    tenantId: ctx.tenantId, action, outcome: 'success', severity: rule.severity, request: req,
    actor: { id: ctx.userId, email: ctx.email, role: ctx.role }, detail: { ...detail, reported_by: 'browser' },
  });
  return { recorded: true };
});
