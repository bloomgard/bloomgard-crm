import { withCtx } from '@/lib/platform/route';
import {
  catalog, catalogEntry, listPlugins, redact, upsertPlugin, issueInboundToken, testPlugin, PLUGIN_EVENTS,
} from '@/lib/platform/plugins';
import { changeScopes, issueEcommerceToken, pendingAutomationRequest, pendingScopeRequests, SCOPES } from '@/lib/platform/ecommerce';
import type { PluginType } from '@/lib/platform/types';
import { appCard, disconnectApp, issueAppKey, listApps, setGrant, tryAppTool } from '@/lib/platform/apps';

/**
 * GET: every plugin type with this workspace's state (secrets redacted). Anyone in the workspace.
 * POST (managers and admins):
 *   { type, enabled?, config?, events? }           create or update
 *   { type: 'webhook' | 'slack', action: 'test' }   send one sample delivery, returns { ok, detail }
 *   { type: 'inbound_api', action: 'rotate' }       issue a new token, returned once as { token }
 *   { type: 'app', action: 'key', id? }             a key for a new plugin (or a fresh one for plugin id), once as { token }
 *   { type: 'app', action: 'disconnect', id }       key, secret and grants gone; its automations off
 *   { type: 'app', action: 'grant', id, key, on }   admins: switch one thing a plugin asks for on or off
 *   { type: 'app', action: 'try', id, tool, input } admins: run one of its read tools and see the answer
 */
export const GET = withCtx(async (ctx) => {
  const mine = await listPlugins(ctx.tenantId);
  return {
    can_manage: ctx.isManager,
    events: PLUGIN_EVENTS,
    scopes: SCOPES,
    is_admin: ctx.role === 'admin' || ctx.role === 'super_admin',
    ecommerce_pending: (await pendingScopeRequests(ctx.tenantId)).map((t) => ({ id: t.id, scopes: t.data.action?.payload?.scopes || [], by: t.data.created_by || null })),
    ecommerce_automations_pending: await pendingAutomationRequest(ctx.tenantId).then((t) => t ? { id: t.id, names: String(t.data.action?.summary || '').split('; ').filter(Boolean) } : null),
    apps: await Promise.all((await listApps(ctx.tenantId)).filter((a) => a.data.enabled).map(appCard)),
    plugins: catalog().map((c) => {
      const p = mine.find((x) => x.data.type === c.type) || null;
      return { ...c, state: redact(p) };
    }),
  };
});

export const POST = withCtx(async (ctx, _req, body) => {
  if (body?.type === 'app') {
    const id = body.id ? String(body.id) : undefined;
    if (body.action === 'key') return issueAppKey(ctx, id);
    if (!id) throw new Error('Say which plugin.');
    if (body.action === 'disconnect') { await disconnectApp(ctx, id); return { ok: true }; }
    if (body.action === 'grant') return setGrant(ctx, id, String(body.key || ''), body.on === true);
    if (body.action === 'try') return tryAppTool(ctx, id, String(body.tool || ''), body.input || {});
    throw new Error('Unknown action.');
  }
  const type = String(body?.type || '') as PluginType;
  const entry = catalogEntry(type);
  if (!entry) throw new Error(`Unknown plugin "${body?.type}".`);

  if (body.action === 'test') {
    return testPlugin(ctx.tenantId, type, ctx.email);
  }
  if (type === 'ecommerce' && (body.action === 'rotate' || body.action === 'scopes')) {
    const admin = ctx.role === 'admin' || ctx.role === 'super_admin';
    if (body.action === 'scopes') return changeScopes(ctx, body.scopes);
    // a manager's key starts with no permissions; what they picked waits for an admin
    const token = await issueEcommerceToken(ctx.tenantId, body.scopes, admin);
    const pending = admin ? null : await changeScopes(ctx, body.scopes);
    return { token, ...(pending ? { pending: true, request_id: pending.request_id } : {}) };
  }
  if (body.action === 'rotate') {
    if (type !== 'inbound_api') throw new Error('Only the Inbound API has a token to rotate.');
    const token = await issueInboundToken(ctx.tenantId);
    return { token };
  }
  if ((type === 'inbound_api' || type === 'ecommerce') && body.enabled === true) {
    throw new Error('Generate a token to switch the Inbound API on.');
  }
  const rec = await upsertPlugin(ctx.tenantId, type, {
    enabled: typeof body.enabled === 'boolean' ? body.enabled : undefined,
    config: body.config && typeof body.config === 'object' ? body.config : undefined,
    events: Array.isArray(body.events) ? body.events : undefined,
  });
  // disconnecting the older shop connection switches its automations off, as for any plugin: a shop
  // moved to the plugin framework would otherwise answer the same customer twice
  if (type === 'ecommerce' && body.enabled === false) {
    const { updateRec } = await import('@/lib/platform/store');
    for (const id of Object.values(rec.data.config?.automations || {}) as string[]) await updateRec(ctx.tenantId, 'workflow', id, { enabled: false }).catch(() => {});
  }
  return { plugin: redact(rec) };
}, { managerOnly: true });
