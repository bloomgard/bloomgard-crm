import { test, expect } from '@playwright/test';
import { admin, resolveActor, Actor } from '../helpers/db';
import { ENV, runTag, protectionHeaders } from '../helpers/env';
import { userToken, authed } from '../helpers/agent';

/**
 * Company data (several named datasheets), the AI filing a spreadsheet as one, and the reply
 * library that teaches the AI how each person writes.
 */
test.describe.serial('Company data and the reply library', () => {
  let actor: Actor; let token: string; let tag: string;
  const url = (p: string) => `${ENV.baseUrl}${p}`;
  const made: string[] = [];

  test.beforeAll(async () => { actor = await resolveActor(); token = await userToken(); tag = runTag(); });
  test.afterAll(async () => {
    for (const name of made) await (await fetch(url('/api/datasheets'), { method: 'POST', headers: authed(token), body: JSON.stringify({ action: 'delete', id: name }) })).text().catch(() => '');
    await admin().from('master_data').delete().eq('tenant_id', actor.tenantId).eq('category', 'upload').like('label', `%${tag}%`);
    await admin().from('master_data').delete().eq('tenant_id', actor.tenantId).eq('category', 'datasheet').like('label', `%${tag}%`);
  });

  test('both routes refuse a caller without a session', async ({ request }) => {
    for (const p of ['/api/datasheets', '/api/style']) expect((await request.get(url(p), { headers: protectionHeaders() })).status(), p).toBe(401);
  });

  test('a datasheet is created with rows, read back, given a "use when", and the built-in Products cannot be deleted', async ({ request }) => {
    const name = `Pipe prices ${tag}`;
    const res = await request.post(url('/api/datasheets'), { headers: authed(token), data: { action: 'create', name, description: 'HDPE pipe list prices', columns: ['Size', 'Class', 'Price'], rows: [['110mm', 'PN10', '420'], ['160mm', 'PN10', '780'], ['160mm', 'PN16', '910']] } });
    expect(res.status(), await res.text()).toBe(200);
    made.push(name);

    const list = await (await request.get(url('/api/datasheets'), { headers: authed(token) })).json();
    const sheet = list.sheets.find((s: any) => s.name === name);
    expect(sheet).toMatchObject({ builtin: false, rows: 3, keys: ['Size', 'Class', 'Price'] });
    expect(list.sheets.slice(0, 2).map((s: any) => s.tab_type)).toEqual(['manual', 'auto']);

    const rows = await (await request.get(url(`/api/datasheets?sheet=${encodeURIComponent(name)}&q=160mm`), { headers: authed(token) })).json();
    expect(rows.columns).toEqual(['Size', 'Class', 'Price']);
    expect(rows.rows).toEqual(expect.arrayContaining([{ Size: '160mm', Class: 'PN10', Price: '780' }, { Size: '160mm', Class: 'PN16', Price: '910' }]));
    expect(rows.total).toBe(2);

    expect((await request.post(url('/api/datasheets'), { headers: authed(token), data: { action: 'update', id: sheet.id, use_when: 'an email asks about pipe sizes or pipe prices' } })).status()).toBe(200);
    const again = (await (await request.get(url('/api/datasheets'), { headers: authed(token) })).json()).sheets.find((s: any) => s.name === name);
    expect(again.use_when).toBe('an email asks about pipe sizes or pipe prices');

    const dup = await request.post(url('/api/datasheets'), { headers: authed(token), data: { action: 'create', name } });
    expect(dup.status()).toBe(400);
    const builtin = await request.post(url('/api/datasheets'), { headers: authed(token), data: { action: 'delete', id: 'manual' } });
    expect(builtin.status()).toBe(400);
    expect((await builtin.json()).error).toMatch(/built in/);
  });

  test('a spreadsheet attached in the chat is filed as a datasheet by the AI, after the person confirms', async ({ request }) => {
    const up = await request.post(url('/api/datasheets'), { headers: authed(token), data: { action: 'upload', name: `terms-${tag}.xlsx`, columns: ['Term', 'Days'], rows: [['Advance', '0'], ['Credit', '30'], ['Extended credit', '60']] } });
    expect(up.status(), await up.text()).toBe(200);
    const { upload_id, rows } = await up.json();
    expect(rows).toBe(3);
    const name = `Payment terms ${tag}`;
    const res = await request.post(url('/api/agent/execute'), { headers: authed(token), data: { kind: 'create_datasheet', payload: { name, upload_id, use_when: 'an email asks about payment terms' } } });
    expect(res.status(), await res.text()).toBe(200);
    made.push(name);
    const r = await (await request.get(url(`/api/datasheets?sheet=${encodeURIComponent(name)}`), { headers: authed(token) })).json();
    expect(r.total).toBe(3);
    expect(r.sheet.use_when).toBe('an email asks about payment terms');
  });

  test('the reply library keeps what you wrote and what you changed in AI drafts, and can forget one', async ({ request }) => {
    const mk = async (subject: string, data: any) => (await admin().from('master_data').insert({ tenant_id: actor.tenantId, category: 'outbound_email', label: subject, metadata: { to: ['x@e2e.test'], from: 'x', subject, message_id: `m-${subject}`, thread_key: `m-${subject}`, source: 'inbox', sent_by: actor.email, ...data } }).select('id').single()).data!.id;
    const written = await mk(`Written ${tag}`, { text: `Hi Rohit,\n\nThanks for the order, dispatching Monday.\n\nCheers, Ansh ${tag}`, ai_drafted: false });
    const edited = await mk(`Edited ${tag}`, { text: `Hi Meera, short update: samples ship tomorrow. Ansh ${tag}`, ai_drafted: false, edited: true, draft_text: `Dear Ms. Iyer, I hope this email finds you well. Kindly note the samples will be dispatched tomorrow. Regards ${tag}` });
    const unchanged = await mk(`Unchanged ${tag}`, { text: `AI text sent as is ${tag}`, ai_drafted: true });
    try {
      const v = await (await request.get(url('/api/style'), { headers: authed(token) })).json();
      const mine = v.recent.filter((e: any) => String(e.subject).includes(tag));
      expect(mine.map((e: any) => e.kind).sort()).toEqual(['edited', 'written']);   // the unchanged AI draft is not learned from
      expect(mine.find((e: any) => e.kind === 'edited').draft).toContain('I hope this email finds you well');
      const after = await (await request.post(url('/api/style'), { headers: authed(token), data: { action: 'forget', id: written } })).json();
      expect(after.recent.some((e: any) => e.id === written)).toBe(false);
      const off = await (await request.post(url('/api/style'), { headers: authed(token), data: { action: 'toggle', enabled: false } })).json();
      expect(off.enabled).toBe(false);
      expect((await (await request.post(url('/api/style'), { headers: authed(token), data: { action: 'toggle', enabled: true } })).json()).enabled).toBe(true);
    } finally {
      await admin().from('master_data').delete().in('id', [written, edited, unchanged]);
    }
  });
});
