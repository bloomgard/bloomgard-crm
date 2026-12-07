import Anthropic from '@anthropic-ai/sdk';

/**
 * Every AI call in the app goes through here. Two providers:
 *
 *  - Anthropic directly (official SDK), when ANTHROPIC_API_KEY is set and the model is a Claude
 *    model. The main path: no middleman for client data, every Claude feature, no top-up fee.
 *  - OpenRouter (OpenAI-compatible), when only OPENROUTER_API_KEY is set, for non-Claude models,
 *    and as the backup when Anthropic itself is down or overloaded.
 *
 * Models are named the OpenRouter way everywhere else ('anthropic/claude-sonnet-5.5', see
 * lib/ai/models.ts); they are translated here ('claude-sonnet-5-5').
 */

export type AiUsage = { prompt_tokens: number; completion_tokens: number; total_tokens: number };
/** Tool definitions in the OpenAI function shape the app already uses (lib/agent/tools.ts). */
export type ToolDef = { type: 'function'; function: { name: string; description?: string; parameters?: any } };
export type ToolCall = { id: string; name: string; args: any };

const OUT_OF_CREDIT = 'The AI account is out of credit. An admin needs to top it up.';

/** 'anthropic/claude-sonnet-5.5' → 'claude-sonnet-5-5'; non-Claude models → null. */
export function anthropicModelId(model: string): string | null {
  const m = String(model || '').trim();
  if (m.startsWith('anthropic/')) return m.slice('anthropic/'.length).replace(/\./g, '-');
  if (m.startsWith('claude-')) return m;
  return null;
}

export const anthropicOn = (model: string) => !!process.env.ANTHROPIC_API_KEY && !!anthropicModelId(model);
export const aiConfigured = (model: string) => anthropicOn(model) || !!process.env.OPENROUTER_API_KEY;

let sdk: Anthropic | null = null;
const anthropic = () => (sdk ||= new Anthropic({ apiKey: process.env.ANTHROPIC_API_KEY, maxRetries: 2, timeout: 110_000 }));

/** Turn the model's own thinking off for one-shot jobs (summaries, extraction): faster and cheaper. */
function quietThinking(id: string): any {
  if (/^claude-sonnet-5-5/.test(id)) return { type: 'between_tools' };
  if (/^claude-(haiku-5-5|opus-5$|sonnet-5$|opus-4-[78]|sonnet-4-6|opus-4-6)/.test(id)) return { type: 'disabled' };
  return undefined;
}
/** Models that can hand a declined request to another model on the server (refusal fallbacks). */
const hasServerFallback = (id: string) => /^claude-(sonnet-5-5|opus-5-5|opus-5$|fable)/.test(id);

/** Anthropic down, overloaded or unreachable: worth trying the backup provider. */
const isOutage = (e: any) => e instanceof Anthropic.APIConnectionError || e instanceof Anthropic.InternalServerError
  || e instanceof Anthropic.RateLimitError || (e instanceof Anthropic.APIError && (e.status === 529 || e.status === 503));

function friendly(e: any): Error {
  if (e instanceof Anthropic.AuthenticationError) return new Error('The Anthropic API key is not valid. An admin needs to check ANTHROPIC_API_KEY.');
  if (e instanceof Anthropic.PermissionDeniedError) return new Error('The Anthropic account cannot use this model yet.');
  if (e instanceof Anthropic.BadRequestError && /credit balance|billing/i.test(e.message)) return new Error(OUT_OF_CREDIT);
  if (e instanceof Anthropic.RateLimitError) return new Error('The AI is busy right now. Try again in a minute.');
  if (e instanceof Anthropic.APIError) return new Error(`The AI service returned ${e.status ?? 'an error'}.`);
  return e instanceof Error ? e : new Error(String(e));
}

const usageOf = (u: any): AiUsage => {
  const input = (u?.input_tokens || 0) + (u?.cache_read_input_tokens || 0) + (u?.cache_creation_input_tokens || 0);
  const output = u?.output_tokens || 0;
  return { prompt_tokens: input, completion_tokens: output, total_tokens: input + output };
};
const addUsage = (a: AiUsage, b: AiUsage) => { a.prompt_tokens += b.prompt_tokens; a.completion_tokens += b.completion_tokens; a.total_tokens += b.total_tokens; };

/* ------------------------------------------------------------------ OpenRouter */

async function openRouter(body: any, signal?: AbortSignal) {
  const key = process.env.OPENROUTER_API_KEY;
  if (!key) throw new Error('AI is not configured.');
  let last: Response | null = null;
  for (let attempt = 1; attempt <= 3; attempt++) {
    last = await fetch('https://openrouter.ai/api/v1/chat/completions', {
      method: 'POST',
      headers: { Authorization: `Bearer ${key}`, 'Content-Type': 'application/json', 'HTTP-Referer': 'https://cma.bloomgard.co', 'X-Title': 'Bloomgard CMA' },
      body: JSON.stringify(body), signal,
    });
    if (last.ok || (last.status < 500 && last.status !== 429)) break;
    await new Promise((r) => setTimeout(r, attempt * 1200));
  }
  if (last?.status === 402) throw new Error(OUT_OF_CREDIT);
  if (!last || !last.ok) throw new Error(`The AI service returned ${last?.status ?? 'no response'}.`);
  return last.json();
}

/* ------------------------------------------------------------------ one-shot calls */

export type CompleteOptions = {
  model: string;
  system?: string;
  /** a single user message, or a short conversation */
  prompt?: string;
  messages?: Array<{ role: 'user' | 'assistant'; content: string }>;
  maxTokens: number;
  /** OpenRouter only: Claude 5.5 models refuse non-default sampling */
  temperature?: number;
  signal?: AbortSignal;
  /** PDFs and pictures for the model to read, base64, put before the last message's text */
  files?: Array<{ media_type: string; data: string; filename?: string }>;
};

/** The last user message with the files in front of its text, in each provider's own shape. */
function withFiles(messages: Array<{ role: 'user' | 'assistant'; content: string }>, files: CompleteOptions['files'], provider: 'anthropic' | 'openai'): any[] {
  if (!files?.length) return messages;
  const last = messages.length - 1;
  return messages.map((m, i) => {
    if (i !== last || m.role !== 'user') return m;
    const parts = files.map((f) => {
      const pdf = f.media_type === 'application/pdf';
      if (provider === 'anthropic') return pdf
        ? { type: 'document', source: { type: 'base64', media_type: 'application/pdf', data: f.data } }
        : { type: 'image', source: { type: 'base64', media_type: f.media_type, data: f.data } };
      return pdf
        ? { type: 'file', file: { filename: f.filename || 'file.pdf', file_data: `data:application/pdf;base64,${f.data}` } }
        : { type: 'image_url', image_url: { url: `data:${f.media_type};base64,${f.data}` } };
    });
    return { role: 'user', content: [...parts, { type: 'text', text: m.content }] };
  });
}

/** One request, one text answer. Throws a readable Error when the AI cannot answer. */
export async function aiComplete(o: CompleteOptions): Promise<{ text: string; usage: AiUsage }> {
  const plain = o.messages?.length ? o.messages : [{ role: 'user' as const, content: o.prompt || '' }];
  const messages = withFiles(plain, o.files, 'anthropic');
  if (anthropicOn(o.model)) {
    const id = anthropicModelId(o.model)!;
    try {
      const thinking = quietThinking(id);
      const res: any = await anthropic().messages.create({
        model: id, max_tokens: Math.max(o.maxTokens, 64),
        ...(o.system ? { system: o.system } : {}),
        ...(thinking ? { thinking } : {}),
        messages,
      } as any, { signal: o.signal });
      if (res.stop_reason === 'refusal') return { text: '', usage: usageOf(res.usage) };
      const text = (res.content || []).filter((b: any) => b.type === 'text').map((b: any) => b.text).join('').trim();
      return { text, usage: usageOf(res.usage) };
    } catch (e) {
      if (!(isOutage(e) && process.env.OPENROUTER_API_KEY)) throw friendly(e);
      console.warn('[ai] Anthropic unavailable, using OpenRouter for this call:', (e as any)?.status || (e as any)?.message);
    }
  }
  const out = await openRouter({
    model: o.model, max_tokens: o.maxTokens,
    // Non-Claude reasoning models would spend a short budget thinking and return no answer; one-shot
    // jobs run without thinking, as on the Anthropic path (quietThinking).
    ...(anthropicModelId(o.model) ? {} : { reasoning: { enabled: false } }),
    ...(o.temperature != null ? { temperature: o.temperature } : {}),
    messages: [...(o.system ? [{ role: 'system', content: o.system }] : []), ...withFiles(plain, o.files, 'openai')],
  }, o.signal);
  return {
    text: String(out?.choices?.[0]?.message?.content || '').trim(),
    usage: { prompt_tokens: out?.usage?.prompt_tokens || 0, completion_tokens: out?.usage?.completion_tokens || 0, total_tokens: out?.usage?.total_tokens || 0 },
  };
}

/* ------------------------------------------------------------------ the tool-using assistant */

export type LoopOptions = {
  model: string;
  system: string;
  history: Array<{ role: 'user' | 'assistant'; content: string }>;
  tools: ToolDef[];
  maxSteps: number;
  maxTokens: number;
  /** text the model wrote alongside tool calls ("Let me check…") */
  onNote?: (text: string) => void;
  /** run one turn's tool calls; return each result, and stop: true to end the turn (e.g. a question to the person) */
  onToolCalls: (calls: ToolCall[]) => Promise<{ results: Array<{ id: string; content: string }>; stop?: boolean }>;
};
export type LoopResult = { text: string | null; stoppedByTool: boolean; hitStepLimit: boolean; refused: boolean; usage: AiUsage };

/**
 * The assistant's loop: ask the model, run the tools it calls, hand the results back, until it
 * answers. Each provider keeps the conversation in its own format, so nothing it needs (such as
 * Claude's thinking between tool calls) is lost on the way.
 */
export async function runToolLoop(o: LoopOptions): Promise<LoopResult> {
  if (anthropicOn(o.model)) {
    let started = false;
    try {
      return await anthropicLoop(o, () => { started = true; });
    } catch (e) {
      // only before anything has happened, so a tool never runs twice
      if (started || !(isOutage(e) && process.env.OPENROUTER_API_KEY)) throw friendly(e);
      console.warn('[ai] Anthropic unavailable, using OpenRouter for this conversation:', (e as any)?.status || (e as any)?.message);
    }
  }
  return openRouterLoop(o);
}

async function anthropicLoop(o: LoopOptions, markStarted: () => void): Promise<LoopResult> {
  const id = anthropicModelId(o.model)!;
  const usage: AiUsage = { prompt_tokens: 0, completion_tokens: 0, total_tokens: 0 };
  const tools: any[] = o.tools.map((t) => ({
    name: t.function.name,
    description: t.function.description || '',
    input_schema: t.function.parameters && Object.keys(t.function.parameters).length ? t.function.parameters : { type: 'object', properties: {} },
  }));
  // the tool list and the instructions are the same every step: cache them
  if (tools.length) tools[tools.length - 1].cache_control = { type: 'ephemeral' };
  const system = [{ type: 'text', text: o.system, cache_control: { type: 'ephemeral' } }];
  const messages: any[] = o.history.map((m) => ({ role: m.role, content: m.content }));
  const fallback = hasServerFallback(id);

  for (let step = 0; step < o.maxSteps; step++) {
    const params: any = {
      model: id, max_tokens: o.maxTokens, system, tools, messages,
      thinking: { type: 'adaptive' },
      output_config: { effort: 'medium' },
    };
    const res: any = fallback
      ? await anthropic().beta.messages.create({ ...params, betas: ['server-side-fallback-2026-07-01'], fallbacks: 'default' } as any)
      : await anthropic().messages.create(params);
    addUsage(usage, usageOf(res.usage));
    // the turn goes back exactly as it came, thinking and all
    messages.push({ role: 'assistant', content: res.content });

    if (res.stop_reason === 'refusal') return { text: "I can't help with that one.", stoppedByTool: false, hitStepLimit: false, refused: true, usage };
    if (res.stop_reason === 'pause_turn') continue;

    const uses = (res.content || []).filter((b: any) => b.type === 'tool_use');
    const text = (res.content || []).filter((b: any) => b.type === 'text').map((b: any) => b.text).join('').trim();
    if (!uses.length) return { text, stoppedByTool: false, hitStepLimit: false, refused: false, usage };

    if (text) o.onNote?.(text);
    markStarted();
    const out = await o.onToolCalls(uses.map((b: any) => ({ id: b.id, name: b.name, args: b.input || {} })));
    // every result in one message, so the model keeps calling tools in parallel
    messages.push({ role: 'user', content: out.results.map((r) => ({ type: 'tool_result', tool_use_id: r.id, content: r.content })) });
    if (out.stop) return { text: null, stoppedByTool: true, hitStepLimit: false, refused: false, usage };
  }
  return { text: null, stoppedByTool: false, hitStepLimit: true, refused: false, usage };
}

async function openRouterLoop(o: LoopOptions): Promise<LoopResult> {
  const usage: AiUsage = { prompt_tokens: 0, completion_tokens: 0, total_tokens: 0 };
  const messages: any[] = [{ role: 'system', content: [{ type: 'text', text: o.system, cache_control: { type: 'ephemeral' } }] }, ...o.history];
  for (let step = 0; step < o.maxSteps; step++) {
    const res = await openRouter({ model: o.model, messages, tools: o.tools, tool_choice: 'auto', max_tokens: o.maxTokens });
    const u = res.usage || {};
    addUsage(usage, { prompt_tokens: u.prompt_tokens || 0, completion_tokens: u.completion_tokens || 0, total_tokens: u.total_tokens || 0 });
    const msg = res.choices?.[0]?.message;
    if (!msg) throw new Error('Empty response from the AI service.');
    if (!msg.tool_calls?.length) return { text: msg.content || '', stoppedByTool: false, hitStepLimit: false, refused: false, usage };
    messages.push({ role: 'assistant', content: msg.content || null, tool_calls: msg.tool_calls });
    if (msg.content) o.onNote?.(msg.content);
    const calls: ToolCall[] = msg.tool_calls.map((tc: any) => {
      let args: any = {};
      try { args = JSON.parse(tc.function?.arguments || '{}'); } catch { /* model sent bad JSON */ }
      return { id: tc.id, name: tc.function?.name, args };
    });
    const out = await o.onToolCalls(calls);
    for (const r of out.results) messages.push({ role: 'tool', tool_call_id: r.id, content: r.content });
    if (out.stop) return { text: null, stoppedByTool: true, hitStepLimit: false, refused: false, usage };
  }
  return { text: null, stoppedByTool: false, hitStepLimit: true, refused: false, usage };
}

/* ------------------------------------------------------------------ older routes */

/**
 * For code written against the OpenAI chat shape: takes { model, messages, max_tokens } and returns
 * { choices: [{ message: { content } }], usage }, from Anthropic or OpenRouter. Throws a readable
 * Error instead of returning a failed response.
 */
export async function aiChatCompat(body: { model: string; messages: Array<{ role: string; content: any }>; max_tokens?: number; temperature?: number }) {
  const system = body.messages.filter((m) => m.role === 'system').map((m) => (typeof m.content === 'string' ? m.content : JSON.stringify(m.content))).join('\n\n');
  let rest = body.messages.filter((m) => m.role === 'user' || m.role === 'assistant')
    .map((m) => ({ role: m.role as 'user' | 'assistant', content: typeof m.content === 'string' ? m.content : JSON.stringify(m.content) }));
  // a request that is only instructions: Claude needs a user turn to answer
  if (!rest.length || rest[0].role !== 'user') rest = [{ role: 'user', content: 'Write it now, following the instructions.' }, ...rest];
  const out = await aiComplete({ model: body.model, system: system || undefined, messages: rest, maxTokens: body.max_tokens || 2000, temperature: body.temperature });
  return { choices: [{ message: { role: 'assistant', content: out.text } }], usage: out.usage };
}
