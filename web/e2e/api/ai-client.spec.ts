import { test, expect } from '@playwright/test';
import http from 'node:http';

/**
 * lib/ai/client.ts against a stand-in for Anthropic's Messages API (no key, no cost): model names,
 * one-shot calls, the tool loop (thinking passed back, results in one message, caching, refusal
 * fallback), and readable errors.
 */
test.describe.serial('AI client: the Anthropic path', () => {
  const seen: any[] = [];
  let mode: 'ok' | 'credit' = 'ok';
  let server: http.Server;
  let ai: typeof import('../../lib/ai/client');

  test.beforeAll(async () => {
    server = http.createServer((req, res) => {
      let body = ''; req.on('data', (c) => (body += c)); req.on('end', () => {
        const j = JSON.parse(body || '{}'); seen.push({ headers: req.headers, body: j });
        if (mode === 'credit') { res.writeHead(400, { 'content-type': 'application/json' }); res.end(JSON.stringify({ type: 'error', error: { type: 'invalid_request_error', message: 'Your credit balance is too low to access the Anthropic API.' } })); return; }
        const hasResult = (j.messages || []).some((m: any) => Array.isArray(m.content) && m.content.some((b: any) => b.type === 'tool_result'));
        const content = j.tools?.length && !hasResult
          ? [{ type: 'thinking', thinking: '', signature: 'sig-1' }, { type: 'text', text: 'Let me look.' }, { type: 'tool_use', id: 'tu_1', name: 'search_quotes', input: { query: 'flange' } }, { type: 'tool_use', id: 'tu_2', name: 'get_overview', input: {} }]
          : [{ type: 'text', text: j.tools?.length ? 'You have 3 flange quotes.' : 'plain answer' }];
        res.writeHead(200, { 'content-type': 'application/json' });
        res.end(JSON.stringify({ id: 'msg', type: 'message', role: 'assistant', model: j.model, content, stop_reason: content.some((b: any) => b.type === 'tool_use') ? 'tool_use' : 'end_turn', usage: { input_tokens: 100, output_tokens: 20, cache_read_input_tokens: 50 } }));
      });
    });
    await new Promise<void>((r) => server.listen(0, '127.0.0.1', () => r()));
    process.env.ANTHROPIC_API_KEY = 'test-key';
    process.env.ANTHROPIC_BASE_URL = `http://127.0.0.1:${(server.address() as any).port}`;
    process.env.OPENROUTER_API_KEY = '';
    ai = await import('../../lib/ai/client');
  });
  test.afterAll(() => { server?.close(); delete process.env.ANTHROPIC_BASE_URL; });

  test('model names and one-shot calls', async () => {
    expect(ai.anthropicModelId('anthropic/claude-sonnet-5.5')).toBe('claude-sonnet-5-5');
    expect(ai.anthropicModelId('openai/gpt-6-sol')).toBeNull();
    const out = await ai.aiComplete({ model: 'anthropic/claude-haiku-5.5', system: 'Be brief.', prompt: 'hi', maxTokens: 100, temperature: 0.3 });
    expect(out.text).toBe('plain answer');
    expect(out.usage.prompt_tokens).toBe(150);
    expect(seen.at(-1).body).toMatchObject({ model: 'claude-haiku-5-5', system: 'Be brief.', thinking: { type: 'disabled' } });
    expect(seen.at(-1).body.temperature).toBeUndefined();
  });

  test('the tool loop hands back thinking, returns all results together, caches, and asks for the refusal fallback', async () => {
    seen.length = 0;
    const events: any[] = [];
    const out = await ai.runToolLoop({
      model: 'anthropic/claude-sonnet-5.5', system: 'You are helpful.', history: [{ role: 'user', content: 'flange quotes?' }], maxSteps: 5, maxTokens: 800,
      tools: [{ type: 'function', function: { name: 'search_quotes', description: 'find', parameters: { type: 'object', properties: { query: { type: 'string' } } } } }, { type: 'function', function: { name: 'get_overview', description: 'overview', parameters: {} } }],
      onNote: (t) => events.push(['note', t]),
      onToolCalls: async (cs) => { events.push(['tools', cs.map((c) => c.name)]); return { results: cs.map((c) => ({ id: c.id, content: `{"ok":"${c.name}"}` })) }; },
    });
    expect(out.text).toBe('You have 3 flange quotes.');
    expect(events).toEqual([['note', 'Let me look.'], ['tools', ['search_quotes', 'get_overview']]]);
    const [first, second] = seen.map((x) => x.body);
    expect(second.messages[1].content[0]).toMatchObject({ type: 'thinking', signature: 'sig-1' });
    expect(second.messages[2].content.map((b: any) => b.type)).toEqual(['tool_result', 'tool_result']);
    expect(first.tools.at(-1).cache_control).toEqual({ type: 'ephemeral' });
    expect(first.system[0].cache_control).toEqual({ type: 'ephemeral' });
    expect(first.tools[1].input_schema.type).toBe('object');
    expect(first).toMatchObject({ thinking: { type: 'adaptive' }, output_config: { effort: 'medium' }, fallbacks: 'default' });
    expect(String(seen[0].headers['anthropic-beta'])).toContain('server-side-fallback-2026-07-01');
  });

  test('an empty account reads clearly', async () => {
    mode = 'credit';
    await expect(ai.aiComplete({ model: 'anthropic/claude-haiku-5.5', prompt: 'x', maxTokens: 50 })).rejects.toThrow(/out of credit/);
    mode = 'ok';
  });
});
