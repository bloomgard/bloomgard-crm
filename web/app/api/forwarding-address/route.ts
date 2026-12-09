import { withCtx } from '@/lib/platform/route';
import { claimForwardingAddress, releaseForwardingAddress } from '@/lib/mail/forwarding';

/**
 * The signed-in person's own forwarding address (Settings → Email).
 * POST   — make one (email name.profile name.workspace name.5 digits@inbound.bloomgard.co); an existing one is kept
 * DELETE — stop using it
 */
export const POST = withCtx(async (ctx) => claimForwardingAddress(ctx));
export const DELETE = withCtx(async (ctx) => releaseForwardingAddress(ctx));
