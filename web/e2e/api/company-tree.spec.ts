import { test, expect } from '@playwright/test';
import { createClient } from '@supabase/supabase-js';
import { admin, resolveActor, Actor, Cleanup } from '../helpers/db';
import { ENV, need, runTag } from '../helpers/env';
import { userToken, authed, ask } from '../helpers/agent';

/**
 * Company data as a drive (folders, tables, any file), read only for sales agents; what Bloomgard AI
 * learns (Auto-captured) and the questions it asks; new product development from the chat; and the
 * New message address suggestions, which never show a colleague's correspondents.
 */
test.describe.serial('Company data tree, AI learning, new products, mail suggestions', () => {
  let actor: Actor; let token: string; let tag: string;
  let mate: { id: string; email: string; token: string };
  const cleanup = new Cleanup();
  const url = (p: string) => `${ENV.baseUrl}${p}`;
  const folder = () => `E2E tree ${tag}`;

  const items = async (t = token) => (await (await fetch(url('/api/datasheets'), { headers: authed(t) })).json()).sheets as any[];
  const post = (path: string, body: any, t = token) => fetch(url(path), { method: 'POST', headers: authed(t), body: JSON.stringify(body) });

  test.beforeAll(async () => {
    actor = await resolveActor(); token = await userToken(); tag = runTag();
    // a sales agent in the same workspace
    const email = `e2e-tree-${tag}@e2e-${tag}.test`; const password = `kora-${tag}-tree`;
    const { data: u, error } = await admin().auth.admin.createUser({ email, password, email_confirm: true });
    if (error || !u?.user) throw new Error(`agent: ${error?.message}`);
    await admin().from('profiles').upsert({ id: u.user.id, email, tenant_id: actor.tenantId, role: 'agent', full_name: `Tara ${tag}` }, { onConflict: 'id' });
    cleanup.add(async () => { await admin().from('profiles').delete().eq('id', u.user!.id); await admin().auth.admin.deleteUser(u.user!.id); });
    const sb = createClient(need('NEXT_PUBLIC_SUPABASE_URL'), need('NEXT_PUBLIC_SUPABASE_ANON_KEY'), { auth: { persistSession: false } });
    const { data: s } = await sb.auth.signInWithPassword({ email, password });
    mate = { id: u.user.id, email, token: s!.session!.access_token };

    // Bloomgard AI keeps at most 10 open questions a workspace (lib/aiLearn.ts MAX_OPEN). Other specs'
    // mail and catalogue fixtures leave some behind in this test workspace, so make room first.
    await admin().from('master_data').delete().eq('tenant_id', actor.tenantId).eq('category', 'ai_question').eq('metadata->>status', 'open');

    cleanup.add(async () => {
      // everything this run made in Company data (folders delete their contents and stored files)
      for (const it of (await items()).filter((x) => x.type === 'folder' && !x.folder && (x.name === folder() || x.name === 'New products'))) {
        if (it.name === 'New products') {
          const kids = (await items()).filter((x) => x.folder === 'New products' && x.name.includes(tag.toUpperCase()));
          for (const k of kids) await post('/api/datasheets', { action: 'delete', id: k.id });
          if (!(await items()).some((x) => x.folder === 'New products')) await post('/api/datasheets', { action: 'delete', id: it.id });
        } else await post('/api/datasheets', { action: 'delete', id: it.id });
      }
      await admin().from('master_data').delete().eq('tenant_id', actor.tenantId).eq('category', 'ai_question').like('label', `%${tag}%`);
    });
  });
  test.afterAll(async () => { await cleanup.run(); });

  test('folders hold tables and files of any type; a file opens through a signed link', async () => {
    const f = await post('/api/datasheets', { action: 'create', type: 'folder', name: folder() });
    expect(f.status, await f.clone().text()).toBe(200);
    const sub = await post('/api/datasheets', { action: 'create', type: 'folder', name: 'Pumps', folder: folder() });
    expect(sub.status).toBe(200);
    // creating the same folder again returns it rather than failing
    expect((await (await post('/api/datasheets', { action: 'create', type: 'folder', name: 'Pumps', folder: folder() })).json()).existed).toBe(true);

    const t = await post('/api/datasheets', { action: 'create', name: 'Rates', folder: `${folder()}/Pumps`, columns: ['Item', 'Rate'], rows: [['P-1', '100'], ['P-3', '300']] });
    expect(t.status, await t.clone().text()).toBe(200);

    // any file: slot, upload straight to storage, then keep it as an item
    const body = Buffer.from(`Pump P-1 is a 2 HP centrifugal pump. ${tag}`);
    const slot = await (await post('/api/company-data', { action: 'slot', filename: 'p1-notes.txt', size: body.length })).json();
    expect(slot.path).toContain(`${actor.tenantId}/company/`);
    const sb = createClient(need('NEXT_PUBLIC_SUPABASE_URL'), need('NEXT_PUBLIC_SUPABASE_ANON_KEY'), { auth: { persistSession: false } });
    const up = await sb.storage.from('email-files').uploadToSignedUrl(slot.path, slot.token, body, { contentType: 'text/plain' });
    expect(up.error).toBeNull();
    const kept = await post('/api/company-data', { action: 'file', path: slot.path, filename: 'p1-notes.txt', size: body.length, type: 'text/plain', folder: `${folder()}/Pumps` });
    expect(kept.status, await kept.clone().text()).toBe(200);
    const file = await kept.json();

    const all = await items();
    const inPumps = all.filter((x) => x.folder === `${folder()}/Pumps`).map((x) => [x.name, x.type]);
    expect(inPumps).toEqual(expect.arrayContaining([['Rates', 'table'], ['p1-notes.txt', 'file']]));

    const link = await (await fetch(url(`/api/company-data?file=${file.id}`), { headers: authed(token) })).json();
    expect(link.url).toMatch(/^https:\/\//);
    expect(await (await fetch(link.url)).text()).toContain(tag);

    // the text is read on the server (plain text needs no AI)
    const read = await (await post('/api/company-data', { action: 'read', id: file.id })).json();
    expect(read.text).toContain('centrifugal');

    // another workspace's path, or a made-up file, is refused
    expect((await post('/api/company-data', { action: 'file', path: `00000000-0000-0000-0000-000000000000/company/x/evil.txt`, filename: 'evil.txt', size: 1 })).status).toBeGreaterThanOrEqual(400);
    expect((await fetch(url(`/api/company-data?file=${crypto.randomUUID()}`), { headers: authed(token) })).status).toBeGreaterThanOrEqual(400);
  });

  test('a table keeps a column and a row inserted in the middle, its field links and its levels', async () => {
    const sheet = (await items()).find((x) => x.name === 'Rates' && x.folder === `${folder()}/Pumps`);
    const save = await post('/api/datasheets', {
      action: 'save', id: sheet.id,
      columns: ['Item', 'Size', 'Rate'],
      rows: [['P-1', '1 in', '100'], ['P-2', '1.5 in', '200'], ['P-3', '2 in', '300']],
      links: { Item: 'item_code', Rate: 'item_rate', Nope: 'x' }, levels: 1,
    });
    expect(save.status, await save.clone().text()).toBe(200);
    const back = await (await fetch(url(`/api/datasheets?sheet=${sheet.id}`), { headers: authed(token) })).json();
    expect(back.columns).toEqual(['Item', 'Size', 'Rate']);
    expect(back.rows.map((r: any) => r.Item)).toEqual(['P-1', 'P-2', 'P-3']);
    const again = (await items()).find((x) => x.id === sheet.id);
    expect(again.links).toEqual({ Item: 'item_code', Rate: 'item_rate' });   // a link to a missing column is dropped
    expect(again.levels).toBe(1);
  });

  test('a sales agent can read Company data but not change it', async () => {
    const seen = await items(mate.token);
    expect(seen.some((x) => x.name === 'Rates')).toBe(true);
    const sheet = seen.find((x) => x.name === 'Rates' && x.folder === `${folder()}/Pumps`);
    expect((await fetch(url(`/api/datasheets?sheet=${sheet.id}`), { headers: authed(mate.token) })).status).toBe(200);

    for (const [path, body] of [
      ['/api/datasheets', { action: 'create', type: 'folder', name: `Agent ${tag}` }],
      ['/api/datasheets', { action: 'save', id: sheet.id, columns: ['Item'], rows: [['hacked']] }],
      ['/api/datasheets', { action: 'delete', id: sheet.id }],
      ['/api/company-data', { action: 'slot', filename: 'x.txt', size: 3 }],
      ['/api/master-data', { action: 'createMasterKey', payload: { key_name: `agent_${tag}`, tab_type: 'manual' } }],
    ] as const) {
      const r = await post(path, body, mate.token);
      expect(r.status, `${path} ${body.action}`).toBeGreaterThanOrEqual(400);
    }
    const still = await (await fetch(url(`/api/datasheets?sheet=${sheet.id}`), { headers: authed(token) })).json();
    expect(still.rows.map((r: any) => r.Item)).toEqual(['P-1', 'P-2', 'P-3']);
  });

  test('a question from Bloomgard AI goes to the right person, and the answer is filed in Auto-captured', async () => {
    const who = `someone-${tag}@supplier-${tag}.test`;
    const { error } = await admin().from('master_data').insert({
      tenant_id: actor.tenantId, category: 'ai_question', label: `Who is ${who}? ${tag}`,
      metadata: { about: 'contact', subject: who, question: `Who is ${who}? ${tag}`, options: ['Customer', 'Supplier', 'Our company'], ask_to: actor.email.toLowerCase(), status: 'open' },
    });
    expect(error).toBeNull();
    const mine = (await (await fetch(url('/api/ai-questions'), { headers: authed(token) })).json()).questions as any[];
    const q = mine.find((x) => x.subject === who);
    expect(q).toBeTruthy();
    // it is someone else's question: the agent neither sees nor answers it
    const theirs = (await (await fetch(url('/api/ai-questions'), { headers: authed(mate.token) })).json()).questions as any[];
    expect(theirs.some((x) => x.subject === who)).toBe(false);
    expect((await post('/api/ai-questions', { id: q.id, answer: 'Customer' }, mate.token)).status).toBeGreaterThanOrEqual(400);

    expect((await post('/api/ai-questions', { id: q.id, answer: 'Supplier' })).status).toBe(200);
    const contacts = (await items()).find((x) => x.folder === 'Auto-captured' && x.name === 'Contacts');
    expect(contacts?.read_only).toBe(true);
    const rows = await (await fetch(url(`/api/datasheets?sheet=${contacts.id}&q=${encodeURIComponent(who)}`), { headers: authed(token) })).json();
    expect(rows.rows[0]).toMatchObject({ Email: who, Who: 'Supplier' });
    // not a customer: it asks how to answer them next
    const next = (await (await fetch(url('/api/ai-questions'), { headers: authed(token) })).json()).questions as any[];
    const follow = next.find((x) => x.about === 'reply' && x.subject === who);
    expect(follow).toBeTruthy();
    await admin().from('master_data').delete().eq('id', follow.id);
    // the AI's own tables cannot be edited by hand
    expect((await post('/api/datasheets', { action: 'save', id: contacts.id, columns: ['Email'], rows: [] })).status).toBeGreaterThanOrEqual(400);
    // tidy the contact row this test added
    const { data: rec } = await admin().from('master_data').select('id, metadata').eq('id', contacts.id).single();
    const m: any = rec!.metadata;
    await admin().from('master_data').update({ metadata: { ...m, rows: (m.rows || []).filter((r: string[]) => r[0] !== who) } }).eq('id', contacts.id);
  });

  test('a new product: a confirmed one gets its catalogue row and its folder with a spec sheet and log; codes are never reused', async () => {
    const code = `E2E-${tag.toUpperCase()}-NP`;
    const name = `Trial pump ${tag.toUpperCase()}`;
    const { data: entries } = await admin().from('master_data_entries').select('id, key_name, parent_id').eq('tenant_id', actor.tenantId).eq('tab_type', 'manual');
    const codeEntry = (entries || []).find((e: any) => e.key_name === 'item_code' && !e.parent_id);
    const nameEntry = (entries || []).find((e: any) => e.key_name === 'item_name' && e.parent_id === codeEntry?.id);
    test.skip(!codeEntry || !nameEntry, 'the E2E catalogue has no item_code → item_name chain');

    // an agent cannot start one
    expect((await post('/api/agent/execute', { kind: 'new_product', payload: { code, name } }, mate.token)).status).toBeGreaterThanOrEqual(400);

    const res = await post('/api/agent/execute', {
      kind: 'new_product',
      payload: { code, name, specs: [{ property: 'Power', value: '2 HP' }, { property: 'Outlet', value: '1 in' }], stage: 'Idea', description: 'A quiet pump for rooftop tanks.', chain: ['evil_key'], row: ['x'], folder: '../../somewhere else' },
    });
    expect(res.status, await res.clone().text()).toBe(200);
    cleanup.add(async () => {
      const { data: c } = await admin().from('master_data_values').select('id').eq('entry_id', codeEntry.id).eq('value_text', code);
      for (const v of c || []) { await admin().from('master_data_values').delete().eq('parent_value_id', v.id); await admin().from('master_data_values').delete().eq('id', v.id); }
    });

    const { data: codeVal } = await admin().from('master_data_values').select('id').eq('entry_id', codeEntry.id).eq('value_text', code).single();
    const { data: nameVal } = await admin().from('master_data_values').select('value_text').eq('entry_id', nameEntry.id).eq('parent_value_id', codeVal!.id).single();
    expect(nameVal!.value_text).toBe(name);

    const all = await items();
    const dir = `New products/${code} ${name}`;
    expect(all.some((x) => x.type === 'folder' && x.folder === 'New products' && x.name === `${code} ${name}`)).toBe(true);   // the sent folder was ignored
    const spec = all.find((x) => x.folder === dir && x.name === 'Spec sheet');
    const log = all.find((x) => x.folder === dir && x.name === 'Development log');
    expect(spec && log).toBeTruthy();
    const specRows = await (await fetch(url(`/api/datasheets?sheet=${spec.id}`), { headers: authed(token) })).json();
    expect(specRows.rows).toEqual(expect.arrayContaining([{ Property: 'Code', Value: code }, { Property: 'Power', Value: '2 HP' }]));
    const logRows = await (await fetch(url(`/api/datasheets?sheet=${log.id}`), { headers: authed(token) })).json();
    expect(logRows.rows[0]).toMatchObject({ Stage: 'Idea', By: actor.email });

    // the same code again is refused
    expect((await post('/api/agent/execute', { kind: 'new_product', payload: { code, name: 'Another' } })).status).toBeGreaterThanOrEqual(400);
  });

  test('chat: finds the next product code and remembers what it is told', async ({ request }) => {
    test.setTimeout(200_000);
    const next = await ask(request, token, 'What is the next free product code? Answer with just the code.');
    expect(next.error).toBeUndefined();
    expect(next.steps.map((s: any) => s.name)).toContain('next_product_number');

    const fact = `Deliveries ${tag} leave the warehouse only on Tuesdays`;
    const told = await ask(request, token, `Please remember this about our company: ${fact}.`);
    expect(told.error).toBeUndefined();
    expect(told.steps.map((s: any) => s.name)).toContain('remember_note');
    const notes = (await items()).find((x) => x.folder === 'Auto-captured' && x.name === 'Notes');
    const rows = await (await fetch(url(`/api/datasheets?sheet=${notes.id}&q=${encodeURIComponent(tag)}`), { headers: authed(token) })).json();
    expect(rows.total).toBeGreaterThan(0);
    const { data: rec } = await admin().from('master_data').select('metadata').eq('id', notes.id).single();
    const m: any = rec!.metadata;
    await admin().from('master_data').update({ metadata: { ...m, rows: (m.rows || []).filter((r: string[]) => !r.join(' ').includes(tag)) } }).eq('id', notes.id);
  });

  test('New message suggestions: addresses from your own mail and clients, never a colleague’s', async () => {
    const mk = async (from: string, owner: string) => {
      const { data, error } = await admin().from('inbound_emails').insert({
        tenant_id: actor.tenantId, thread_id: `${tag}-${owner}@e2e.test`, message_id: `${tag}-${owner}@e2e.test`, sender_email: from, subject: `Contacts ${tag}`, body_text: 'hello', is_read: true,
      }).select('id').single();
      if (error) throw new Error(error.message);
      await admin().from('master_data').insert({ tenant_id: actor.tenantId, category: 'email_owner', label: data!.id, metadata: { email_id: data!.id, owner, via: 'personal' } });
      cleanup.add(async () => { await admin().from('master_data').delete().eq('category', 'email_owner').eq('label', data!.id); await admin().from('inbound_emails').delete().eq('id', data!.id); });
    };
    const mineAddr = `buyer-mine-${tag}@e2e.test`; const theirsAddr = `buyer-theirs-${tag}@e2e.test`;
    await mk(`Mina Buyer <${mineAddr}>`, actor.email.toLowerCase());
    await mk(`Theo Buyer <${theirsAddr}>`, mate.email.toLowerCase());

    const adminList = (await (await fetch(url('/api/mail/contacts'), { headers: authed(token) })).json()).contacts as any[];
    expect(adminList.find((c) => c.email === mineAddr)).toMatchObject({ name: 'Mina Buyer', kind: 'mail' });
    expect(adminList.some((c) => c.email === theirsAddr)).toBe(false);
    const agentList = (await (await fetch(url('/api/mail/contacts'), { headers: authed(mate.token) })).json()).contacts as any[];
    expect(agentList.some((c) => c.email === theirsAddr)).toBe(true);
    expect(agentList.some((c) => c.email === mineAddr)).toBe(false);
    expect(agentList.some((c) => c.email === actor.email.toLowerCase() && c.kind === 'team')).toBe(true);
  });
});
