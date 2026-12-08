import { withCtx } from '@/lib/platform/route';
import { chatSlots, readAttachment, registerAttachment } from '@/lib/chatFiles';

export const maxDuration = 60;

/**
 * Files and folders attached in the Home chat (anyone signed in).
 * POST { action: 'slots', files: [{ key, filename, size }] } — where the browser uploads each file
 * POST { action: 'register', name, items: [{ rel, path, size, type, table? }] } — one attachment
 * POST { action: 'read', id, path? }                         — what the AI would read (for tests)
 */
export const POST = withCtx(async (ctx, _req, body) => {
  switch (body.action) {
    case 'slots': return { slots: await chatSlots(ctx, Array.isArray(body.files) ? body.files : []) };
    case 'register': return registerAttachment(ctx, body);
    case 'read': return readAttachment(ctx, String(body.id || ''), { path: body.path, query: body.query, limit: body.limit });
    default: throw new Error('Unknown action.');
  }
});
