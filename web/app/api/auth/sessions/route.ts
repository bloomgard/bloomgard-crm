import { withCtx } from '@/lib/platform/route';
import { db } from '@/lib/agent/core';
import { audit } from '@/lib/security/audit';
import { revokeAllSessions } from '@/lib/security/loginGuard';

/**
 * Sign out elsewhere.
 *   POST { scope: 'others' }  every other device; this one stays signed in
 *   POST { scope: 'global' }  everywhere, this device too
 * Supabase deletes the sessions, so their refresh tokens stop working at once; the server also
 * refuses their remaining access tokens.
 */
export const POST = withCtx(async (ctx, req, body) => {
  const scope = body?.scope === 'global' ? 'global' : 'others';
  const token = (req.headers.get('authorization') || '').replace(/^Bearer\s+/i, '').trim();
  const { error } = await db.auth.admin.signOut(token, scope);
  if (error) throw new Error(error.message);
  if (scope === 'global') await revokeAllSessions(ctx.userId);
  await audit({
    tenantId: ctx.tenantId, action: scope === 'global' ? 'auth.sessions.revoked_all' : 'auth.sessions.revoked_others',
    outcome: 'success', severity: 'medium', request: req, actor: { id: ctx.userId, email: ctx.email, role: ctx.role },
  });
  return { signed_out: scope };
});
