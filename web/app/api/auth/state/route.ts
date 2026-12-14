import { withCtx } from '@/lib/platform/route';
import { db } from '@/lib/agent/core';

/**
 * Where the caller's session stands on two-step sign-in, so the app can ask for a code or for
 * setting one up before it opens the workspace. Answers sessions that have not passed it yet.
 */
export const GET = withCtx(async (ctx) => {
  const { data } = await db.auth.admin.getUserById(ctx.userId);
  const factors = (data?.user?.factors || []).map((f: any) => ({ id: f.id, type: f.factor_type, name: f.friendly_name || '', status: f.status, created_at: f.created_at }));
  const mfa = ctx.mfa || { aal: 'aal1', enrolled: false, required: false };
  return {
    mfa,
    policy: String(ctx.tenant?.features_jsonb?.security?.require_mfa || 'none'),
    next: mfa.required && mfa.aal !== 'aal2' ? (mfa.enrolled ? 'verify' : 'enrol') : null,
    factors,
  };
}, { allowAal1: true });
