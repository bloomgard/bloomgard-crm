import { withCtx } from '@/lib/platform/route';
import { db } from '@/lib/agent/core';

/**
 * The workspace's own name (Your Profile → Company Name). Only an admin renames it. Its email
 * addresses stay as they are: mail keeps arriving on the same routing address.
 * PATCH { company_name }
 */
export const PATCH = withCtx(async (ctx, _req, body) => {
  if (ctx.role !== 'admin') throw new Error('Only an admin can rename the workspace. That is not allowed for your role.');
  const name = String(body?.company_name ?? '').replace(/\s+/g, ' ').trim();
  if (name.length < 2) throw new Error('Enter the company name.');
  if (name.length > 80) throw new Error('Keep the company name under 80 characters.');
  const { error } = await db.from('tenants').update({ company_name: name }).eq('id', ctx.tenantId);
  if (error) throw new Error(error.message);
  await db.from('tenant_schemas').update({ company_name: name }).eq('tenant_id', ctx.tenantId);
  return { ok: true, company_name: name };
});
