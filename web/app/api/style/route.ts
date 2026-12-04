import { withCtx } from '@/lib/platform/route';
import { forgetReply, setLearning, styleProfile } from '@/lib/mail/style';

/**
 * Your writing style, as Bloomgard AI has learned it.
 * GET — on or off, the profile it wrote, and the replies it learns from.
 * POST { action: 'toggle', enabled } | { action: 'forget', id } | { action: 'refresh' }
 */
const view = async (ctx: any, force = false) => {
  const { profile, library } = await styleProfile(ctx.tenantId, ctx.email, ctx.profile?.full_name, force);
  const all = library;
  return {
    enabled: !profile?.disabled,
    summary: profile?.summary || '',
    based_on: profile?.based_on || 0,
    updated_at: profile?.updated_at || null,
    counts: { written: all.filter((e) => e.kind === 'written').length, edited: all.filter((e) => e.kind === 'edited').length, history: all.filter((e) => e.kind === 'history').length },
    recent: all.slice(0, 12).map((e) => ({ id: e.id, at: e.at, subject: e.subject, kind: e.kind, text: e.text.slice(0, 600), draft: e.draft ? e.draft.slice(0, 600) : undefined })),
  };
};

export const GET = withCtx(async (ctx) => view(ctx));

export const POST = withCtx(async (ctx, _req, body) => {
  if (body.action === 'toggle') await setLearning(ctx.tenantId, ctx.email, !!body.enabled);
  else if (body.action === 'forget') await forgetReply(ctx.tenantId, ctx.email, String(body.id || ''));
  else if (body.action !== 'refresh') throw new Error('Unknown action.');
  return view(ctx, body.action === 'refresh');
});
