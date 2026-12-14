import { authenticateDetailed, AUTH_MESSAGES } from '@/lib/agent/core';

/**
 * GET with a signed-in person's own access token → who they are in the CMA. BeC-P uses it so that one
 * CMA account signs in to both: there is no second user list. It returns nothing else about the workspace.
 */
export async function GET(request: Request) {
  // the same rules as the CMA itself: a session ended elsewhere, or one that still owes two-step sign-in, is refused
  // (code 'mfa_required' / 'mfa_enrol_required' tells the plugin to send the person through the CMA's sign-in)
  const { ctx, reason } = await authenticateDetailed(request);
  if (!ctx) return Response.json({ error: AUTH_MESSAGES[reason || 'no_token'], code: reason }, { status: 401 });
  // access: what an admin lets this person see (quotes own | view_all | edit_all, company none | read | write);
  // managers and admins always have everything. BeC-P should show an "own" agent only their own orders.
  return Response.json({ userId: ctx.userId, email: ctx.email, role: ctx.role, isManager: ctx.isManager, access: ctx.access, workspaceId: ctx.tenantId, workspace: ctx.tenant?.company_name || '' });
}
