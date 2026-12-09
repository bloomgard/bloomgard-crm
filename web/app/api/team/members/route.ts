import { withCtx } from '@/lib/platform/route';
import { removeMember, setMemberAccess, setMemberRole } from '@/lib/users';

/**
 * Team changes, checked on the server against the caller's own sign-in and workspace.
 * PATCH  { user_id, role }  — change someone's role (admins: any; managers: agents and managers)
 * PATCH  { user_id, access: { quotes?: own|view_all|edit_all, company?: none|read|write } } — what an agent may see (admins)
 * DELETE { user_id }        — remove someone: sign-in blocked, off the team, their work stays
 */
export const PATCH = withCtx(async (ctx, _req, body) => {
  const caller = { tenantId: ctx.tenantId, userId: ctx.userId, role: ctx.role };
  if (body?.access && typeof body.access === 'object') return setMemberAccess(caller, String(body?.user_id || ''), body.access);
  return setMemberRole(caller, String(body?.user_id || ''), String(body?.role || ''));
}, { managerOnly: true });

export const DELETE = withCtx(async (ctx, _req, body) =>
  removeMember({ tenantId: ctx.tenantId, userId: ctx.userId, role: ctx.role }, String(body?.user_id || '')), { managerOnly: true });
