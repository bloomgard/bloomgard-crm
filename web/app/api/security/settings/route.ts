import { withCtx } from '@/lib/platform/route';
import { db, mfaRequiredFor } from '@/lib/agent/core';
import { audit } from '@/lib/security/audit';
import { MFA_POLICIES } from '@/lib/security/mfa';

/**
 * Workspace security settings (Settings → Security).
 *   GET                          managers and admins: the current settings
 *   PATCH { require_mfa }        admins: who must use two-step sign-in: none | managers | everyone
 * An admin cannot switch on a rule that would lock out their own session: they set up two-step
 * sign-in for themselves first.
 */
export const GET = withCtx(async (ctx) => ({
  require_mfa: String(ctx.tenant?.features_jsonb?.security?.require_mfa || 'none'),
}), { managerOnly: true });

export const PATCH = withCtx(async (ctx, req, body) => {
  if (ctx.role !== 'admin') throw new Error('Only an admin can change security settings. That is not allowed for your role.');
  const next = String(body?.require_mfa || '');
  if (!(MFA_POLICIES as readonly string[]).includes(next)) throw new Error(`require_mfa must be one of ${MFA_POLICIES.join(', ')}.`);
  const { data: t } = await db.from('tenants').select('features_jsonb').eq('id', ctx.tenantId).single();
  const features = { ...(t?.features_jsonb || {}) };
  const before = String(features.security?.require_mfa || 'none');
  const after = { ...features, security: { ...(features.security || {}), require_mfa: next } };
  if (mfaRequiredFor({ features_jsonb: after }, ctx.role) && ctx.mfa?.aal !== 'aal2') {
    throw new Error('Set up two-step sign-in for yourself first (above), then require it for others.');
  }
  const { error } = await db.from('tenants').update({ features_jsonb: after }).eq('id', ctx.tenantId);
  if (error) throw new Error(error.message);
  await audit({
    tenantId: ctx.tenantId, action: 'workspace.security_changed', outcome: 'success', severity: 'high', request: req,
    actor: { id: ctx.userId, email: ctx.email, role: ctx.role }, detail: { require_mfa: { from: before, to: next } },
  });
  return { require_mfa: next };
}, { managerOnly: true });
