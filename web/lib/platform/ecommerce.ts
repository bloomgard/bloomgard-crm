import crypto from 'crypto';
import { createRec, getRec, listRecs, updateRec } from './store';
import { getPlugin } from './plugins';
import type { PluginData, TaskData, WorkflowData } from './types';
import type { AgentCtx } from '@/lib/agent/core';

/**
 * Bloomgard for eCommerce (BeC-P): the only door between a company's websites and this workspace.
 * Websites never call the CMA; BeC-P does, with its own key, and a manager chooses what that key may
 * do. It can only add website orders, keep one datasheet, set up the automations below and be told
 * the stage of the quotes it made. It cannot read quotes, email, customers or other company data.
 */
export const SCOPES = [
  { id: 'orders', label: 'Create quotes from website orders and enquiries' },
  { id: 'inventory', label: 'Keep a "Shop inventory" datasheet up to date, for Bloomgard AI' },
  { id: 'automations', label: 'Set up and run the shop automations (these email customers)' },
  { id: 'stages', label: 'Be told when the stage of a website order changes' },
] as const;
export type Scope = (typeof SCOPES)[number]['id'];

export const SHEET_NAME = 'Shop inventory';
const sha256 = (s: string) => crypto.createHash('sha256').update(s).digest('hex');

const pick = (scopes: unknown) => SCOPES.map((s) => s.id).filter((id) => Array.isArray(scopes) && scopes.includes(id));

/**
 * A new key. An admin's choice of permissions applies at once; a manager's waits on the Permissions
 * list for an admin, and the key starts with none (it can still say which workspace it is in).
 */
export async function issueEcommerceToken(tenantId: string, scopes: unknown, grant = true): Promise<string> {
  const chosen = pick(scopes);
  if (!chosen.length) throw new Error('Pick at least one permission.');
  const picked = grant ? chosen : [];
  const token = `bgk_${crypto.randomBytes(24).toString('base64url')}`;
  const cur = await getPlugin(tenantId, 'ecommerce');
  // a new key keeps what was already set up (sheet, automations, address)
  const config = { ...(cur?.data.config || {}), token_hash: sha256(token), token_last4: token.slice(-4), scopes: picked, issued_at: new Date().toISOString() };
  const data: PluginData = { type: 'ecommerce', enabled: true, config, last_delivery: cur?.data.last_delivery ?? null };
  if (cur) await updateRec<PluginData>(tenantId, 'plugin', cur.id, data);
  else await createRec<PluginData>(tenantId, 'plugin', 'ecommerce', data);
  return token;
}

export async function saveConfig(tenantId: string, patch: Record<string, unknown>) {
  const cur = await getPlugin(tenantId, 'ecommerce');
  if (!cur) throw new Error('Not connected.');
  await updateRec<PluginData>(tenantId, 'plugin', cur.id, { config: { ...cur.data.config, ...patch } });
}

type Flow = { key: string; name: string; workflow: Omit<WorkflowData, 'enabled'> };

const base = { conditions: [], source: 'template' as const };
export const SHOP_AUTOMATIONS: Flow[] = [
  {
    key: 'order_confirmed', name: 'Shop: email the quote and plan dispatch',
    workflow: { ...base, trigger: { type: 'webhook.in' }, actions: [
      { type: 'send_quote_link', params: { subject: 'Your order {{order_no}}', message: 'Dear {{contact}},\n\nThank you for order {{order_no}}. Your invoice: {{invoice_url}}\n\nYour quotation {{qn}} for {{amount}} is here:' } },
      { type: 'create_task', params: { title: 'Pack and ship {{order_no}} · {{client}}', assign_to: 'owner', due_in_days: 1 } },
    ] },
  },
  {
    key: 'order_shipped', name: 'Shop: tell the customer it has shipped',
    workflow: { ...base, trigger: { type: 'webhook.in' }, actions: [
      { type: 'send_email', params: { to: 'client', subject: 'Order {{order_no}} has shipped', body: 'Dear {{contact}},\n\nYour order {{order_no}} is on its way.\nTracking: {{tracking}}\n\nRegards' } },
    ] },
  },
  {
    key: 'order_cancelled', name: 'Shop: confirm a cancellation',
    workflow: { ...base, trigger: { type: 'webhook.in' }, actions: [
      { type: 'send_email', params: { to: 'client', subject: 'Order {{order_no}} is cancelled', body: 'Dear {{contact}},\n\nOrder {{order_no}} has been cancelled. If you paid online, we will refund it.\n\nRegards' } },
    ] },
  },
  {
    key: 'enquiry_received', name: 'Shop: send a quote for a website enquiry',
    workflow: { ...base, trigger: { type: 'webhook.in' }, actions: [
      { type: 'send_quote_link', approval: true, params: { subject: 'Your quotation {{qn}}', message: 'Dear {{contact}},\n\nThank you for your enquiry. Your quotation {{qn}} for {{amount}} is here:' } },
    ] },
  },
  {
    // waits in Permissions until someone switches that off in Automations; only for website orders,
    // so it never drafts for the workspace's other client mail
    key: 'email_reply', name: 'Shop: AI replies to client emails from the inventory',
    workflow: { ...base, conditions: [{ field: 'source', op: 'eq', value: 'website' }], trigger: { type: 'email.received' }, actions: [
      { type: 'ai_reply', approval: true, params: { datasheet: SHEET_NAME, instructions: 'For questions about products, price or stock, use only the Shop inventory datasheet.' } },
    ] },
  },
];

/** Create the shop automations once each. One a person edited or switched off is left as it is. */
export async function installAutomations(tenantId: string, createdBy: string, installed: Record<string, string>) {
  const { validateWorkflow, validationEnv } = await import('./workflows');
  const env = await validationEnv(tenantId);
  const ids = { ...installed };
  for (const flow of SHOP_AUTOMATIONS) {
    if (ids[flow.key] && await getRec<WorkflowData>(tenantId, 'workflow', ids[flow.key])) continue;
    const w = validateWorkflow({ ...structuredClone(flow.workflow), enabled: true, created_by: createdBy, runs: 0, last_run_at: null }, env);
    ids[flow.key] = (await createRec<WorkflowData>(tenantId, 'workflow', flow.name, w)).id;
  }
  await saveConfig(tenantId, { automations: ids });
  return ids;
}

const isAdmin = (role: string) => role === 'admin' || role === 'super_admin';
const label = (ids: string[]) => ids.map((id) => SCOPES.find((s) => s.id === id)?.label || id);

/** Open requests on the Permissions list to change what BeC-P may do. */
export async function pendingScopeRequests(tenantId: string) {
  const tasks = await listRecs<TaskData>(tenantId, 'task', { limit: 300 });
  return tasks.filter((t) => t.data.status === 'open' && t.data.action?.kind === 'ecommerce_scopes');
}

/**
 * Change what the connection may do without a new key. An admin's change applies now; a manager's
 * goes on the Permissions list (replacing any request still open) for an admin to approve.
 */
export async function changeScopes(ctx: AgentCtx, scopes: unknown): Promise<{ applied: boolean; scopes: string[]; request_id?: string }> {
  const chosen = pick(scopes);
  const cur = await getPlugin(ctx.tenantId, 'ecommerce');
  if (!cur?.data.enabled) throw new Error('Make a key first.');
  if (isAdmin(ctx.role)) {
    await saveConfig(ctx.tenantId, { scopes: chosen });
    return { applied: true, scopes: chosen };
  }
  if (!chosen.length) throw new Error('Pick at least one permission, or disconnect.');
  const { decideTask, createTask } = await import('./tasks');
  for (const t of await pendingScopeRequests(ctx.tenantId)) await decideTask(ctx, t.id, 'dismiss').catch(() => {});
  const was: string[] = cur.data.config.scopes || [];
  const task = await createTask(ctx.tenantId, {
    title: 'Bloomgard for eCommerce: change what it may do',
    type: 'approval', source: 'user', source_label: 'Plugins: Bloomgard for eCommerce', created_by: ctx.email,
    note: `Asked by ${ctx.email}. Only an admin can approve this.`,
    action: {
      kind: 'ecommerce_scopes', title: 'Give Bloomgard for eCommerce these permissions',
      summary: label(chosen).join('; '),
      details: [['Now', label(was).join('; ') || 'nothing'], ['After', label(chosen).join('; ')]],
      payload: { scopes: chosen },
    },
  });
  return { applied: false, scopes: was, request_id: task.id };
}

/** Approve on the Permissions list. Only an admin may; the connection must still exist. */
export async function approveScopes(ctx: AgentCtx, payload: any): Promise<{ message: string }> {
  if (!isAdmin(ctx.role)) throw new Error('Only an admin can change what Bloomgard for eCommerce may do. That is not allowed for your role.');
  const cur = await getPlugin(ctx.tenantId, 'ecommerce');
  if (!cur?.data.enabled) throw new Error('Bloomgard for eCommerce is not connected any more.');
  const chosen = pick(payload?.scopes);
  await saveConfig(ctx.tenantId, { scopes: chosen });
  return { message: `Bloomgard for eCommerce may now: ${label(chosen).join('; ') || 'nothing'}.` };
}
