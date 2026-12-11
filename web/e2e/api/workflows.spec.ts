import { test, expect } from '@playwright/test';
import { admin, resolveActor, Actor, Cleanup, waitFor } from '../helpers/db';
import { ENV, protectionHeaders, runTag } from '../helpers/env';
import { makeQuote, TestQuote } from '../helpers/fixtures';
import { userToken, authed } from '../helpers/agent';

/**
 * Automations: the rule builder's API, the engine that runs rules on events, and its promises —
 * nothing client-facing is ever sent without an OK, a dry run changes nothing, and two rules that
 * trigger each other do not loop. Every record made here is removed afterwards.
 */
test.describe.serial('Automations (workflows)', () => {
  let actor: Actor; let tag: string; let token: string;
  let q: TestQuote; let quiet: TestQuote;
  let stages: string[] = [];
  const cleanup = new Cleanup();
  const made: string[] = []; // workflow ids

  const store = (kind: string) => admin().from('master_data').select('id, label, metadata, created_at').eq('tenant_id', actor.tenantId).eq('category', kind);
  const post = (request: any, path: string, data: any) => request.post(`${ENV.baseUrl}${path}`, { headers: authed(token), data });

  test.beforeAll(async ({ request }) => {
    actor = await resolveActor(); tag = runTag(); token = await userToken();
    q = await makeQuote(actor, cleanup, `${tag}-wf`, { status: 'Inquiry' });
    quiet = await makeQuote(actor, cleanup, `${tag}-wfq`, { status: 'Inquiry', daysQuiet: 12 });
    const meta = await (await request.get(`${ENV.baseUrl}/api/workflows?meta=1`, { headers: authed(token) })).json();
    stages = (meta.statuses as string[]).filter((s) => s !== 'Lead' && s !== 'Inquiry');
  });

  test.afterAll(async () => {
    for (const id of made) {
      await admin().from('master_data').delete().eq('tenant_id', actor.tenantId).eq('category', 'workflow').eq('id', id);
      await admin().from('master_data').delete().eq('tenant_id', actor.tenantId).eq('category', 'workflow_run').contains('metadata', { workflow_id: id });
      await admin().from('master_data').delete().eq('tenant_id', actor.tenantId).eq('category', 'task').contains('metadata', { source_ref: id });
    }
    await admin().from('master_data').delete().eq('tenant_id', actor.tenantId).eq('category', 'notification').like('label', `%${tag}%`);
    await admin().from('master_data').delete().eq('tenant_id', actor.tenantId).eq('category', 'outbound_email').like('label', `%${tag}%`);
    await admin().from('sent_emails').delete().eq('tenant_id', actor.tenantId).like('subject', `%${tag}%`);
    await admin().from('master_data').delete().eq('tenant_id', actor.tenantId).eq('category', 'comment').in('metadata->>quote_id', [q.id, quiet.id]);
    await cleanup.run();
  });

  test('every route needs a signed-in user; the scheduler needs its secret', async ({ request }) => {
    expect((await request.get(`${ENV.baseUrl}/api/workflows`, { headers: protectionHeaders() })).status()).toBe(401);
    expect((await request.post(`${ENV.baseUrl}/api/events`, { headers: protectionHeaders(), data: { type: 'quote.updated', quote_id: q.id } })).status()).toBe(401);
    expect([401, 503]).toContain((await request.get(`${ENV.baseUrl}/api/cron/tick`, { headers: protectionHeaders() })).status());
  });

  test('the builder gets the workspace stages, form fields and ready-made templates', async ({ request }) => {
    const meta = await (await request.get(`${ENV.baseUrl}/api/workflows?meta=1`, { headers: authed(token) })).json();
    expect(meta.statuses.length).toBeGreaterThan(1);
    expect(Array.isArray(meta.fields)).toBe(true);
    expect(meta.templates.map((t: any) => t.id)).toEqual(expect.arrayContaining(['chase-quiet', 'approved-po', 'daily-digest']));
    expect(meta.members.some((m: any) => m.email.toLowerCase() === actor.email.toLowerCase())).toBe(true);
  });

  test('invalid automations are refused with a readable reason', async ({ request }) => {
    const noStep = await post(request, '/api/workflows', { name: `E2E ${tag} bad`, workflow: { trigger: { type: 'quote.created' }, conditions: [], actions: [] } });
    expect(noStep.status()).toBe(400);
    expect((await noStep.json()).error).toMatch(/at least one step/i);
    const badStage = await post(request, '/api/workflows', { name: `E2E ${tag} bad`, workflow: { trigger: { type: 'quote.status_changed', to: `Nope ${tag}` }, conditions: [], actions: [{ type: 'notify', params: { title: 'x' } }] } });
    expect(badStage.status()).toBe(400);
    expect((await badStage.json()).error).toMatch(/not one of this workspace's stages/);
  });

  test('a rule runs on a matching event: it creates the task, notifies, and records the run', async ({ request }) => {
    const target = stages[0];
    const res = await post(request, '/api/workflows', {
      name: `E2E ${tag} on move`,
      workflow: {
        trigger: { type: 'quote.status_changed', to: target },
        conditions: [{ field: 'qn', op: 'eq', value: q.qn }],
        actions: [
          { type: 'create_task', params: { title: `E2E ${tag} follow {{qn}}`, assign_to: 'creator', due_in_days: 2 } },
          { type: 'notify', params: { to: 'creator', title: `E2E ${tag} {{qn}} moved to {{status}}` } },
        ],
      },
    });
    expect(res.status(), await res.text()).toBe(200);
    const wf = (await res.json()).workflow;
    made.push(wf.id);
    expect(wf.sentence).toMatch(new RegExp(`When a quote moves to ${target}`));

    await admin().from('quotations').update({ status: target }).eq('id', q.id);
    const ev = await post(request, '/api/events', { type: 'quote.status_changed', quote_id: q.id, data: { from: 'Inquiry', to: target } });
    expect(ev.status(), await ev.text()).toBe(200);
    expect((await ev.json()).workflows).toBe(1);

    const { data: tasks } = await store('task').contains('metadata', { source_ref: wf.id });
    expect(tasks).toHaveLength(1);
    expect(tasks![0].label).toBe(`E2E ${tag} follow ${q.qn}`);
    expect(tasks![0].metadata).toMatchObject({ type: 'todo', status: 'open', quote_id: q.id });
    expect(String(tasks![0].metadata.assigned_email).toLowerCase()).toBe(actor.email.toLowerCase());
    const { data: runs } = await store('workflow_run').contains('metadata', { workflow_id: wf.id });
    expect(runs).toHaveLength(1);
    expect(runs![0].metadata.outcome).toBe('done');
    const { data: notes } = await store('notification').like('label', `E2E ${tag} ${q.qn} moved%`);
    expect(notes!.length).toBeGreaterThanOrEqual(1);

    // an event that does not match the condition does nothing
    const other = await post(request, '/api/events', { type: 'quote.status_changed', quote_id: quiet.id, data: { from: 'Inquiry', to: target } });
    expect((await other.json()).workflows).toBe(0);
  });

  test('a deleted step can be put back: every change keeps the version it replaced, and the original', async ({ request }) => {
    const patch = (id: string, data: any) => request.patch(`${ENV.baseUrl}/api/workflows/${id}`, { headers: authed(token), data });
    const two = [
      { type: 'notify', params: { to: 'managers', title: `E2E ${tag} first` } },
      { type: 'create_task', params: { title: `E2E ${tag} second`, assign_to: 'owner', due_in_days: 1 } },
    ];
    const res = await post(request, '/api/workflows', { name: `E2E ${tag} versions`, workflow: { trigger: { type: 'manual' }, conditions: [], actions: two } });
    const wf = (await res.json()).workflow; made.push(wf.id);
    const steps = async () => ((await admin().from('master_data').select('metadata').eq('id', wf.id).single()).data as any).metadata;

    // switching it off and on is not a version
    await patch(wf.id, { enabled: false }); await patch(wf.id, { enabled: true });
    expect((await steps()).history || []).toHaveLength(0);

    // the second step is deleted by mistake
    const cut = await patch(wf.id, { workflow: { trigger: { type: 'manual' }, conditions: [], actions: [two[0]] } });
    expect(cut.status(), await cut.text()).toBe(200);
    let m = await steps();
    expect(m.actions).toHaveLength(1);
    expect(m.history).toHaveLength(1);
    expect(m.history[0]).toMatchObject({ name: `E2E ${tag} versions`, replaced_by: expect.stringMatching(/@/) });
    expect(m.history[0].actions.map((a: any) => a.params.title)).toEqual([`E2E ${tag} first`, `E2E ${tag} second`]);
    expect(m.original.actions).toHaveLength(2);

    // another edit, then back to the original
    await patch(wf.id, { name: `E2E ${tag} renamed` });
    const back = await patch(wf.id, { restore: 'original' });
    expect(back.status(), await back.text()).toBe(200);
    m = await steps();
    expect(m.actions.map((a: any) => a.params.title)).toEqual([`E2E ${tag} first`, `E2E ${tag} second`]);
    expect(m.enabled).toBe(true);
    expect(((await admin().from('master_data').select('label').eq('id', wf.id).single()).data as any).label).toBe(`E2E ${tag} versions`);
    // the restore is itself a version, so it can be undone
    expect(m.history).toHaveLength(3);
    expect(m.history[0].actions).toHaveLength(1);
    expect(m.history[0].name).toBe(`E2E ${tag} renamed`);
    const undo = await patch(wf.id, { restore: 0 });
    expect(undo.status()).toBe(200);
    expect((await steps()).actions).toHaveLength(1);

    expect((await patch(wf.id, { restore: 99 })).status()).toBe(400);
  });

  test('a step set to Done records what the automation did in Done, never as a to-do', async ({ request }) => {
    const res = await post(request, '/api/workflows', {
      name: `E2E ${tag} record`,
      workflow: { trigger: { type: 'manual' }, conditions: [], actions: [{ type: 'create_task', params: { title: `E2E ${tag} order {{qn}} emailed`, assign_to: 'creator', due_in_days: 1, done: true } }] },
    });
    expect(res.status(), await res.text()).toBe(200);
    const wf = (await res.json()).workflow; made.push(wf.id);
    expect(wf.sentence).toMatch(/in Done/);
    const run = await post(request, `/api/workflows/${wf.id}/run`, { quote_id: q.id });
    expect(run.status(), await run.text()).toBe(200);
    const { data: tasks } = await store('task').contains('metadata', { source_ref: wf.id });
    expect(tasks).toHaveLength(1);
    expect(tasks![0].metadata).toMatchObject({ type: 'todo', status: 'done', due_at: null, decided_by: expect.stringContaining('record') });
    // not in anybody's open list, and nobody was notified about it
    const open = await (await request.get(`${ENV.baseUrl}/api/tasks?status=open&scope=all`, { headers: authed(token) })).json();
    expect(open.tasks.some((t: any) => t.id === tasks![0].id)).toBe(false);
    const { data: notes } = await store('notification').like('label', `%E2E ${tag} order%`);
    expect(notes).toHaveLength(0);
  });

  test('an applied automation emails on its own; a step set to ask first waits in Permissions', async ({ request }) => {
    const make = async (name: string, approval: boolean) => {
      const res = await post(request, '/api/workflows', {
        name: `E2E ${tag} ${name}`,
        workflow: { trigger: { type: 'manual' }, conditions: [], actions: [{ type: 'send_email', params: { to: 'client', subject: `E2E ${tag} ${name} {{qn}}`, body: 'Dear {{contact}}, checking in on {{qn}}.' }, approval }] },
      });
      expect(res.status(), await res.text()).toBe(200);
      const wf = (await res.json()).workflow; made.push(wf.id);
      expect(wf.actions[0].approval).toBe(approval);
      return wf;
    };

    // no OK needed: the automation was the permission, so it sends (to the test address on the quote)
    const auto = await make('auto', false);
    const run = await post(request, `/api/workflows/${auto.id}/run`, { quote_id: q.id });
    expect(run.status(), await run.text()).toBe(200);
    expect((await store('task').contains('metadata', { source_ref: auto.id })).data).toHaveLength(0);
    const { data: sent } = await admin().from('sent_emails').select('id').eq('tenant_id', actor.tenantId).eq('subject', `E2E ${tag} auto ${q.qn}`);
    expect(sent).toHaveLength(1);
    // the sent copy says an automation sent it, not a person
    const { data: copy } = await store('outbound_email').like('label', `E2E ${tag} auto%`);
    expect(copy![0].metadata).toMatchObject({ source: 'automation', sent_by: null, ai_drafted: true });

    // asks first: lands in Permissions, nothing sent
    const ask = await make('ask', true);
    await post(request, `/api/workflows/${ask.id}/run`, { quote_id: q.id });
    const { data: tasks } = await store('task').contains('metadata', { source_ref: ask.id });
    expect(tasks).toHaveLength(1);
    expect(tasks![0].metadata).toMatchObject({ type: 'approval', status: 'open' });
    expect(tasks![0].metadata.action.kind).toBe('send_email');
    expect(tasks![0].metadata.action.payload.subject).toBe(`E2E ${tag} ask ${q.qn}`);
    const { data: none } = await admin().from('sent_emails').select('id').eq('tenant_id', actor.tenantId).eq('subject', `E2E ${tag} ask ${q.qn}`);
    expect(none).toHaveLength(0);
  });

  test('a dry run shows what would happen and changes nothing', async ({ request }) => {
    const before = (await store('task')).data!.length;
    const res = await post(request, '/api/workflows/draft/dry-run', {
      name: 'Chase',
      workflow: { trigger: { type: 'quote.quiet', days: 7 }, conditions: [{ field: 'qn', op: 'eq', value: quiet.qn }], actions: [{ type: 'ai_follow_up', params: {} }, { type: 'change_status', params: { status: stages[0] } }] },
    });
    expect(res.status(), await res.text()).toBe(200);
    const out = await res.json();
    expect(out.matched).toBe(1);
    expect(out.samples[0].qn).toBe(quiet.qn);
    expect(out.samples[0].days_quiet).toBeGreaterThanOrEqual(7);
    expect(out.samples[0].steps.every((s: any) => /^Would|No client email/.test(s.detail))).toBe(true);
    expect((await store('task')).data!.length).toBe(before);
    const { data: still } = await admin().from('quotations').select('status').eq('id', quiet.id).single();
    expect(still!.status).toBe('Inquiry');
  });

  test('two rules that trigger each other do not loop', async ({ request }) => {
    test.skip(stages.length < 2, 'needs two stages besides Inquiry');
    const [a, b] = stages;
    const mk = async (name: string, to: string, then: string) => {
      const r = await post(request, '/api/workflows', { name, workflow: { trigger: { type: 'quote.status_changed', to }, conditions: [{ field: 'qn', op: 'eq', value: quiet.qn }], actions: [{ type: 'change_status', params: { status: then } }] } });
      expect(r.status(), await r.text()).toBe(200);
      const wf = (await r.json()).workflow; made.push(wf.id); return wf;
    };
    const wa = await mk(`E2E ${tag} ping`, a, b);
    const wb = await mk(`E2E ${tag} pong`, b, a);
    await admin().from('quotations').update({ status: a }).eq('id', quiet.id);
    const ev = await post(request, '/api/events', { type: 'quote.status_changed', quote_id: quiet.id, data: { from: 'Inquiry', to: a } });
    expect(ev.status(), await ev.text()).toBe(200);
    const runsOf = async (id: string) => (await store('workflow_run').contains('metadata', { workflow_id: id })).data!.length;
    await waitFor(async () => (await runsOf(wa.id)) >= 1, 15_000, 500, 'first rule ran');
    expect(await runsOf(wa.id)).toBe(1);
    expect(await runsOf(wb.id)).toBeLessThanOrEqual(1);
    for (const id of [wa.id, wb.id]) await request.patch(`${ENV.baseUrl}/api/workflows/${id}`, { headers: authed(token), data: { enabled: false } });
  });

  test('the browser can only report its own kinds of event, on quotes in its workspace', async ({ request }) => {
    expect((await post(request, '/api/events', { type: 'email.received', quote_id: q.id })).status()).toBe(400);
    expect((await post(request, '/api/events', { type: 'quote.updated', quote_id: crypto.randomUUID() })).status()).toBe(400);
  });

  test('automations can be switched off, renamed and deleted', async ({ request }) => {
    const id = made[0];
    const off = await request.patch(`${ENV.baseUrl}/api/workflows/${id}`, { headers: authed(token), data: { enabled: false, name: `E2E ${tag} renamed` } });
    expect(off.status(), await off.text()).toBe(200);
    expect((await off.json()).workflow).toMatchObject({ enabled: false, name: `E2E ${tag} renamed` });
    const list = await (await request.get(`${ENV.baseUrl}/api/workflows`, { headers: authed(token) })).json();
    expect(list.workflows.find((w: any) => w.id === id)?.enabled).toBe(false);
    const del = await request.delete(`${ENV.baseUrl}/api/workflows/${id}`, { headers: authed(token) });
    expect(del.status()).toBe(200);
    expect((await request.get(`${ENV.baseUrl}/api/workflows/${id}`, { headers: authed(token) })).status()).toBe(400);
  });

  test('the newer triggers, conditions and steps are checked, and unsafe web addresses refused', async ({ request }) => {
    const save = (name: string, workflow: any) => post(request, '/api/workflows', { name: `E2E ${tag} ${name}`, workflow });
    const ok = async (name: string, workflow: any) => { const r = await save(name, workflow); expect(r.status(), await r.text()).toBe(200); const w = (await r.json()).workflow; made.push(w.id); return w; };

    const weekly = await ok('weekly', { trigger: { type: 'schedule.weekly', weekday: 1 }, conditions: [], actions: [{ type: 'stats_report', params: { to: 'managers' } }] });
    expect(weekly.trigger).toEqual({ type: 'schedule.weekly', weekday: 1, time: '09:00' });
    expect((await save('bad day', { trigger: { type: 'schedule.monthly', day: 31 }, conditions: [], actions: [{ type: 'notify', params: { to: 'managers', title: 'x' } }] })).status()).toBe(400);
    expect((await save('bad metric', { trigger: { type: 'stats.threshold', metric: 'mood', op: 'gt', value: 1 }, conditions: [], actions: [{ type: 'notify', params: { to: 'managers', title: 'x' } }] })).status()).toBe(400);
    for (const bad of ['http://example.com/x', 'https://localhost/x', 'https://10.0.0.5/x', 'https://192.168.1.2/x', 'https://169.254.169.254/latest']) {
      const r = await save('bad url', { trigger: { type: 'manual' }, conditions: [], actions: [{ type: 'http_request', params: { url: bad } }] });
      expect(r.status(), bad).toBe(400);
    }
    // date and product conditions keep their meaning
    const dated = await ok('dated', { trigger: { type: 'quote.created' }, conditions: [{ field: 'quote_date', op: 'gt', value: '2026-01-01' }, { field: 'product', op: 'contains', value: 'flange' }], actions: [{ type: 'set_tag', params: { color: 'green' } }] });
    expect(dated.conditions[0]).toEqual({ field: 'quote_date', op: 'gt', value: '2026-01-01' });

    // a numbers trigger, tried without running: it reports what it would send
    const dry = await post(request, '/api/workflows/draft/dry-run', { name: 'Numbers', workflow: { trigger: { type: 'stats.threshold', metric: 'open_quotes', op: 'gte', value: 0 }, conditions: [{ field: 'weekday', op: 'neq', value: 'Nowday' }], actions: [{ type: 'stats_report', params: { to: 'managers' } }] } });
    expect(dry.status(), await dry.text()).toBe(200);
    expect((await dry.json()).samples[0].steps[0].detail).toMatch(/^Would send: Pipeline/);
  });
});
