import { db } from '@/lib/agent/core';
import { likeExact } from '@/lib/sql';
import { findIntegration, findTenantByInboundToken } from '@/lib/platform/plugins';
import { findApp, mayRunAutomation } from '@/lib/platform/apps';
import { getRec } from '@/lib/platform/store';
import type { WorkflowData } from '@/lib/platform/types';

export const maxDuration = 60;

/**
 * Another system starts one automation: POST /api/public/automations/<automation id>
 *   Authorization: Bearer <the workspace's Inbound API token>
 *   any JSON object; its top-level fields become {{placeholders}} in the steps, and "qn" (a quote
 *   number) makes the run about that quote.
 * The automation must have the trigger "Another system calls this automation" and be on.
 */
const hits = new Map<string, number[]>();
const limited = (key: string) => {
  const now = Date.now();
  const recent = (hits.get(key) || []).filter((t) => now - t < 60_000);
  recent.push(now); hits.set(key, recent);
  if (hits.size > 5000) hits.clear();
  return recent.length > 30;
};

export async function POST(request: Request, ctx: { params: Promise<{ id: string }> }) {
  const { id } = await ctx.params;
  const token = (request.headers.get('authorization') || '').replace(/^Bearer\s+/i, '').trim();
  // a BeC-P key may run only the automations it set up itself
  const shop = await findIntegration(token);
  if (shop && !(shop.config.scopes?.includes('automations') && Object.values(shop.config.automations || {}).includes(id))) {
    return Response.json({ error: 'This connection may not run that automation.' }, { status: 403 });
  }
  // a plugin key may run only its own approved automations
  const app = shop ? null : await findApp(token);
  if (app && !mayRunAutomation(app, id)) return Response.json({ error: 'This plugin may not run that automation.' }, { status: 403 });
  const tenantId = shop?.tenantId || app?.tenant_id || await findTenantByInboundToken(token);
  if (!tenantId) return Response.json({ error: 'Invalid or disabled API token.' }, { status: 401 });
  if (limited(`${token}:${id}`)) return Response.json({ error: 'Too many requests. Try again in a minute.' }, { status: 429 });
  const rec = await getRec<WorkflowData>(tenantId, 'workflow', id).catch(() => null);
  if (!rec || rec.data.trigger?.type !== 'webhook.in') return Response.json({ error: 'No automation here that another system can call.' }, { status: 404 });
  if (!rec.data.enabled) return Response.json({ error: 'That automation is turned off.' }, { status: 409 });
  const raw = await request.text();
  if (app) {
    const { verifyAppCall } = await import('@/lib/platform/apps');
    try { await verifyAppCall(app, request, raw); } catch (e: any) { return Response.json({ error: e.message }, { status: e.status || 401 }); }
  }
  let body: any = {};
  try { body = raw ? JSON.parse(raw) : {}; } catch { /* an empty call is fine */ }
  if (!body || typeof body !== 'object' || Array.isArray(body)) body = {};
  const data: Record<string, any> = {};
  for (const [k, v] of Object.entries(body).slice(0, 50)) if (/^\w{1,40}$/.test(k) && v != null && typeof v !== 'object') data[k] = String(v).slice(0, 2000);
  let quoteId: string | null = null;
  if (data.qn) {
    const { data: q } = await db.from('quotations').select('id').eq('tenant_id', tenantId).ilike('qn_number', likeExact(String(data.qn))).maybeSingle();
    quoteId = q?.id || null;
  }
  const { runWorkflowsForEvent } = await import('@/lib/platform/workflows');
  const ran = await runWorkflowsForEvent({ type: 'webhook.in', tenantId, quoteId, actorEmail: null, data: { ...data, workflow_id: id } });
  return Response.json({ ok: true, ran, quote: quoteId ? data.qn : null });
}
