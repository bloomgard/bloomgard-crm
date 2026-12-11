import crypto from 'crypto';
import { db } from '@/lib/agent/core';
import { findIntegration, validateUrl } from '@/lib/platform/plugins';
import { installAutomations, saveConfig, SHEET_NAME, type Scope } from '@/lib/platform/ecommerce';
import { sealSecret } from '@/lib/crypto/secrets';

export const maxDuration = 60;

/**
 * Bloomgard for eCommerce → CMA. Authorization: Bearer <the e-commerce connection key>.
 *   GET                                        → { workspace, scopes, automations }
 *   POST { action: 'inventory', columns, rows }   writes the "Shop inventory" datasheet     (inventory)
 *   POST { action: 'automations' }                creates the shop automations once, switched off, and asks for
 *                                                 them to be switched on in Permissions → { automations, pending, request_id }
 *   POST { action: 'webhook', url }               where stage changes are sent → { secret } (stages)
 *   POST { action: 'api', url }                   BeC-P's address for this site, so Bloomgard AI can read the shop
 *                                                 and, once a person confirms, change products → { secret };
 *                                                 url null when the shop owner switches that off
 *                                                 (signs every CMA request; see lib/platform/shopApi.ts)
 */
const fail = (error: string, status = 400) => Response.json({ error }, { status });
const connection = (request: Request) => findIntegration((request.headers.get('authorization') || '').replace(/^Bearer\s+/i, '').trim());

export async function GET(request: Request) {
  const c = await connection(request);
  if (!c) return fail('Invalid or disabled connection key.', 401);
  const { data: tenant } = await db.from('tenants').select('company_name').eq('id', c.tenantId).maybeSingle();
  return Response.json({ workspaceId: c.tenantId, workspace: tenant?.company_name || '', scopes: c.config.scopes || [], automations: c.config.automations || {} });
}

export async function POST(request: Request) {
  const c = await connection(request);
  if (!c) return fail('Invalid or disabled connection key.', 401);
  let body: any;
  try { body = await request.json(); } catch { return fail('Send a JSON body.'); }
  if (body?.action === 'api') {
    // the CMA calling BeC-P, as the signed-in person: nothing here changes the workspace, so no permission
    try {
      // no url: the shop owner switched Bloomgard AI off in BeC-P
      if (!body.url) { await saveConfig(c.tenantId, { api_url: null, api_secret: null }); return Response.json({ ok: true }); }
      const url = validateUrl('webhook', String(body.url || ''));
      const secret = `bga_${crypto.randomBytes(24).toString('base64url')}`;
      await saveConfig(c.tenantId, { api_url: url, api_secret: sealSecret(secret, `${c.tenantId}:plugin:ecommerce:api_secret`) });
      return Response.json({ ok: true, secret });
    } catch (e: any) { return fail(e.message || 'Could not do that.'); }
  }
  const needs: Record<string, Scope> = { inventory: 'inventory', automations: 'automations', webhook: 'stages' };
  const scope = needs[body?.action];
  if (!scope) return fail('Unknown action.');
  if (!(c.config.scopes || []).includes(scope)) return fail(`This connection has no "${scope}" permission. A manager can change it in Settings → Plugins.`, 403);

  try {
    const { systemCtx } = await import('@/lib/platform/ctx');
    const ctx = await systemCtx(c.tenantId);

    if (body.action === 'inventory') {
      if (!Array.isArray(body.columns) || !Array.isArray(body.rows)) return fail('Send columns and rows.');
      const { createSheet, saveTable, listSheets } = await import('@/lib/datasheets');
      // only ever the sheet this connection made itself
      let id: string | undefined = (await listSheets(c.tenantId)).find((s) => s.id === c.config.sheet_id)?.id;
      if (!id) {
        const taken = (await listSheets(c.tenantId)).some((s) => !s.folder && s.name.toLowerCase() === SHEET_NAME.toLowerCase());
        if (taken) return fail(`Company data already has a "${SHEET_NAME}" sheet. Rename or delete it first.`, 409);
        id = (await createSheet(ctx, { name: SHEET_NAME, columns: body.columns, rows: body.rows, description: 'Live prices and stock from the website shop. Overwritten automatically.', use_when: 'an email asks about a product, price, stock, availability, order or delivery' })).id;
        await saveConfig(c.tenantId, { sheet_id: id });
      }
      const out = await saveTable(ctx, id!, body.columns, body.rows);
      return Response.json({ ok: true, rows: out.rows });
    }

    if (body.action === 'automations') {
      const out = await installAutomations(c.tenantId, ctx.email, c.config.automations || {});
      return Response.json({ ok: true, automations: out.ids, pending: !!out.request_id, request_id: out.request_id });
    }

    const url = validateUrl('webhook', String(body.url || ''));
    const secret = `bgs_${crypto.randomBytes(24).toString('base64url')}`;
    await saveConfig(c.tenantId, { url, secret: sealSecret(secret, `${c.tenantId}:plugin:ecommerce:secret`) });
    return Response.json({ ok: true, secret });
  } catch (e: any) {
    return fail(e.message || 'Could not do that.');
  }
}
