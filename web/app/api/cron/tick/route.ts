import crypto from 'crypto';
import { after } from 'next/server';
import { runScheduled } from '@/lib/platform/workflows';
import { db } from '@/lib/agent/core';

export const maxDuration = 300;
export const dynamic = 'force-dynamic';

/**
 * The daily scheduler, called by Vercel Cron (vercel.json) at 09:00 IST: quiet quotes, follow-up
 * dates reached, and morning automations, for every workspace. Vercel sends
 * `Authorization: Bearer $CRON_SECRET`; anything else is refused. `?tenant=<id>` limits it to one
 * workspace (handy for testing). Response: `{ tenants, workflows, runs, errors }`.
 */
export async function GET(request: Request) {
  const secret = process.env.CRON_SECRET;
  if (!secret) return Response.json({ error: 'The scheduler is not configured: set CRON_SECRET in the environment.' }, { status: 503 });
  const got = Buffer.from(request.headers.get('authorization') || ''), want = Buffer.from(`Bearer ${secret}`);
  if (got.length !== want.length || !crypto.timingSafeEqual(got, want)) return Response.json({ error: 'Not allowed.' }, { status: 401 });
  const tenant = new URL(request.url).searchParams.get('tenant') || undefined;
  // Bloomgard AI's learning pass for every workspace, after the automations
  after(async () => {
    const { learnSweep } = await import('@/lib/aiLearn');
    const { data } = tenant ? { data: [{ id: tenant }] } : await db.from('tenants').select('id').limit(500);
    for (const t of data || []) await learnSweep(t.id).catch((e) => console.warn('[learn]', t.id, e?.message));
  });
  try {
    return Response.json(await runScheduled({ tenantId: tenant }));
  } catch (e: any) {
    return Response.json({ error: e?.message || 'Scheduler failed.' }, { status: 500 });
  }
}
