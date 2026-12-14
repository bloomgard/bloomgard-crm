import { withCtx } from '@/lib/platform/route';
import { removeMember, setMemberAccess, setMemberRole } from '@/lib/users';
import { audit } from '@/lib/security/audit';
import { revokeAllSessions } from '@/lib/security/loginGuard';
import { db } from '@/lib/agent/core';

/**
 * Team changes, checked on the server against the caller's own sign-in and workspace.
 * PATCH  { user_id, role }  — change someone's role (admins: any; managers: agents and managers)
 * PATCH  { user_id, access: { quotes?: own|view_all|edit_all, company?: none|read|write } } — what an agent may see (admins)
 * DELETE { user_id }        — remove someone: sign-in blocked, sessions ended, off the team, their work stays
 * Every change is in the security log, with who made it and what it was before.
 */
const before = async (id: string) => (await db.from('profiles').select('email, role, access').eq('id', id).maybeSingle()).data;

export const PATCH = withCtx(async (ctx, req, body) => {
  const caller = { tenantId: ctx.tenantId, userId: ctx.userId, role: ctx.role };
  const actor = { id: ctx.userId, email: ctx.email, role: ctx.role };
  const id = String(body?.user_id || '');
  const was = await before(id);
  if (body?.access && typeof body.access === 'object') {
    const out = await setMemberAccess(caller, id, body.access);
    await audit({ tenantId: ctx.tenantId, action: 'team.access_changed', outcome: 'success', severity: 'medium', request: req, actor, target: { type: 'user', id, label: was?.email }, detail: { from: was?.access || null, to: body.access } });
    return out;
  }
  const out = await setMemberRole(caller, id, String(body?.role || ''));
  await audit({
    tenantId: ctx.tenantId, action: 'team.role_changed', outcome: 'success', severity: String(out.role) === 'admin' || was?.role === 'admin' ? 'high' : 'medium',
    request: req, actor, target: { type: 'user', id, label: was?.email }, detail: { from: was?.role || null, to: out.role },
  });
  return out;
}, { managerOnly: true });

export const DELETE = withCtx(async (ctx, req, body) => {
  const id = String(body?.user_id || '');
  const was = await before(id);
  const out = await removeMember({ tenantId: ctx.tenantId, userId: ctx.userId, role: ctx.role }, id);
  await revokeAllSessions(id).catch(() => null);
  await audit({ tenantId: ctx.tenantId, action: 'team.member_removed', outcome: 'success', severity: 'high', request: req, actor: { id: ctx.userId, email: ctx.email, role: ctx.role }, target: { type: 'user', id, label: was?.email }, detail: { role: was?.role || null } });
  return out;
}, { managerOnly: true });
