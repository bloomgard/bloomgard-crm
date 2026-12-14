import { withCtx } from '@/lib/platform/route';
import { db, mfaRequiredFor } from '@/lib/agent/core';
import { audit } from '@/lib/security/audit';
import { raise } from '@/lib/security/alerts';
import { loadGuard, revokeAllSessions, saveGuard, withAccountLock } from '@/lib/security/loginGuard';
import { MFA_POLICY, mfaAfterFailure, mfaAssess, removeAllFactors, removeOwnFactor, verifyCode } from '@/lib/security/mfa';

/**
 * Two-step sign-in.
 *   POST { action: 'verify', code, factor_id? }  check a code (also finishes setting up a new factor); returns the stronger session
 *   POST { action: 'remove', factor_id }         turn it off for yourself (needs a session that passed it)
 *   POST { action: 'reset_member', user_id }      an admin clears a teammate's factors (a lost phone)
 */
const tokenOf = (req: Request) => (req.headers.get('authorization') || '').replace(/^Bearer\s+/i, '').trim();

async function factorsOf(userId: string) {
  const { data } = await db.auth.admin.getUserById(userId);
  return (data?.user?.factors || []) as Array<{ id: string; status: string; factor_type: string; friendly_name?: string }>;
}

export const POST = withCtx(async (ctx, req, body) => {
  const action = String(body?.action || '');
  const actor = { id: ctx.userId, email: ctx.email, role: ctx.role };

  if (action === 'verify') {
    const code = String(body?.code || '').replace(/\s+/g, '');
    if (!/^\d{6}$/.test(code)) throw new Error('Enter the six-digit code from your authenticator app.');
    const factors = await factorsOf(ctx.userId);
    const factor = body?.factor_id ? factors.find((f) => f.id === String(body.factor_id)) : factors.find((f) => f.status === 'verified');
    if (!factor) throw new Error('No two-step sign-in is set up on this account.');
    return withAccountLock(`mfa:${ctx.userId}`, async () => {
      const g = await loadGuard(ctx.tenantId, ctx.userId);
      const now = Date.now();
      const ok = mfaAssess(g.state, now);
      if (!ok.ok) {
        await audit({ tenantId: ctx.tenantId, action: 'auth.mfa.blocked', outcome: 'blocked', severity: 'medium', request: req, actor });
        return Response.json({ error: `Too many wrong codes. Try again in ${Math.ceil(ok.retryAfterMs / 60_000)} minutes.`, code: 'locked' }, { status: 423 });
      }
      try {
        const session = await verifyCode(tokenOf(req), factor.id, code);
        await saveGuard(ctx.tenantId, g.id, { ...g.state, mfa_fails: [], mfa_locked_until: null });
        await audit({
          tenantId: ctx.tenantId, action: factor.status === 'verified' ? 'auth.mfa.verified' : 'auth.mfa.enrolled',
          outcome: 'success', severity: factor.status === 'verified' ? 'info' : 'medium', request: req, actor,
          target: { type: 'factor', id: factor.id },
        });
        return { session: { access_token: session.access_token, refresh_token: session.refresh_token, expires_at: session.expires_at } };
      } catch (e: any) {
        if (e?.status && (e.status >= 500 || e.status === 429)) throw new Error('Could not check the code right now. Wait a moment and try again.');
        const f = mfaAfterFailure(g.state, now);
        await saveGuard(ctx.tenantId, g.id, { ...g.state, mfa_fails: f.mfa_fails, mfa_locked_until: f.mfa_locked_until });
        await audit({ tenantId: ctx.tenantId, action: 'auth.mfa.failed', outcome: 'failure', severity: f.fails >= 3 ? 'medium' : 'low', request: req, actor, detail: { fails_in_window: f.fails } });
        if (f.lockedNow) {
          await raise('mfa_locked', { tenantId: ctx.tenantId, severity: 'high', request: req, actor, notifyUserIds: [ctx.userId], detail: { count: MFA_POLICY.lockAfter, window_ms: MFA_POLICY.windowMs, locked_minutes: MFA_POLICY.lockMs / 60_000 } });
        }
        return Response.json({ error: "That code didn't work. Check the time on your phone and try the newest code.", code: 'invalid' }, { status: 400 });
      }
    });
  }

  if (action === 'remove') {
    if (ctx.mfa?.aal !== 'aal2') throw new Error('Enter your two-step sign-in code first. That is not allowed without it.');
    if (mfaRequiredFor(ctx.tenant, ctx.role)) throw new Error('Your workspace requires two-step sign-in, so it cannot be turned off. That is not allowed for your role.');
    const factorId = String(body?.factor_id || '');
    if (!(await factorsOf(ctx.userId)).some((f) => f.id === factorId)) throw new Error('No such factor on your account.');
    await removeOwnFactor(tokenOf(req), factorId);
    await audit({ tenantId: ctx.tenantId, action: 'auth.mfa.removed', outcome: 'success', severity: 'medium', request: req, actor, target: { type: 'factor', id: factorId } });
    return { removed: true };
  }

  if (action === 'reset_member') {
    if (ctx.role !== 'admin') throw new Error('Only an admin can reset two-step sign-in. That is not allowed for your role.');
    const userId = String(body?.user_id || '');
    if (!userId || userId === ctx.userId) throw new Error('Pick a teammate. To change your own, use the steps above.');
    const { data: t } = await db.from('profiles').select('id, email, tenant_id, role').eq('id', userId).maybeSingle();
    if (!t || t.tenant_id !== ctx.tenantId) throw new Error('That person is not in this workspace.');
    const removed = await removeAllFactors(userId);
    await revokeAllSessions(userId);
    await audit({ tenantId: ctx.tenantId, action: 'auth.mfa.reset_by_admin', outcome: 'success', severity: 'high', request: req, actor, target: { type: 'user', id: userId, label: t.email }, detail: { factors_removed: removed } });
    return { reset: true, factors_removed: removed };
  }

  throw new Error('Unknown action.');
}, { allowAal1: true });
