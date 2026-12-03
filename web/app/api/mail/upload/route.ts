import { withCtx } from '@/lib/platform/route';
import { uploadSlot } from '@/lib/mail/store';

/**
 * POST { filename, size } — a one-time slot to upload a file to send. The browser uploads straight
 * to storage (no size limit from this server in between), then names the path when it sends.
 */
export const POST = withCtx(async (ctx, _req, body) => uploadSlot(ctx.tenantId, String(body.filename || ''), Number(body.size || 0)));
