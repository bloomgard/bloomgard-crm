import { authenticate } from '@/lib/agent/core';

/**
 * GET with a signed-in person's own access token → who they are in the CMA. BeC-P uses it so that one
 * CMA account signs in to both: there is no second user list. It returns nothing else about the workspace.
 */
export async function GET(request: Request) {
  const ctx = await authenticate(request);
  if (!ctx) return Response.json({ error: 'Not signed in.' }, { status: 401 });
  // access: what an admin lets this person see (quotes own | view_all | edit_all, company none | read | write);
  // managers and admins always have everything. BeC-P should show an "own" agent only their own orders.
  return Response.json({ userId: ctx.userId, email: ctx.email, role: ctx.role, isManager: ctx.isManager, access: ctx.access, workspaceId: ctx.tenantId, workspace: ctx.tenant?.company_name || '' });
}
