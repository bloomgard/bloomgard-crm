import { authenticate, db } from '@/lib/agent/core';
import { generatePassword } from '@/lib/users';
import { audit } from '@/lib/security/audit';
import { clearGuard, revokeAllSessions } from '@/lib/security/loginGuard';

/** Admins and Managers reset the password of someone in their own workspace. Identity comes from the session. */
export async function POST(request: Request) {
  const ctx = await authenticate(request);
  if (!ctx) return Response.json({ success: false, error: 'Not signed in' }, { status: 401 });
  if (!ctx.isManager) {
    const { noteDenial } = await import('@/lib/security/alerts');
    await noteDenial({ request, status: 403, ctx, reason: 'password reset needs a manager' });
    return Response.json({ success: false, error: 'Permission denied' }, { status: 403 });
  }
  let body: any;
  try { body = await request.json(); } catch { return Response.json({ success: false, error: 'Bad request' }, { status: 400 }); }
  const { data: target } = await db.from('profiles').select('tenant_id, role').eq('id', body?.userId).maybeSingle();
  if (!target || target.tenant_id !== ctx.tenantId) return Response.json({ success: false, error: 'Target user not found in this workspace' }, { status: 404 });
  if (target.role === 'admin' && ctx.role !== 'admin') return Response.json({ success: false, error: 'Only an Admin can reset an Admin.' }, { status: 403 });
  const newPassword = generatePassword();
  const { error } = await db.auth.admin.updateUserById(body.userId, { password: newPassword });
  if (error) return Response.json({ success: false, error: error.message }, { status: 500 });
  // the old password's sessions end, and any lock from wrong passwords is lifted
  const revoked = await revokeAllSessions(body.userId).catch(() => ({ server: false, database: false }));
  await clearGuard(ctx.tenantId, body.userId).catch(() => null);
  const { data: who } = await db.from('profiles').select('email').eq('id', body.userId).maybeSingle();
  await audit({
    tenantId: ctx.tenantId, action: 'team.password_reset', outcome: 'success', severity: 'high', request,
    actor: { id: ctx.userId, email: ctx.email, role: ctx.role }, target: { type: 'user', id: body.userId, label: who?.email || null },
    detail: { sessions_ended: revoked.server, refresh_tokens_ended: revoked.database },
  });
  return Response.json({ success: true, newPassword }, { headers: { 'Cache-Control': 'no-store' } });
}
