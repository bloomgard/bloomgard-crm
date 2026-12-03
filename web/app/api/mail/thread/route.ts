import { withCtx } from '@/lib/platform/route';
import { getConversation } from '@/lib/mail/threads';

/** GET ?ids=i:<id>,o:<id>,… — the messages of one conversation, oldest first, with signed file links. */
export const GET = withCtx(async (ctx, req) => {
  const ids = String(new URL(req.url).searchParams.get('ids') || '').split(',').map((s) => s.trim()).filter(Boolean);
  if (!ids.length) throw new Error('Which conversation?');
  return getConversation(ctx, ids);
});
