import { test, expect } from '@playwright/test';
import { openAppFresh as openApp } from './_app';

/**
 * Bloomgard AI shows its work while it works: its plan with live status, each step it takes, and
 * questions with buttons when it needs a decision. The AI service is replaced by a recorded stream
 * here, so this checks the screen, not the model.
 */
test.use({ storageState: { cookies: [], origins: [] } });

test('the plan, the steps and a question with options appear in the chat, and the answer continues it', async ({ page }) => {
  const bodies: any[] = [];
  let call = 0;
  await page.route('**/api/agent/chat', async (route) => {
    bodies.push(JSON.parse(route.request().postData() || '{}'));
    call++;
    const lines = call === 1 ? [
      { t: 'plan', plan: { title: 'Follow up on quiet quotes', steps: [{ label: 'Find quiet quotes', status: 'doing' }, { label: 'Pick which to chase', status: 'todo' }, { label: 'Draft the emails', status: 'todo' }] } },
      { t: 'step', id: 's1', name: 'search_quotes', label: 'Searching quotes', status: 'running' },
      { t: 'step', id: 's1', name: 'search_quotes', label: 'Searching quotes', status: 'done', ms: 420 },
      { t: 'plan', plan: { title: 'Follow up on quiet quotes', steps: [{ label: 'Find quiet quotes', status: 'done' }, { label: 'Pick which to chase', status: 'doing' }, { label: 'Draft the emails', status: 'todo' }] } },
      { t: 'ask', ask: { id: 'a1', question: 'Three quotes have gone quiet. Which should I chase?', options: [{ label: 'QN-2026-004 · Orbit Electronics', description: '22 days quiet, ₹1,06,800' }, { label: 'QN-2026-007 · GreenLeaf Organics', description: '12 days quiet' }], allow_other: true } },
      { t: 'done' },
    ] : [
      { t: 'step', id: 's2', name: 'get_quote', label: 'Reading QN-2026-004', status: 'done', ms: 300 },
      { t: 'message', content: 'Done: I drafted the follow-up to Orbit Electronics.' },
      { t: 'done' },
    ];
    await route.fulfill({ status: 200, contentType: 'application/x-ndjson', body: lines.map((l) => JSON.stringify(l)).join('\n') + '\n' });
  });

  await openApp(page);
  const box = page.getByPlaceholder(/Ask anything, or tell me what to do/);
  await box.fill('Chase my quiet quotes');
  await box.press('Enter');

  const plan = page.getByRole('group', { name: 'Follow up on quiet quotes' });
  await expect(plan).toBeVisible();
  await expect(plan).toContainText('1 of 3');
  await expect(plan).toContainText('Pick which to chase');
  // the steps fold into one line once the turn ends, and open again on a click
  await page.getByRole('button', { name: /Worked through 1 step/ }).click();
  await expect(page.getByRole('list', { name: 'What Bloomgard AI is doing' })).toContainText('Searching quotes');

  const ask = page.getByRole('group', { name: /Which should I chase/ });
  await expect(ask).toBeVisible();
  await expect(ask.getByRole('button', { name: /GreenLeaf/ })).toContainText('12 days quiet');
  await ask.getByRole('button', { name: /QN-2026-004/ }).click();

  await expect(page.getByText('Done: I drafted the follow-up to Orbit Electronics.')).toBeVisible();
  await expect(ask.getByRole('button', { name: /QN-2026-004/ })).toBeDisabled();
  // the model sees its own question and the person's choice
  const last = bodies[1].messages;
  expect(last[last.length - 1]).toEqual({ role: 'user', content: 'QN-2026-004 · Orbit Electronics' });
  expect(last[last.length - 2].role).toBe('assistant');
  expect(last[last.length - 2].content).toContain('Which should I chase?');
});

test('a question can ask for a typed value', async ({ page }) => {
  let call = 0; let answer = '';
  await page.route('**/api/agent/chat', async (route) => {
    call++;
    const msgs = JSON.parse(route.request().postData() || '{}').messages || [];
    if (call === 2) answer = msgs[msgs.length - 1].content;
    const lines = call === 1
      ? [{ t: 'ask', ask: { id: 'a2', question: 'What rate should J Hook have?', options: [], input: { kind: 'number', placeholder: 'Rate in ₹' } } }, { t: 'done' }]
      : [{ t: 'message', content: 'Noted.' }, { t: 'done' }];
    await route.fulfill({ status: 200, contentType: 'application/x-ndjson', body: lines.map((l) => JSON.stringify(l)).join('\n') + '\n' });
  });
  await openApp(page);
  const box = page.getByPlaceholder(/Ask anything, or tell me what to do/);
  await box.fill('Set a rate for J Hook');
  await box.press('Enter');
  const ask = page.getByRole('group', { name: /What rate should J Hook have/ });
  await ask.getByPlaceholder('Rate in ₹').fill('145');
  await ask.getByRole('button', { name: 'Continue' }).click();
  await expect(page.getByText('Noted.')).toBeVisible();
  expect(answer).toBe('145');
});
