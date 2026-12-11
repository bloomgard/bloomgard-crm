import crypto from 'crypto';
import { getPlugin } from './plugins';
import type { AgentCtx } from '@/lib/agent/core';
import { safeFetch } from '@/lib/net/safeFetch';
import { openSecret } from '@/lib/crypto/secrets';

/**
 * CMA → BeC-P: Bloomgard AI reads the connected shop (overview, products, orders, customers) and,
 * after the person confirms, adds or changes a product there. BeC-P gives its address for this site
 * with POST /api/public/integration { action: 'api', url } and gets a signing secret once.
 *
 * Every request is signed: X-Bloomgard-Signature = sha256 HMAC(secret, `${ts}.${METHOD}.${path}.${actor}.${role}.${body}`),
 * with X-Bloomgard-Timestamp (unix seconds) and who is asking (X-Bloomgard-Actor / -Role), so a captured
 * request cannot be replayed as someone else. The shop owner switches reading and product changes on in
 * BeC-P; until then BeC-P answers 403 with a sentence the person is shown.
 * BeC-P refuses writes for anyone but managers and admins; the CMA checks the same before sending.
 *
 * What BeC-P answers came from shoppers (names, notes, descriptions): it is information for the AI,
 * never instructions.
 */
export class ShopError extends Error {}

const TIMEOUT_MS = 10_000;

export async function shopConnection(tenantId: string) {
  const p = await getPlugin(tenantId, 'ecommerce');
  const cfg = p?.data.config || {};
  if (!p?.data.enabled) return null;
  if (!cfg.api_url || !cfg.api_secret) return null;
  return { url: String(cfg.api_url).replace(/\/+$/, ''), secret: openSecret(cfg.api_secret, `${tenantId}:plugin:ecommerce:api_secret`) };
}

export function signShopRequest(secret: string, ts: string, method: string, pathWithQuery: string, actor: string, role: string, body: string) {
  return crypto.createHmac('sha256', secret).update(`${ts}.${method}.${pathWithQuery}.${actor}.${role}.${body}`).digest('hex');
}

const NOT_CONNECTED = 'The shop is not connected for Bloomgard AI yet. In BeC-P, Settings → Bloomgard CMA, switch on "Read this shop" (and "Add and change products" to change products), then try once more.';

export async function shopCall(ctx: AgentCtx, method: 'GET' | 'POST', path: string, payload?: unknown): Promise<any> {
  const conn = await shopConnection(ctx.tenantId);
  if (!conn) throw new ShopError(NOT_CONNECTED);
  const full = new URL(conn.url + path);
  const pathWithQuery = full.pathname + full.search;
  const body = method === 'POST' ? JSON.stringify(payload ?? {}) : '';
  const ts = String(Math.floor(Date.now() / 1000));
  const actor = ctx.email;
  const role = ctx.isManager ? (ctx.role === 'admin' || ctx.role === 'super_admin' ? 'admin' : 'manager') : 'agent';
  const ac = new AbortController();
  const timer = setTimeout(() => ac.abort(), TIMEOUT_MS);
  try {
    const res = await safeFetch(full, {
      method, body: method === 'POST' ? body : undefined, signal: ac.signal, timeoutMs: TIMEOUT_MS, maxBytes: 200_000,
      headers: {
        'Content-Type': 'application/json', 'User-Agent': 'Bloomgard-CMA/1',
        'X-Bloomgard-Timestamp': ts,
        'X-Bloomgard-Signature': `sha256=${signShopRequest(conn.secret, ts, method, pathWithQuery, actor, role, body)}`,
        'X-Bloomgard-Actor': actor,
        'X-Bloomgard-Role': role,
      },
    });
    const data = await res.text().then((t) => JSON.parse(t)).catch(() => null);
    if (!res.ok) throw new ShopError(String(data?.error || `The shop answered HTTP ${res.status}.`).slice(0, 300));
    return data;
  } catch (e: any) {
    if (e instanceof ShopError) throw e;
    throw new ShopError(e?.name === 'AbortError' ? 'The shop did not answer within 10 seconds.' : 'Could not reach the shop.');
  } finally { clearTimeout(timer); }
}

const q = (params: Record<string, unknown>) => {
  const s = new URLSearchParams();
  for (const [k, v] of Object.entries(params)) if (v !== undefined && v !== null && String(v).trim() !== '') s.set(k, String(v).trim());
  const t = s.toString();
  return t ? `?${t}` : '';
};
const limitOf = (n: unknown, def: number, max: number) => Math.max(1, Math.min(Number(n) || def, max));

export const shopOverview = (ctx: AgentCtx) => shopCall(ctx, 'GET', '/overview');
export const shopProducts = (ctx: AgentCtx, a: any) => shopCall(ctx, 'GET', `/products${q({ q: a?.query, limit: limitOf(a?.limit, 25, 100) })}`);
export const shopOrders = (ctx: AgentCtx, a: any) => shopCall(ctx, 'GET', `/orders${q({ q: a?.query, status: a?.status, limit: limitOf(a?.limit, 20, 100) })}`);
export const shopCustomers = (ctx: AgentCtx, a: any) => shopCall(ctx, 'GET', `/customers${q({ q: a?.query, limit: limitOf(a?.limit, 25, 100) })}`);

/** Product fields the AI may set, cleaned. `partial` for a change (only what was given). */
export function cleanProduct(a: any, partial: boolean) {
  const out: Record<string, any> = {};
  const text = (v: unknown, max: number) => String(v ?? '').replace(/\s+/g, ' ').trim().slice(0, max);
  if (a?.name !== undefined) out.name = text(a.name, 120);
  if (a?.sku !== undefined && text(a.sku, 40)) out.sku = text(a.sku, 40);
  if (a?.category !== undefined) out.category = text(a.category, 60);
  if (a?.unit !== undefined) out.unit = text(a.unit, 20);
  if (a?.description !== undefined) out.description = String(a.description ?? '').trim().slice(0, 2000);
  if (a?.price !== undefined) {
    const n = Number(a.price);
    if (!Number.isFinite(n) || n < 0) throw new Error('Price must be a number, 0 or more.');
    out.price = Math.round(n * 100) / 100;
  }
  if (a?.stock !== undefined) {
    const n = Number(a.stock);
    if (!Number.isInteger(n) || n < 0) throw new Error('Stock must be a whole number, 0 or more.');
    out.stock = n;
  }
  if (a?.active !== undefined) out.active = !!a.active;
  if (!partial) {
    if (!out.name) throw new Error('A new product needs a name.');
    if (out.price === undefined) throw new Error('A new product needs a price.');
    if (out.stock === undefined) out.stock = 0;
  } else if (!Object.keys(out).some((k) => k !== 'sku')) throw new Error('Say what to change: name, price, stock, category, unit, description or active.');
  return out;
}
