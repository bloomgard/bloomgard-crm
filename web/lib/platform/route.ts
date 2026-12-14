import { authenticateDetailed, AUTH_MESSAGES, AgentCtx } from '@/lib/agent/core';
import { noteDenial } from '@/lib/security/alerts';

/**
 * Wrap a platform API handler: the caller must be signed in (their workspace comes from their own
 * token, never from the request), the body is parsed for POST/PATCH/DELETE, and any thrown error is
 * returned as { error } with a 400, or 403 when it says so.
 */
export function withCtx(
  handler: (ctx: AgentCtx, req: Request, body: any, params: Record<string, string>) => Promise<any>,
  o: { managerOnly?: boolean; allowAal1?: boolean } = {},
) {
  return async (request: Request, context?: { params?: Promise<Record<string, string>> | Record<string, string> }) => {
    const { ctx, reason } = await authenticateDetailed(request, { allowAal1: o.allowAal1 });
    if (!ctx) {
      await noteDenial({ request, status: 401, reason });
      return Response.json({ error: AUTH_MESSAGES[reason || 'no_token'], code: reason }, { status: 401 });
    }
    if (o.managerOnly && !ctx.isManager) {
      await noteDenial({ request, status: 403, ctx, reason: 'manager only' });
      return Response.json({ error: 'Only managers and admins can do that.' }, { status: 403 });
    }
    let body: any = {};
    if (request.method !== 'GET') {
      try { body = await request.json(); } catch { body = {}; }
    }
    const params = (await (context?.params as any)) || {};
    try {
      const out = await handler(ctx, request, body, params);
      return out instanceof Response ? out : Response.json(out ?? { ok: true });
    } catch (e: any) {
      const msg = e?.message || 'Something went wrong.';
      const status = /only managers|not allowed|only the assignee|only an admin/i.test(msg) ? 403 : 400;
      if (status === 403) await noteDenial({ request, status, ctx, reason: msg });
      return Response.json({ error: msg }, { status });
    }
  };
}

export const forbidden = (msg = 'Only managers and admins can do that.') => { throw new Error(msg); };
