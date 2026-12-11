import { withCtx } from '@/lib/platform/route';
import { deleteRec, getRec, replaceRec } from '@/lib/platform/store';
import { keepVersion, pickVersion, validateWorkflow, validationEnv } from '@/lib/platform/workflows';
import { describeWorkflow } from '@/lib/platform/workflowTemplates';
import type { WorkflowData } from '@/lib/platform/types';

const shape = (r: any) => ({ id: r.id, name: r.title, created_at: r.created_at, ...r.data, sentence: describeWorkflow(r.data) });

/** GET one automation. */
export const GET = withCtx(async (ctx, _req, _body, params) => {
  const rec = await getRec<WorkflowData>(ctx.tenantId, 'workflow', params.id);
  if (!rec) throw new Error('No such automation.');
  return { workflow: shape(rec) };
});

/**
 * PATCH (managers): `{ enabled }` to switch it on or off, `{ name }` to rename, `{ workflow }` to
 * replace its trigger, conditions and steps, `{ restore: 'original' | n }` to put back an earlier
 * version. Run counts and its author are kept; every change keeps the version it replaced.
 */
export const PATCH = withCtx(async (ctx, _req, body, params) => {
  const rec = await getRec<WorkflowData>(ctx.tenantId, 'workflow', params.id);
  if (!rec) throw new Error('No such automation.');
  const cur = rec.data;
  let next: WorkflowData = { ...cur };
  let name = body?.name != null ? String(body.name).trim().slice(0, 120) : undefined;
  let wf = body?.workflow;
  if (body?.restore != null) {
    const v = pickVersion(cur, body.restore);
    wf = { trigger: v.trigger, conditions: v.conditions, actions: v.actions };
    name = v.name;
  }
  if (wf) {
    next = validateWorkflow({ ...wf, enabled: wf.enabled ?? cur.enabled, created_by: cur.created_by, source: cur.source, runs: cur.runs, last_run_at: cur.last_run_at, last_checked_at: cur.last_checked_at }, await validationEnv(ctx.tenantId));
  }
  if (typeof body?.enabled === 'boolean') next.enabled = body.enabled;
  next.updated_at = new Date().toISOString();
  if (name === '') throw new Error('Give the automation a name.');
  Object.assign(next, keepVersion(rec, ctx.email, { name, data: next }));
  await replaceRec<WorkflowData>(ctx.tenantId, 'workflow', rec.id, next, name);
  return { workflow: shape({ ...rec, title: name ?? rec.title, data: next }) };
}, { managerOnly: true });

/** DELETE (managers). Its run history is kept. */
export const DELETE = withCtx(async (ctx, _req, _body, params) => {
  const rec = await getRec<WorkflowData>(ctx.tenantId, 'workflow', params.id);
  if (!rec) throw new Error('No such automation.');
  await deleteRec(ctx.tenantId, 'workflow', rec.id);
  return { ok: true };
}, { managerOnly: true });
