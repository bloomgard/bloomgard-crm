import { withCtx } from '@/lib/platform/route';
import { listConversations, markEmails, type Folder } from '@/lib/mail/threads';

/**
 * GET ?folder=inbox|unread|starred|sent|trash&q= — conversations, newest first, with folder counts.
 * POST { action: read|unread|star|unstar|trash|restore, email_ids: [...] } — a whole conversation at once.
 */
export const GET = withCtx(async (ctx, req) => {
  const q = new URL(req.url).searchParams;
  const folder = (['inbox', 'unread', 'starred', 'sent', 'trash'].includes(q.get('folder') || '') ? q.get('folder') : 'inbox') as Folder;
  return listConversations(ctx, { folder, q: q.get('q') || '' });
});

export const POST = withCtx(async (ctx, _req, body) => markEmails(ctx, body.email_ids, body.action));
