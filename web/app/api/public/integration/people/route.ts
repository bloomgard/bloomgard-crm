import { authenticateDetailed, AUTH_MESSAGES, STAFF_ROLES } from '@/lib/agent/core';
import { teamMembers } from '@/lib/platform/store';

/**
 * GET with a signed-in person's own access token → everyone in their workspace: email, name and role. A plugin that
 * signs people in with their CMA account shows its staff from this, so there is no second user list to keep.
 * It tells the person nothing new: every member already sees their colleagues in the CMA (profiles_read).
 */
export async function GET(request: Request) {
  const { ctx, reason } = await authenticateDetailed(request);
  if (!ctx) return Response.json({ error: AUTH_MESSAGES[reason || 'no_token'], code: reason }, { status: 401 });
  const people = (await teamMembers(ctx.tenantId))
    .filter((p) => p.email && STAFF_ROLES.includes(String(p.role || '').toLowerCase()))
    .map((p) => { const role = String(p.role).toLowerCase(); return { email: p.email.toLowerCase(), name: p.full_name || '', role, isManager: role === 'manager' || role === 'admin' }; })
    .sort((a, b) => a.email.localeCompare(b.email));
  return Response.json({ people });
}
