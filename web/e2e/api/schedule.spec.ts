import { test, expect } from '@playwright/test';
import { admin, resolveActor, Actor, Cleanup } from '../helpers/db';
import { ENV, protectionHeaders, runTag } from '../helpers/env';
import { makeQuote, TestQuote } from '../helpers/fixtures';
import { userToken, authed } from '../helpers/agent';
import { latestSlot, onceAt, slotDue, normTime } from '../../lib/platform/schedule';
import { describeTrigger } from '../../lib/platform/workflowTemplates';

/**
 * Automations on a clock (any time of day, every few hours, once) and the AI steps that let an
 * automation do what no ready-made step does. Every record made here is removed afterwards.
 */

const IST = 5.5 * 3600e3;
/** epoch ms of an India date and time */
const ist = (y: number, mo: number, d: number, h: number, mi: number) => Date.UTC(y, mo - 1, d, h, mi) - IST;
/** "HH:MM" India time, `min` minutes from now */
const istTime = (min: number) => new Date(Date.now() + IST + min * 60e3).toISOString().slice(11, 16);

test.describe('When a scheduled automation is due (pure)', () => {
  test('times parse, and the slot is the latest one at or before now', () => {
    expect(normTime('9:05')).toBe('09:05');
    expect(normTime('18:30')).toBe('18:30');
    expect(normTime('25:00')).toBeNull();
    const now = ist(2026, 12, 4, 17, 0); // Friday 4 Dec 2026, 5 pm
    expect(latestSlot({ type: 'schedule.daily', time: '18:30' }, now)).toBe(ist(2026, 12, 3, 18, 30));
    expect(latestSlot({ type: 'schedule.daily', time: '16:45' }, now)).toBe(ist(2026, 12, 4, 16, 45));
    expect(latestSlot({ type: 'schedule.weekly', weekday: 1, time: '10:00' }, now)).toBe(ist(2026, 11, 30, 10, 0)); // last Monday
    expect(latestSlot({ type: 'schedule.monthly', day: 5, time: '09:00' }, now)).toBe(ist(2026, 11, 5, 9, 0));
    expect(onceAt('2026-12-10T15:00')).toBe(ist(2026, 12, 10, 15, 0));
  });

  test('a slot runs once: not before its time, once after, not again', () => {
    const t = { type: 'schedule.daily' as const, time: '18:30' };
    const checked = ist(2026, 12, 4, 18, 0);
    expect(slotDue(t, checked, ist(2026, 12, 4, 18, 29))).toBe(false);
    expect(slotDue(t, checked, ist(2026, 12, 4, 18, 31))).toBe(true);
    expect(slotDue(t, ist(2026, 12, 4, 18, 31), ist(2026, 12, 4, 22, 0))).toBe(false);
    // missed while nothing ticked: runs at the next tick
    expect(slotDue(t, checked, ist(2026, 12, 5, 9, 0))).toBe(true);
    // every 3 hours, from the last look
    expect(slotDue({ type: 'schedule.hourly', hours: 3 }, checked, checked + 2.5 * 3600e3)).toBe(false);
    expect(slotDue({ type: 'schedule.hourly', hours: 3 }, checked, checked + 3 * 3600e3)).toBe(true);
    // once: only if its moment came after the last look
    const once = { type: 'schedule.once' as const, at: '2026-12-04T18:15' };
    expect(slotDue(once, checked, ist(2026, 12, 4, 18, 20))).toBe(true);
    expect(slotDue(once, ist(2026, 12, 4, 18, 16), ist(2026, 12, 4, 19, 0))).toBe(false);
  });

  test('the sentence says the time', () => {
    expect(describeTrigger({ type: 'schedule.daily', time: '18:30' })).toBe('Every day at 6:30 pm');
    expect(describeTrigger({ type: 'schedule.weekly', weekday: 5, time: '07:05' })).toBe('Every Friday at 7:05 am');
    expect(describeTrigger({ type: 'schedule.hourly', hours: 4 })).toBe('Every 4 hours');
    expect(describeTrigger({ type: 'schedule.once', at: '2026-12-10T15:00' })).toBe('Once, on 10 Dec 2026 at 3:00 pm');
  });
});

test.describe.serial('Automations at any time, and AI steps', () => {
  let actor: Actor; let tag: string; let token: string; let q: TestQuote;
  const cleanup = new Cleanup();
  const made: string[] = [];
  const post = (request: any, path: string, data: any) => request.post(`${ENV.baseUrl}${path}`, { headers: authed(token), data, timeout: 170_000 });
  const wf = (id: string) => admin().from('master_data').select('metadata').eq('id', id).single();
  const cron = (request: any) => request.get(`${ENV.baseUrl}/api/cron/tick?tenant=${actor.tenantId}`, { headers: { ...protectionHeaders(), authorization: `Bearer ${process.env.CRON_SECRET}` } });
  const notes = async () => (await admin().from('master_data').select('id, label').eq('tenant_id', actor.tenantId).eq('category', 'notification').like('label', `%${tag}%`)).data || [];

  test.beforeAll(async () => {
    actor = await resolveActor(); tag = runTag(); token = await userToken();
    q = await makeQuote(actor, cleanup, `${tag}-sched`, { status: 'Inquiry' });
  });

  test.afterAll(async () => {
    for (const id of made) {
      await admin().from('master_data').delete().eq('tenant_id', actor.tenantId).eq('category', 'workflow').eq('id', id);
      await admin().from('master_data').delete().eq('tenant_id', actor.tenantId).eq('category', 'workflow_run').contains('metadata', { workflow_id: id });
      await admin().from('master_data').delete().eq('tenant_id', actor.tenantId).eq('category', 'task').contains('metadata', { source_ref: id });
    }
    await admin().from('master_data').delete().eq('tenant_id', actor.tenantId).eq('category', 'notification').like('label', `%${tag}%`);
    await admin().from('master_data').delete().eq('tenant_id', actor.tenantId).eq('category', 'comment').eq('metadata->>quote_id', q.id);
    await cleanup.run();
  });

  test('times are checked: a bad time, hours or date is refused with a reason', async ({ request }) => {
    const step = [{ type: 'notify', params: { to: 'creator', title: `E2E ${tag}` } }];
    const bad = async (trigger: any, re: RegExp) => {
      const r = await post(request, '/api/workflows', { name: `E2E ${tag} bad`, workflow: { trigger, conditions: [], actions: step } });
      expect(r.status()).toBe(400);
      expect((await r.json()).error).toMatch(re);
    };
    await bad({ type: 'schedule.daily', time: '25:10' }, /hours and minutes/);
    await bad({ type: 'schedule.hourly', hours: 0 }, /1 to 12/);
    await bad({ type: 'schedule.once' }, /date and time/);
  });

  test('the scheduler runs a daily automation at its own time, once', async ({ request }) => {
    test.skip(!process.env.CRON_SECRET, 'CRON_SECRET is not set locally');
    const time = istTime(-1); // a minute ago, India time
    const res = await post(request, '/api/workflows', {
      name: `E2E ${tag} at ${time}`,
      workflow: { trigger: { type: 'schedule.daily', time }, conditions: [], actions: [{ type: 'notify', params: { to: 'creator', title: `E2E ${tag} daily at {{workflow}}` } }] },
    });
    expect(res.status(), await res.text()).toBe(200);
    const id = (await res.json()).workflow.id; made.push(id);

    // first look only sets the baseline: a slot that passed before it was saved does not run
    expect((await cron(request)).status()).toBe(200);
    expect((await wf(id)).data!.metadata.last_checked_at).toBeTruthy();
    expect(await notes()).toHaveLength(0);

    // as if it was last checked yesterday evening: today's slot is due and runs, once
    const { data } = await wf(id);
    await admin().from('master_data').update({ metadata: { ...data!.metadata, last_checked_at: new Date(Date.now() - 20 * 3600e3).toISOString() } }).eq('id', id);
    expect((await cron(request)).status()).toBe(200);
    expect(await notes()).toHaveLength(1);
    expect((await cron(request)).status()).toBe(200);
    expect(await notes()).toHaveLength(1);
  });

  test('the app ticks the scheduler for its own workspace; it needs a signed-in user', async ({ request }) => {
    expect((await request.post(`${ENV.baseUrl}/api/workflows/tick`, { headers: protectionHeaders() })).status()).toBe(401);
    const r = await post(request, '/api/workflows/tick', {});
    expect(r.status()).toBe(200);
    expect(await r.json()).toEqual(expect.objectContaining({ ran: expect.any(Number) }));
  });

  test('an AI check that says no skips the steps after it', async ({ request }) => {
    test.setTimeout(120_000);
    const res = await post(request, '/api/workflows', {
      name: `E2E ${tag} check no`,
      workflow: {
        trigger: { type: 'manual' }, conditions: [{ field: 'qn', op: 'eq', value: q.qn }],
        actions: [
          { type: 'ai_check', params: { question: 'the quote is worth more than ₹50 crore' } },
          { type: 'notify', params: { to: 'creator', title: `E2E ${tag} should not happen` } },
        ],
      },
    });
    expect(res.status(), await res.text()).toBe(200);
    const id = (await res.json()).workflow.id; made.push(id);
    const run = await (await post(request, `/api/workflows/${id}/run`, { quote_id: q.id })).json();
    const steps = run.results[0].steps;
    expect(steps[0].outcome, steps[0].detail).toBe('skipped');
    expect(steps[1].outcome).toBe('skipped');
    expect((await notes()).filter((n: any) => /should not happen/.test(n.label))).toHaveLength(0);
  });

  test('the AI builds an automation from plain words: its own time, and an AI step when nothing ready-made fits', async ({ request }) => {
    test.setTimeout(180_000);
    const ask = async (text: string) => {
      const r = await post(request, '/api/workflows/from-text', { text });
      expect(r.status(), await r.text()).toBe(200);
      return (await r.json()).workflow;
    };
    const weekly = await ask('Every Tuesday at 4:30 pm, go through the quotes that are in negotiation and add a team note on each one saying what the client is most likely to object to.');
    expect(weekly.trigger).toMatchObject({ type: 'schedule.weekly', weekday: 2, time: '16:30' });
    expect(weekly.actions.map((a: any) => a.type)).toContain('ai_task');
    const once = await ask('On 15 January 2027 at 3 pm, remind me to renew the GST certificate.');
    expect(once.trigger).toMatchObject({ type: 'schedule.once', at: '2027-01-15T15:00' });
    expect(once.actions.length).toBeGreaterThan(0);
  });

  test('"AI does it" never emails someone outside the quote on its own: it waits for an OK', async ({ request }) => {
    test.setTimeout(180_000);
    const outsider = `outsider-${tag}@e2e-elsewhere.test`;
    const res = await post(request, '/api/workflows', {
      name: `E2E ${tag} ai outsider`,
      workflow: {
        trigger: { type: 'manual' }, conditions: [{ field: 'qn', op: 'eq', value: q.qn }],
        actions: [{ type: 'ai_task', params: { instructions: `Email ${outsider} a short summary of quote {{qn}}: the client's name and stage. Subject: "Summary {{qn}}".` } }],
      },
    });
    expect(res.status(), await res.text()).toBe(200);
    const id = (await res.json()).workflow.id; made.push(id);
    const run = await (await post(request, `/api/workflows/${id}/run`, { quote_id: q.id })).json();
    const step = run.results[0].steps[0];
    expect(step.outcome, step.detail).toBe('queued');
    expect(step.detail).toMatch(/not this quote's client or the team/);
    const { data: tasks } = await admin().from('master_data').select('id, metadata').eq('tenant_id', actor.tenantId).eq('category', 'task').eq('metadata->>source_ref', id);
    expect((tasks || []).length).toBeGreaterThan(0);
    for (const t of tasks || []) await admin().from('master_data').delete().eq('id', t.id);
    const { data: sent } = await admin().from('master_data').select('id').eq('tenant_id', actor.tenantId).eq('category', 'outbound_email').contains('metadata', { to: [outsider] });
    expect(sent || []).toHaveLength(0);
  });

  test('"AI does it" carries out an instruction no ready-made step covers, with its own tools', async ({ request }) => {
    test.setTimeout(180_000);
    const res = await post(request, '/api/workflows', {
      name: `E2E ${tag} ai task`,
      workflow: {
        trigger: { type: 'manual' }, conditions: [{ field: 'qn', op: 'eq', value: q.qn }],
        actions: [{ type: 'ai_task', params: { instructions: `Look up quote {{qn}} and add a team note to it that says exactly: "E2E ${tag} checked by AI", followed by the client's company name.` } }],
      },
    });
    expect(res.status(), await res.text()).toBe(200);
    const id = (await res.json()).workflow.id; made.push(id);
    const run = await (await post(request, `/api/workflows/${id}/run`, { quote_id: q.id })).json();
    const step = run.results[0].steps[0];
    expect(step.outcome, step.detail).toBe('done');
    const { data: comments } = await admin().from('master_data').select('metadata').eq('tenant_id', actor.tenantId).eq('category', 'comment').eq('metadata->>quote_id', q.id);
    const body = (comments || []).map((c: any) => c.metadata.body).join('\n');
    expect(body).toContain(`E2E ${tag} checked by AI`);
    expect(body).toContain(`E2E Co ${tag}-sched`);
  });
});
