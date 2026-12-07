import { after } from 'next/server';
import { withCtx } from '@/lib/platform/route';
import { runScheduled } from '@/lib/platform/workflows';

export const maxDuration = 300;
export const dynamic = 'force-dynamic';

const lastTick = new Map<string, number>();

/**
 * POST — the app calls this every few minutes while someone in the workspace has it open, so
 * automations set for a time of day run on time (Vercel Cron alone ticks once a day). Runs only
 * this workspace's slots that are due; each slot runs once however many people have the app open
 * (lib/platform/workflows.ts runScheduled). Response: `{ ran, skipped? }`.
 */
export const POST = withCtx(async (ctx) => {
  const last = lastTick.get(ctx.tenantId) || 0;
  if (Date.now() - last < 60_000) return { ran: 0, skipped: true };
  lastTick.set(ctx.tenantId, Date.now());
  // Bloomgard AI's learning pass (at most every 20 minutes a workspace): fresh client notes, new questions
  after(() => import('@/lib/aiLearn').then((m) => m.learnSweep(ctx.tenantId)).catch((e) => console.warn('[learn]', e?.message)));
  const out = await runScheduled({ tenantId: ctx.tenantId });
  return { ran: out.runs, errors: out.errors.length ? out.errors : undefined };
});
