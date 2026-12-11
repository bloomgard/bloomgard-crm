import { db } from '@/lib/agent/core';
import { findIntegration, findTenantByInboundToken } from '@/lib/platform/plugins';
import { findApp, requirePerm } from '@/lib/platform/apps';

export const maxDuration = 30;

/**
 * Inbound API: a website enquiry form or another system creates a quote in a workspace.
 *   POST /api/public/quotes
 *   Authorization: Bearer <token from Settings → Plugins → Inbound API>
 *   {
 *     client_name, client_email?, contact_person?, phone?, address?, message?,
 *     items?: [{ item_code?, item_name?, quantity?, rate?, uom? }],   // rate: the price on your site; else the catalogue's
 *     reference?,   // your own id for it, e.g. the website order number
 *     status?,      // one of the workspace's stages (e.g. "Approved" for a paid order); Inquiry by default
 *     tag?          // colour tag: orange (default), blue, red, yellow, green, purple, white, black
 *   }
 * → 200 { qn_number, quote_id, items, status, tag }. Items are matched to the catalogue the same way an
 * enquiry email is. Call it from your website's server, never from code in the shopper's browser:
 * the token would be visible to anyone who opens the page.
 */
const EMAIL_RE = /^[^\s@<>"']+@[^\s@<>"']+\.[^\s@<>"']+$/;
const hits = new Map<string, number[]>();   // per-token request times, for a simple 30-per-minute limit

function limited(key: string) {
  const now = Date.now();
  const recent = (hits.get(key) || []).filter((t) => now - t < 60_000);
  recent.push(now);
  hits.set(key, recent);
  if (hits.size > 5000) hits.clear();
  return recent.length > 30;
}

const bad = (error: string, status = 400) => Response.json({ error }, { status });
const str = (v: any, max = 300) => String(v ?? '').trim().slice(0, max);

export async function POST(request: Request) {
  const token = (request.headers.get('authorization') || '').replace(/^Bearer\s+/i, '').trim();
  const shop = await findIntegration(token);
  if (shop && !shop.config.scopes?.includes('orders')) return bad('This connection has no "orders" permission.', 403);
  // a plugin from any company, with the "quotes.create" permission an admin approved
  const app = shop ? null : await findApp(token);
  if (app) { try { requirePerm(app, 'quotes.create'); } catch (e: any) { return bad(e.message, 403); } }
  const tenantId = shop?.tenantId || app?.tenant_id || await findTenantByInboundToken(token);
  if (!tenantId) return bad('Invalid or disabled API token.', 401);
  if (limited(token)) return bad('Too many requests. Try again in a minute.', 429);

  const raw = await request.text();
  if (app) {
    const { verifyAppCall } = await import('@/lib/platform/apps');
    try { await verifyAppCall(app, request, raw); } catch (e: any) { return bad(e.message, e.status || 401); }
  }
  let body: any;
  try { body = JSON.parse(raw); } catch { return bad('Send a JSON body.'); }
  const client_name = str(body?.client_name, 200);
  if (!client_name) return bad('client_name is required.');
  const client_email = str(body?.client_email, 200);
  if (client_email && !EMAIL_RE.test(client_email)) return bad(`"${client_email}" is not a valid email address.`);
  if (body.items != null && !Array.isArray(body.items)) return bad('items must be a list.');
  const items = (body.items || []).slice(0, 100).map((i: any) => {
    const rate = Number(i?.rate ?? i?.price);
    return {
      item_code: str(i?.item_code, 100), item_name: str(i?.item_name, 200), quantity: Number(i?.quantity) || 0,
      ...(Number.isFinite(rate) && rate > 0 ? { item_rate: rate, item_br: rate * (Number(i?.quantity) || 0) } : {}),
      ...(i?.uom ? { uom: str(i.uom, 20) } : {}),
    };
  }).filter((i: any) => i.item_code || i.item_name);
  const message = str(body?.message, 4000);
  const reference = str(body?.reference, 120);

  const { toTag, TAGS } = await import('@/lib/tags');
  if (body?.tag != null && body.tag !== '' && !toTag(body.tag)) return bad(`tag must be one of: ${TAGS.join(', ')}.`);
  let status: string | null = null;
  if (body?.status) {
    const { metaPlan } = await import('@/lib/agent/core');
    const stages = (await metaPlan(tenantId)).statuses;
    status = stages.find((x: string) => x.toLowerCase() === str(body.status, 60).toLowerCase()) || null;
    if (!status) return bad(`status must be one of this workspace's stages: ${stages.join(', ')}.`);
  }

  // a plugin may attach links (its bill, a tracking page): shown on the quote, read by Bloomgard AI
  // (a link that is not usable is left out and named in links_refused: the order still gets its quote)
  let links: any[] = [], linksRefused: string[] = [];
  if (app && body?.links != null) {
    const { cleanLinks } = await import('@/lib/platform/apps');
    ({ links, refused: linksRefused } = cleanLinks(body.links, app.data.config.manifest?.name || 'Plugin'));
  }

  // a plugin repeats a request it got no answer to: give it the quote it already made
  const via = shop ? 'ecommerce' : app ? `app:${app.data.config.app_id}` : '';
  const site = via ? str(body?.site_id, 60) : '';
  if (via && reference) {
    const { data: had } = await db.from('quotations').select('id, qn_number, status').eq('tenant_id', tenantId)
      .eq('custom_metadata->>integration', via).eq('custom_metadata->>integration_site', site).eq('custom_metadata->>reference', reference).limit(1);
    if (had?.[0]) return Response.json({ qn_number: had[0].qn_number, quote_id: had[0].id, status: had[0].status, existed: true });
  }

  const analysis = {
    summary: message ? `Enquiry received through the Inbound API: ${message.slice(0, 500)}` : 'Enquiry received through the Inbound API.',
    lead_gen_quote: {
      'Client Information': [{ client_name, email_id: client_email, contact_person: str(body?.contact_person, 200), phone_number: str(body?.phone, 50), billing_address: str(body?.address, 400) }],
      Products: items,
    },
  };

  // owned by the workspace's first admin, so it shows up for a real person rather than nobody
  const { systemCtx } = await import('@/lib/platform/ctx');
  const owner = (await systemCtx(tenantId).catch(() => null))?.email || null;
  const { createQuoteFromAnalysis } = await import('@/lib/quoteFromEmail');
  let out: any;
  try { out = await createQuoteFromAnalysis({ tenantId, analysis, agentEmail: owner, source: 'inbound_api', tag: body?.tag || null, status, reference: reference || null, extraMeta: via ? { integration: via, integration_site: site, ...(links.length ? { plugin_links: links } : {}) } : undefined }); }
  catch (e: any) { return bad(e.message || 'Could not create the quote.', 500); }

  // record where it came from (the enquiry route labels everything as an inbound email)
  const { data: q } = await db.from('quotations').select('custom_metadata').eq('id', out.quoteId).eq('tenant_id', tenantId).single();
  await db.from('quotations').update({ custom_metadata: { ...(q?.custom_metadata || {}), source: 'inbound_api', source_message: message || null } }).eq('id', out.quoteId).eq('tenant_id', tenantId);
  await db.from('status_logs').update({ comments: `Quote created from the Inbound API${reference ? ` (reference ${reference})` : ''}.` })
    .eq('quotation_id', out.quoteId).like('comments', 'Quote auto-created from inbound email%');

  // quote.created is emitted by the enquiry route itself, once
  return Response.json({ qn_number: out.qn_number, quote_id: out.quoteId, items: out.itemCount, status: status || 'Inquiry', tag: toTag(body?.tag) || 'orange',
    ...(linksRefused.length ? { links_refused: linksRefused } : {}) });
}
