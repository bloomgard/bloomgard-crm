import { test, expect } from '@playwright/test';
import { createClient } from '@supabase/supabase-js';
import { admin, resolveActor, Actor, Cleanup } from '../helpers/db';
import { ENV, need, runTag } from '../helpers/env';
import { userToken, authed, ask } from '../helpers/agent';

/**
 * Files and folders attached in the Home chat: uploaded to the workspace's storage, recorded as one
 * attachment, read by Bloomgard AI (a folder's list, a spreadsheet's rows, a file's text), turned into
 * a datasheet or kept in Company data after a confirmation. An attachment is its sender's own.
 */
test.describe.serial('Chat attachments', () => {
  let actor: Actor; let token: string; let tag: string;
  let mate: { id: string; email: string; token: string };
  let uploadId = '';
  const cleanup = new Cleanup();
  const url = (p: string) => `${ENV.baseUrl}${p}`;
  const post = (path: string, body: any, t = token) => fetch(url(path), { method: 'POST', headers: authed(t), body: JSON.stringify(body) });
  const items = async () => (await (await fetch(url('/api/datasheets'), { headers: authed(token) })).json()).sheets as any[];
  const top = () => `E2E attach ${tag}`;
  const sb = () => createClient(need('NEXT_PUBLIC_SUPABASE_URL'), need('NEXT_PUBLIC_SUPABASE_ANON_KEY'), { auth: { persistSession: false } });

  /** Upload files like the browser does and record them as one attachment. */
  async function attach(files: Array<{ rel: string; body: string; type: string; table?: any }>, name: string, t = token) {
    const { slots } = await (await post('/api/agent/attachments', { action: 'slots', files: files.map((f) => ({ key: f.rel, filename: f.rel.split('/').pop(), size: Buffer.byteLength(f.body) })) }, t)).json();
    for (const f of files) {
      const s = slots.find((x: any) => x.key === f.rel);
      expect(s.path).toContain(`${actor.tenantId}/chat/`);
      const up = await sb().storage.from('email-files').uploadToSignedUrl(s.path, s.token, Buffer.from(f.body), { contentType: f.type });
      expect(up.error).toBeNull();
      cleanup.add(async () => { await admin().storage.from('email-files').remove([s.path]); });
    }
    const res = await post('/api/agent/attachments', { action: 'register', name, items: files.map((f) => ({ rel: f.rel, path: slots.find((x: any) => x.key === f.rel).path, size: Buffer.byteLength(f.body), type: f.type, table: f.table })) }, t);
    expect(res.status, await res.clone().text()).toBe(200);
    const out = await res.json();
    cleanup.add(async () => { await admin().from('master_data').delete().eq('id', out.upload_id); });
    return out;
  }

  test.beforeAll(async () => {
    actor = await resolveActor(); token = await userToken(); tag = runTag();
    const email = `e2e-att-${tag}@e2e-${tag}.test`; const password = `kora-${tag}-att`;
    const { data: u, error } = await admin().auth.admin.createUser({ email, password, email_confirm: true });
    if (error || !u?.user) throw new Error(`agent: ${error?.message}`);
    await admin().from('profiles').upsert({ id: u.user.id, email, tenant_id: actor.tenantId, role: 'agent', full_name: `Ira ${tag}` }, { onConflict: 'id' });
    cleanup.add(async () => { await admin().from('profiles').delete().eq('id', u.user!.id); await admin().auth.admin.deleteUser(u.user!.id); });
    const { data: s } = await sb().auth.signInWithPassword({ email, password });
    mate = { id: u.user.id, email, token: s!.session!.access_token };
    cleanup.add(async () => {
      for (const it of (await items()).filter((x) => x.type === 'folder' && !x.folder && x.name === top())) await post('/api/datasheets', { action: 'delete', id: it.id });
    });
  });
  test.afterAll(async () => { await cleanup.run(); });

  test('a dropped folder is one attachment: its list, a spreadsheet\'s rows and a file\'s text can be read', async () => {
    const att = await attach([
      { rel: `Design ${tag}/rates.csv`, body: `Code,Item,Rate\nAT-1,Valve ${tag},120\nAT-2,Elbow,45\n`, type: 'text/csv', table: { columns: ['Code', 'Item', 'Rate'], total: 2 } },
      { rel: `Design ${tag}/brief.txt`, body: `The rooftop pump brief ${tag}: 2 HP, quiet.`, type: 'text/plain' },
      { rel: `Design ${tag}/drawings/notes.md`, body: `# Notes ${tag}\nOutlet 1 inch.`, type: 'text/markdown' },
      { rel: `Design ${tag}/.DS_Store`, body: 'junk', type: '' },
    ], `Design ${tag}`);
    uploadId = att.upload_id;
    expect(att.count).toBe(3);   // .DS_Store left out

    const list = await (await post('/api/agent/attachments', { action: 'read', id: uploadId })).json();
    expect(list.files).toBe(3);
    expect(list.items.map((i: any) => i.path)).toEqual(expect.arrayContaining([`Design ${tag}/drawings/notes.md`]));

    const rows = await (await post('/api/agent/attachments', { action: 'read', id: uploadId, path: 'rates.csv' })).json();
    expect(rows.columns).toEqual(['Code', 'Item', 'Rate']);
    expect(rows.rows[0]).toEqual(['AT-1', `Valve ${tag}`, '120']);

    const text = await (await post('/api/agent/attachments', { action: 'read', id: uploadId, path: 'drawings/notes.md' })).json();
    expect(text.text).toContain('Outlet 1 inch');
  });

  test('an attachment is its sender\'s own, and paths from elsewhere are refused', async () => {
    const r = await post('/api/agent/attachments', { action: 'read', id: uploadId }, mate.token);
    expect(r.status).toBeGreaterThanOrEqual(400);
    expect((await r.json()).error).toMatch(/someone else/);
    const evil = await post('/api/agent/attachments', { action: 'register', name: 'x', items: [{ rel: 'x.txt', path: `00000000-0000-0000-0000-000000000000/chat/x/x.txt`, size: 1 }, { rel: 'y.txt', path: `${actor.tenantId}/company/x/y.txt`, size: 1 }] });
    expect(evil.status).toBeGreaterThanOrEqual(400);
    // a sales agent can attach (to ask about it) but not file it
    const own = await attach([{ rel: 'mine.txt', body: `agent file ${tag}`, type: 'text/plain' }], 'mine.txt', mate.token);
    expect((await post('/api/agent/attachments', { action: 'read', id: own.upload_id }, mate.token)).status).toBe(200);
    expect((await post('/api/agent/execute', { kind: 'keep_attachments', payload: { upload_id: own.upload_id, folder: top() } }, mate.token)).status).toBeGreaterThanOrEqual(400);
  });

  test('one file of it becomes a datasheet in a folder; the rest is kept as it is, sub-folders included', async () => {
    const made = await post('/api/agent/execute', { kind: 'create_datasheet', payload: { name: `Rates ${tag}`, upload_id: uploadId, path: 'rates.csv', folder: top() } });
    expect(made.status, await made.clone().text()).toBe(200);
    const sheet = (await items()).find((x) => x.folder === top() && x.name === `Rates ${tag}`);
    expect(sheet?.type).toBe('table');
    const rows = await (await fetch(url(`/api/datasheets?sheet=${sheet.id}`), { headers: authed(token) })).json();
    expect(rows.rows).toEqual(expect.arrayContaining([expect.objectContaining({ Code: 'AT-1', Rate: '120' })]));

    const kept = await post('/api/agent/execute', { kind: 'keep_attachments', payload: { upload_id: uploadId, folder: top(), paths: ['brief.txt', 'drawings/notes.md'] } });
    expect(kept.status, await kept.clone().text()).toBe(200);
    const all = await items();
    const brief = all.find((x) => x.folder === `${top()}/Design ${tag}` && x.name === 'brief.txt');
    const notes = all.find((x) => x.folder === `${top()}/Design ${tag}/drawings` && x.name === 'notes.md');
    expect(brief?.type).toBe('file');
    expect(notes?.type).toBe('file');
    // the kept copy lives in Company data's own storage and opens through a signed link
    const link = await (await fetch(url(`/api/company-data?file=${brief.id}`), { headers: authed(token) })).json();
    expect(await (await fetch(link.url)).text()).toContain('rooftop pump brief');
  });

  test('chat: asked to make a datasheet from an attached file, the AI reads it and prepares one to confirm', async ({ request }) => {
    test.setTimeout(200_000);
    const att = await attach([{ rel: 'price-list.csv', body: `Code,Item,Rate\nPL-1,Gasket ${tag},12\nPL-2,Bolt,3\n`, type: 'text/csv', table: { columns: ['Code', 'Item', 'Rate'], total: 2 } }], 'price-list.csv');
    const note = `\n\n[Attached spreadsheet "price-list.csv": upload_id=${att.upload_id}; 2 rows; columns: Code, Item, Rate. First rows:\nPL-1 | Gasket ${tag} | 12\nPL-2 | Bolt | 3]`;
    const out = await ask(request, token, `Make a new Company datasheet called "Gaskets ${tag}" from this, in the folder "${top()}". Prepare it for me to confirm.${note}`);
    expect(out.error).toBeUndefined();
    const action = (out.actions || []).find((a: any) => a.kind === 'create_datasheet');
    expect(action, JSON.stringify(out.steps)).toBeTruthy();
    expect(action.payload.rows.length).toBe(2);
    expect(action.payload.folder).toBe(top());
  });
});
