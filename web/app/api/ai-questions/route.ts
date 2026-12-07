import { withCtx } from '@/lib/platform/route';
import { answerQuestion, questionsFor } from '@/lib/aiLearn';

/**
 * Bloomgard AI's questions to this person (Home, and Company data → Auto-captured).
 * GET [?all=1] — open ones (all: answered and dismissed too).
 * POST { id, answer } — answer one; an empty answer dismisses it.
 */
export const GET = withCtx(async (ctx, req) => {
  const all = new URL(req.url).searchParams.get('all') === '1';
  const list = await questionsFor(ctx, { all });
  return { questions: list.sort((a, b) => String(b.created_at).localeCompare(String(a.created_at))).slice(0, all ? 300 : 20) };
});

export const POST = withCtx(async (ctx, _req, body) => answerQuestion(ctx, String(body.id || ''), body.answer == null ? null : String(body.answer)));
