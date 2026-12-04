import { withCtx } from '@/lib/platform/route';
import { followUpDrafts } from '@/lib/mail/followup';
import { aiAllowed } from '@/lib/rateLimit';

export const maxDuration = 120;

/**
 * POST { quote_ids: string[], refresh?: quote_id } → { drafts: { [quote_id]: { options, best, reason } } }
 * Follow-up drafts for the caller's quiet quotes, written in their own voice. Kept drafts are
 * returned without asking the AI again; `refresh` writes a new set for one quote.
 */
export const POST = withCtx(async (ctx, _req, body) => {
  const ids: string[] = Array.isArray(body.quote_ids) ? body.quote_ids.map(String) : [];
  if (body.refresh && !aiAllowed(ctx.userId)) throw new Error('Too many AI requests. Try again in a minute.');
  return followUpDrafts(ctx, ids, body.refresh ? String(body.refresh) : null);
});
