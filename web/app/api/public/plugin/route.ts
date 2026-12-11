import { db } from '@/lib/agent/core';
import { AppError, appStatus, findApp, registerApp, updateOwnQuote, verifyAppCall, writeSheet } from '@/lib/platform/apps';

export const maxDuration = 60;

/**
 * A plugin from any company → the CMA. Authorization: Bearer <the key from Settings → Plugins → Connect a plugin>.
 *   GET                                               → { workspace, ...status }: what it may do and what still waits
 *   POST { action: 'register', manifest, rotate_secret?, key_exchange?, require_signed_requests? }
 *        → { secret? (only when new and sent), key_exchange? (post-quantum: the secret is derived, never sent), pending, request_id, ...status }
 *   POST { action: 'datasheet', key, columns, rows }  → replaces the rows of a datasheet its manifest names
 *   POST { action: 'quote', qn | reference (+ site_id), links?, note?, stage?, tag? } → changes a quote it created (quotes.update)
 * Quotes: POST /api/public/quotes with the same key. Its own automations: POST /api/public/automations/<id>.
 * The vocabulary a manifest may use: GET /api/public/plugin/spec. Guide: docs/bloomgard-crm/plugin-developers.md
 */
const fail = (error: string, status = 400) => Response.json({ error }, { status });
const keyOf = (request: Request) => (request.headers.get('authorization') || '').replace(/^Bearer\s+/i, '').trim();

const hits = new Map<string, number[]>();
const limited = (key: string) => {
  const now = Date.now();
  const recent = (hits.get(key) || []).filter((t) => now - t < 60_000);
  recent.push(now); hits.set(key, recent);
  if (hits.size > 5000) hits.clear();
  return recent.length > 60;
};

export async function GET(request: Request) {
  const rec = await findApp(keyOf(request));
  if (!rec) return fail('Invalid or disconnected plugin key.', 401);
  try { await verifyAppCall(rec, request, ''); } catch (e: any) { return fail(e.message, e.status || 401); }
  const { data: tenant } = await db.from('tenants').select('company_name').eq('id', rec.tenant_id).maybeSingle();
  return Response.json({ workspaceId: rec.tenant_id, workspace: tenant?.company_name || '', ...appStatus(rec) });
}

export async function POST(request: Request) {
  const key = keyOf(request);
  const rec = await findApp(key);
  if (!rec) return fail('Invalid or disconnected plugin key.', 401);
  if (limited(key)) return fail('Too many requests. Try again in a minute.', 429);
  const raw = await request.text();
  try { await verifyAppCall(rec, request, raw); } catch (e: any) { return fail(e.message, e.status || 401); }
  let body: any;
  try { body = JSON.parse(raw); } catch { return fail('Send a JSON body.'); }
  try {
    if (body?.action === 'register') {
      const out = await registerApp(rec, body.manifest, {
        rotateSecret: body.rotate_secret === true, keyExchange: body.key_exchange ?? undefined,
        requireSigned: typeof body.require_signed_requests === 'boolean' ? body.require_signed_requests : undefined,
      });
      return Response.json({ ok: true, ...out.status, pending: out.pending, request_id: out.request_id, ...(out.secret ? { secret: out.secret } : {}), ...(out.key_exchange ? { key_exchange: out.key_exchange } : {}) });
    }
    if (body?.action === 'datasheet') {
      if (!rec.data.config.manifest) return fail('Register a manifest first.', 409);
      return Response.json(await writeSheet(rec, String(body.key || ''), body.columns, body.rows));
    }
    if (body?.action === 'quote') {
      if (!rec.data.config.manifest) return fail('Register a manifest first.', 409);
      return Response.json(await updateOwnQuote(rec, body));
    }
    return fail('Unknown action. Use register, datasheet or quote.');
  } catch (e: any) {
    return fail(e.message || 'Could not do that.', e instanceof AppError ? e.status : 400);
  }
}
