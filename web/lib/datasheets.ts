import crypto from 'node:crypto';
import { db, AgentCtx, mayWriteCompany, NO_COMPANY_WRITE } from '@/lib/agent/core';
import { createRec, deleteRec, getRec, listRecs, replaceRec } from '@/lib/platform/store';

/**
 * Company data: a tree of folders holding tables and files.
 *
 *  - Built in: the "Products" catalogue (master_data_entries with tab_type 'manual', the linked-keys
 *    grid) and, inside the AI's own "Auto-captured" folder, the "Form values" grid ('auto').
 *  - The company's own tables are plain columns and rows kept on a 'datasheet' record:
 *    master_data_entries only accepts 'manual' and 'auto' and has no room for a sheet id.
 *  - A file (a PDF, a picture, a Word document, anything) is a 'datasheet' record of type 'file': the
 *    bytes sit in private storage under the workspace's id, and its readable text is kept on the record
 *    so Bloomgard AI can use it.
 *  - A folder is a record of type 'folder'. Every item names the folder it sits in by path
 *    ("Products/Pipes"; '' is the top).
 *  - A table made from uploaded folders keeps its tree: its first `levels` columns are the folder levels
 *    (parent before child), and `links` says which quote-form field each column fills.
 *
 * Every item also says what it holds and when Bloomgard AI uses it.
 */

export type ItemType = 'table' | 'file' | 'folder';
export type StoredFile = { path: string; filename: string; content_type: string; size: number };

export type SheetData = {
  tab_type: string;            // 'manual' / 'auto' for the built-ins; an id ("s_…", "f_…", "d_…") for the company's own
  type?: ItemType;             // missing on older records: a table
  folder?: string;             // the folder it sits in; '' or missing is the top
  columns?: string[];          // tables: the table itself
  rows?: string[][];
  levels?: number;             // tables: the first N columns are parent levels (folder names)
  links?: Record<string, string>;   // tables: column → quote-form field key it fills
  file?: StoredFile;           // files
  text?: string;               // files: readable text, for the AI
  owner?: 'ai' | null;         // Auto-captured tables the AI keeps; people read them only
  description?: string;
  /** "Bloomgard AI uses this sheet when…": topics, e.g. "an email asks about steel grades or prices" */
  use_when?: string;
  ai_access: boolean;
  created_by?: string | null;
  updated_at?: string;
};
export type Sheet = Omit<SheetData, 'rows' | 'columns' | 'text'> & {
  id: string; name: string; builtin: boolean; read_only: boolean; rows: number; keys: string[]; type: ItemType; folder: string; has_text: boolean;
};

export const AUTO_FOLDER = 'Auto-captured';
const MAX_ITEMS = 1500;

const BUILTIN: Record<string, { name: string; folder: string; description: string; read_only: boolean }> = {
  manual: { name: 'Products', folder: '', description: 'Your catalogue: item codes, names, units and rates. Quotes and enquiries are matched against it.', read_only: false },
  auto: { name: 'Form values', folder: AUTO_FOLDER, description: 'Values typed into the quote form, kept so they are suggested next time.', read_only: true },
};
export const isBuiltinTab = (tab: string) => !!BUILTIN[tab];

export const cleanFolder = (f: any) => String(f ?? '').split('/').map((x) => x.replace(/\s+/g, ' ').trim().slice(0, 60)).filter((x) => x && x !== '.' && x !== '..').join('/').slice(0, 300);
export const pathOf = (s: { folder?: string; name: string }) => (s.folder ? `${s.folder}/${s.name}` : s.name);

async function counts(tenantId: string) {
  const { data: entries } = await db.from('master_data_entries').select('id, tab_type, key_name, parent_id').eq('tenant_id', tenantId);
  const roots = (entries || []).filter((e: any) => !e.parent_id);
  const rootIds = roots.map((e: any) => e.id);
  const { data: vals } = rootIds.length
    ? await db.from('master_data_values').select('entry_id').in('entry_id', rootIds).limit(20000)
    : { data: [] as any[] };
  const rows: Record<string, number> = {};
  const keys: Record<string, string[]> = {};
  for (const e of entries || []) (keys[(e as any).tab_type] ||= []).push((e as any).key_name);
  for (const v of vals || []) { const r = roots.find((x: any) => x.id === (v as any).entry_id); if (r) rows[(r as any).tab_type] = (rows[(r as any).tab_type] || 0) + 1; }
  return { rows, keys };
}

export async function listSheets(tenantId: string): Promise<Sheet[]> {
  const [recs, c] = await Promise.all([listRecs<SheetData>(tenantId, 'datasheet', { limit: MAX_ITEMS, newestFirst: false }), counts(tenantId)]);
  const out: Sheet[] = [];
  for (const [tab, b] of Object.entries(BUILTIN)) {
    const own = recs.find((r) => r.data.tab_type === tab);   // a renamed or described built-in
    out.push({
      id: own?.id || tab, name: own?.title || b.name, tab_type: tab, type: 'table', folder: b.folder, builtin: true, read_only: b.read_only,
      owner: tab === 'auto' ? 'ai' : null, has_text: false,
      description: own?.data.description ?? b.description, use_when: own?.data.use_when || '', ai_access: own ? own.data.ai_access !== false : true,
      rows: c.rows[tab] || 0, keys: c.keys[tab] || [],
    });
  }
  for (const r of recs) {
    if (BUILTIN[r.data.tab_type]) continue;
    const { columns, rows, text, ...about } = r.data;
    out.push({
      id: r.id, name: r.title, ...about, type: r.data.type || 'table', folder: cleanFolder(r.data.folder), has_text: !!text,
      ai_access: r.data.ai_access !== false, builtin: false, read_only: r.data.owner === 'ai', rows: (rows || []).length, keys: columns || [],
    });
  }
  return out;
}

const cleanName = (n: any) => String(n || '').replace(/[\/]+/g, '-').replace(/\s+/g, ' ').trim().slice(0, 80);

/** By id, tab, "Folder/Name" path, or name (the first one with that name, then the first containing it). */
export async function findSheet(tenantId: string, nameOrId: string) {
  const sheets = await listSheets(tenantId);
  const want = String(nameOrId || '').trim().toLowerCase();
  return sheets.find((s) => s.id === nameOrId || s.tab_type === nameOrId)
    || sheets.find((s) => pathOf(s).toLowerCase() === want)
    || sheets.find((s) => s.type !== 'folder' && s.name.toLowerCase() === want)
    || sheets.find((s) => s.name.toLowerCase() === want)
    || sheets.find((s) => s.type !== 'folder' && s.name.toLowerCase().includes(want) && want.length >= 3) || null;
}

const newTab = (prefix: 's' | 'f' | 'd', taken: Set<string>) => {
  // tab_type is varchar(10) in the database: a letter, "_" and 8 hex characters
  let t = '';
  do { t = `${prefix}_${crypto.randomBytes(4).toString('hex')}`; } while (taken.has(t));
  taken.add(t);
  return t;
};

export type NewItem = {
  name?: string; type?: ItemType; folder?: string; description?: string; use_when?: string; ai_access?: boolean;
  columns?: any[]; rows?: any[][]; levels?: number; links?: Record<string, string>; file?: StoredFile; text?: string; owner?: 'ai' | null;
};

/** One new table, file or folder. A folder that already exists is returned as it is. */
export async function createSheet(ctx: AgentCtx, body: NewItem, known?: Sheet[]) {
  if (!mayWriteCompany(ctx) && body.owner !== 'ai') throw new Error(NO_COMPANY_WRITE);
  const type: ItemType = body.type === 'file' || body.type === 'folder' ? body.type : 'table';
  const name = cleanName(body.name);
  if (!name) throw new Error(type === 'folder' ? 'Give the folder a name.' : 'Give the datasheet a name.');
  const folder = cleanFolder(body.folder);
  const sheets = known || await listSheets(ctx.tenantId);
  const same = sheets.find((s) => s.folder === folder && s.name.toLowerCase() === name.toLowerCase());
  if (same && type === 'folder' && same.type === 'folder') return { id: same.id, name: same.name, tab_type: same.tab_type, existed: true };
  if (same) throw new Error(`There is already ${same.type === 'folder' ? 'a folder' : 'an item'} called "${name}"${folder ? ` in ${folder}` : ''}.`);
  if (sheets.length >= MAX_ITEMS) throw new Error(`A workspace can keep up to ${MAX_ITEMS} items in Company data.`);
  const tab_type = newTab(type === 'table' ? 's' : type === 'file' ? 'f' : 'd', new Set(sheets.map((x) => x.tab_type)));
  const data: SheetData = {
    tab_type, type, folder, description: String(body.description || '').slice(0, 500), use_when: String(body.use_when || '').slice(0, 500),
    ai_access: body.ai_access !== false, created_by: ctx.email, ...(body.owner === 'ai' ? { owner: 'ai' } : {}),
  };
  if (type === 'table' && Array.isArray(body.columns) && body.columns.length) {
    Object.assign(data, cleanTable(body.columns, body.rows || []));
    if (body.levels) data.levels = Math.max(0, Math.min(Number(body.levels) || 0, (data.columns || []).length));
    if (body.links) data.links = cleanLinks(body.links, data.columns || []);
  }
  if (type === 'file') {
    if (!body.file?.path) throw new Error('The file is missing.');
    data.file = { path: String(body.file.path), filename: cleanName(body.file.filename || name) || name, content_type: String(body.file.content_type || 'application/octet-stream').slice(0, 120), size: Number(body.file.size) || 0 };
    if (body.text) data.text = String(body.text).slice(0, 60000);
  }
  const rec = await createRec<SheetData>(ctx.tenantId, 'datasheet', name, data);
  const made: Sheet = { id: rec.id, name, ...data, type, folder, builtin: false, read_only: data.owner === 'ai', rows: (data.rows || []).length, keys: data.columns || [], has_text: !!data.text } as any;
  sheets.push(made);
  return { id: rec.id, name, tab_type, existed: false };
}

const cleanLinks = (links: Record<string, string>, columns: string[]) =>
  Object.fromEntries(Object.entries(links || {}).filter(([c, k]) => columns.includes(c) && /^[a-z0-9_]{1,60}$/i.test(String(k || ''))).map(([c, k]) => [c, String(k)]));

/** Every folder path, from each item's own folder and each folder record. */
export const foldersOf = (sheets: Sheet[]) => {
  const all = new Set<string>();
  for (const s of sheets) {
    const parts = (s.type === 'folder' ? pathOf(s) : s.folder).split('/').filter(Boolean);
    for (let i = 1; i <= parts.length; i++) all.add(parts.slice(0, i).join('/'));
  }
  return [...all].sort();
};

export async function updateSheet(ctx: AgentCtx, idOrTab: string, patch: { name?: string; description?: string; use_when?: string; ai_access?: boolean; folder?: string; links?: Record<string, string>; levels?: number }) {
  if (!mayWriteCompany(ctx)) throw new Error(NO_COMPANY_WRITE);
  const sheet = await findSheet(ctx.tenantId, idOrTab);
  if (!sheet) throw new Error('No such datasheet.');
  const all = await listSheets(ctx.tenantId);
  const name = patch.name != null ? cleanName(patch.name) : sheet.name;
  if (!name) throw new Error('Give it a name.');
  const folder = sheet.builtin ? sheet.folder : patch.folder != null ? cleanFolder(patch.folder) : sheet.folder;
  if (sheet.type === 'folder' && (folder === pathOf(sheet) || folder.startsWith(`${pathOf(sheet)}/`))) throw new Error('A folder cannot go inside itself.');
  if ((patch.name != null || patch.folder != null) && all.some((s) => s.id !== sheet.id && s.folder === folder && s.name.toLowerCase() === name.toLowerCase())) throw new Error(`There is already an item called "${name}"${folder ? ` in ${folder}` : ''}.`);
  const existing = await getRec<SheetData>(ctx.tenantId, 'datasheet', sheet.id);
  const data: SheetData = {
    ...(existing?.data || {}),
    tab_type: sheet.tab_type,
    ...(sheet.builtin ? {} : { folder }),
    description: patch.description != null ? String(patch.description).slice(0, 500) : sheet.description,
    use_when: patch.use_when != null ? String(patch.use_when).slice(0, 500) : sheet.use_when,
    ai_access: patch.ai_access != null ? !!patch.ai_access : sheet.ai_access,
    created_by: sheet.created_by || ctx.email,
  };
  if (patch.links && existing?.data.columns) data.links = cleanLinks(patch.links, existing.data.columns);
  if (patch.levels != null && existing?.data.columns) data.levels = Math.max(0, Math.min(Number(patch.levels) || 0, existing.data.columns.length));
  if (existing) await replaceRec(ctx.tenantId, 'datasheet', sheet.id, data, name);
  else await createRec<SheetData>(ctx.tenantId, 'datasheet', name, data);   // first change to a built-in sheet
  // a renamed or moved folder takes everything inside it along
  if (sheet.type === 'folder' && pathOf({ folder, name }) !== pathOf(sheet)) {
    const from = pathOf(sheet), to = pathOf({ folder, name });
    for (const s of all.filter((x) => !x.builtin && (x.folder === from || x.folder.startsWith(`${from}/`)))) {
      const rec = await getRec<SheetData>(ctx.tenantId, 'datasheet', s.id);
      if (rec) await replaceRec(ctx.tenantId, 'datasheet', s.id, { ...rec.data, folder: to + s.folder.slice(from.length) }, rec.title);
    }
  }
  return { ok: true, name };
}

/** Delete an item; a folder goes with everything in it. Stored files are removed too. */
export async function deleteSheet(ctx: AgentCtx, idOrTab: string) {
  if (!mayWriteCompany(ctx)) throw new Error(NO_COMPANY_WRITE);
  const sheet = await findSheet(ctx.tenantId, idOrTab);
  if (!sheet) throw new Error('No such datasheet.');
  if (sheet.builtin) throw new Error(`"${sheet.name}" is built in and cannot be deleted.`);
  if (sheet.owner === 'ai') throw new Error(`"${sheet.name}" is kept by Bloomgard AI and cannot be deleted.`);
  const all = await listSheets(ctx.tenantId);
  const inside = sheet.type === 'folder' ? all.filter((x) => !x.builtin && x.owner !== 'ai' && (x.folder === pathOf(sheet) || x.folder.startsWith(`${pathOf(sheet)}/`))) : [];
  const gone = [sheet, ...inside];
  const paths = gone.map((x) => x.file?.path).filter((p): p is string => !!p && p.startsWith(`${ctx.tenantId}/`));
  if (paths.length) await db.storage.from('email-files').remove(paths).catch(() => null);
  for (const x of gone) await deleteRec(ctx.tenantId, 'datasheet', x.id);
  return { ok: true, deleted: gone.length };
}

/** A sheet as plain rows: each path from a top key down to a last value becomes one row. */
export async function sheetRows(tenantId: string, tabType: string, o: { query?: string; limit?: number } = {}) {
  if (!BUILTIN[tabType]) {
    const [rec] = await listRecs<SheetData>(tenantId, 'datasheet', { match: { tab_type: tabType }, limit: 1 });
    if (rec?.data.type === 'folder') return { columns: [] as string[], rows: [] as Record<string, string>[], total: 0 };
    if (rec?.data.type === 'file') {
      // a file reads as its text, one paragraph a row
      const paras = String(rec.data.text || '').split(/\n\s*\n/).map((x) => x.trim()).filter(Boolean);
      return filterRows(['Text'], paras.map((t) => ({ Text: t })), o);
    }
    const columns = rec?.data.columns || [];
    const all = (rec?.data.rows || []).map((r) => Object.fromEntries(columns.map((c, i) => [c, String(r[i] ?? '')])));
    return filterRows(columns, all, o);
  }
  const { data: entries } = await db.from('master_data_entries').select('id, key_name, parent_id').eq('tenant_id', tenantId).eq('tab_type', tabType);
  if (!entries?.length) return { columns: [] as string[], rows: [] as Record<string, string>[], total: 0 };
  const ids = entries.map((e: any) => e.id);
  const vals: any[] = [];
  for (let from = 0; ; from += 1000) {
    const { data } = await db.from('master_data_values').select('id, entry_id, value_text, parent_value_id').in('entry_id', ids).range(from, from + 999);
    vals.push(...(data || []));
    if (!data || data.length < 1000) break;
  }
  const keyOf = new Map(entries.map((e: any) => [e.id, e.key_name]));
  const childEntries = (pid: string | null) => entries.filter((e: any) => e.parent_id === pid);
  const kids = new Map<string, any[]>();
  for (const v of vals) if (v.parent_value_id) kids.set(v.parent_value_id, [...(kids.get(v.parent_value_id) || []), v]);
  const rows: Record<string, string>[] = [];
  const walk = (v: any, path: Record<string, string>) => {
    const here = { ...path, [keyOf.get(v.entry_id) as string]: String(v.value_text ?? '') };
    const next = kids.get(v.id) || [];
    if (!next.length) { rows.push(here); return; }
    for (const c of next) walk(c, here);
  };
  for (const root of childEntries(null)) for (const v of vals.filter((x) => x.entry_id === root.id)) walk(v, {});
  const columns: string[] = [];
  const order = (pid: string | null) => { for (const e of childEntries(pid)) { columns.push(e.key_name); order(e.id); } };
  order(null);
  return filterRows(columns, rows, o);
}

function filterRows(columns: string[], rows: Record<string, string>[], o: { query?: string; limit?: number }) {
  const words = String(o.query || '').trim().toLowerCase().split(/\s+/).filter(Boolean);
  const hits = words.length ? rows.filter((r) => { const hay = Object.values(r).join(' ').toLowerCase(); return words.every((w) => hay.includes(w)); }) : rows;
  return { columns, rows: hits.slice(0, Math.min(o.limit ?? 200, 5000)), total: hits.length };
}

const cleanTable = (columns: any[], rows: any[][]) => {
  const cols = (columns || []).map((c) => String(c ?? '').trim().slice(0, 60)).slice(0, 60);
  if (!cols.some(Boolean)) throw new Error('The table needs at least one column with a heading.');
  if (cols.filter(Boolean).length !== new Set(cols.filter(Boolean).map((c) => c.toLowerCase())).size) throw new Error('Two columns have the same heading.');
  const body = (rows || []).slice(0, 5000).map((r) => cols.map((_, i) => String(r?.[i] ?? '').trim().slice(0, 1000))).filter((r) => r.some(Boolean));
  return { columns: cols.map((c, i) => c || `Column ${i + 1}`), rows: body };
};

/** Replace one of the company's own sheets' table (the table editor saves this way). */
export async function saveTable(ctx: AgentCtx, idOrTab: string, columns: any[], rows: any[][], o: { links?: Record<string, string>; levels?: number } = {}) {
  if (!mayWriteCompany(ctx)) throw new Error(NO_COMPANY_WRITE);
  const sheet = await findSheet(ctx.tenantId, idOrTab);
  if (!sheet) throw new Error('No such datasheet.');
  if (sheet.builtin) throw new Error(`"${sheet.name}" is edited in its own grid.`);
  if (sheet.owner === 'ai') throw new Error(`"${sheet.name}" is kept by Bloomgard AI. Answer its questions to teach it instead.`);
  if (sheet.type !== 'table') throw new Error(`"${sheet.name}" is not a table.`);
  const rec = await getRec<SheetData>(ctx.tenantId, 'datasheet', sheet.id);
  const t = cleanTable(columns, rows);
  // links follow their column by name; a column renamed or removed loses its link
  const links = cleanLinks(o.links ?? rec!.data.links ?? {}, t.columns);
  const levels = Math.max(0, Math.min(Number(o.levels ?? rec!.data.levels ?? 0) || 0, t.columns.length));
  await replaceRec(ctx.tenantId, 'datasheet', sheet.id, { ...(rec!.data), ...t, links, levels, updated_at: new Date().toISOString() }, sheet.name);
  return { ok: true, rows: t.rows.length, columns: t.columns };
}

/**
 * Put a table into a sheet. The company's own sheets take it as it is; the Products catalogue takes it
 * as linked keys (the first column is the top key, each next column the child of the one before).
 */
export async function importRows(ctx: AgentCtx, tabType: string, columns: string[], rows: any[][]) {
  if (!mayWriteCompany(ctx)) throw new Error(NO_COMPANY_WRITE);
  if (!BUILTIN[tabType]) {
    const [rec] = await listRecs<SheetData>(ctx.tenantId, 'datasheet', { match: { tab_type: tabType }, limit: 1 });
    if (!rec || (rec.data.type && rec.data.type !== 'table')) throw new Error('No such datasheet.');
    if (rec.data.owner === 'ai') throw new Error(`"${rec.title}" is kept by Bloomgard AI.`);
    const t = cleanTable(columns, rows);
    await replaceRec(ctx.tenantId, 'datasheet', rec.id, { ...rec.data, ...t, updated_at: new Date().toISOString() }, rec.title);
    return { rows: t.rows.length, columns: t.columns };
  }
  const cols = columns.map((c) => String(c || '').trim().slice(0, 60)).filter(Boolean).slice(0, 20);
  if (!cols.length) throw new Error('The table needs at least one column.');
  const body = rows.slice(0, 5000).map((r) => cols.map((_, i) => String(r?.[i] ?? '').trim().slice(0, 500)));
  const { POST } = await import('@/app/api/master-data/route');
  const { INTERNAL_HEADER, internalKey } = await import('@/lib/requireTenant');
  const res = await POST(new Request('http://internal/api/master-data', {
    method: 'POST', headers: { 'content-type': 'application/json', [INTERNAL_HEADER]: internalKey() },
    body: JSON.stringify({ action: 'bulkImport', payload: { tenant_id: ctx.tenantId, tab_type: tabType, columns: cols.map((key_name) => ({ key_name })), rows: body } }),
  }));
  const out = await res.json().catch(() => ({}));
  if (!res.ok || out.error) throw new Error(out.error || 'Could not import the rows.');
  return { rows: body.length, columns: cols };
}

/* ---------------------------------------------------------------- files handed to the chat */

export type UploadData = { name: string; columns: string[]; rows: string[][]; created_by: string };

export async function saveUpload(ctx: AgentCtx, body: { name?: string; columns?: any[]; rows?: any[][] }) {
  const columns = (Array.isArray(body.columns) ? body.columns : []).map((c) => String(c ?? '').trim().slice(0, 60)).slice(0, 20);
  const rows = (Array.isArray(body.rows) ? body.rows : []).slice(0, 5000).map((r) => (Array.isArray(r) ? r : []).slice(0, 20).map((v) => String(v ?? '').slice(0, 500)));
  if (!columns.some(Boolean)) throw new Error('The file has no column headings in its first row.');
  if (!rows.length) throw new Error('The file has no rows under its headings.');
  const rec = await createRec<UploadData>(ctx.tenantId, 'upload', String(body.name || 'file').slice(0, 120), { name: String(body.name || 'file').slice(0, 120), columns, rows, created_by: ctx.email });
  return { upload_id: rec.id, name: rec.data.name, columns, rows: rows.length, preview: rows.slice(0, 5) };
}

export async function getUpload(ctx: AgentCtx, id: string) {
  const r = await getRec<UploadData>(ctx.tenantId, 'upload', id);
  if (!r) throw new Error('That file is no longer here. Attach it again.');
  return r.data;
}

/* ---------------------------------------------------------------- for drafting */

const STOP = new Set(['about', 'asks', 'asking', 'email', 'emails', 'when', 'with', 'their', 'there', 'these', 'those', 'from', 'that', 'this', 'what', 'which', 'reply', 'replies', 'replying', 'regarding', 'question', 'questions', 'client', 'clients', 'customer', 'customers', 'someone', 'anything', 'something',
  'always', 'and', 'for', 'the', 'use', 'any', 'all', 'are', 'our', 'you', 'your', 'its', 'per', 'can', 'has', 'not', 'but', 'get', 'new', 'who', 'how', 'why', 'was', 'own', 'one', 'out', 'may', 'yes']);

// words and numbers, so "36PN46" and "200gsm" read as 36 pn 46 and 200 gsm; a plural counts as its singular
const toks = (t: string) => String(t || '').toLowerCase().match(/[a-z]+|\d+(?:\.\d+)?/g) || [];
const stem = (w: string) => (w.length > 3 && w.endsWith('s') && !w.endsWith('ss') ? w.slice(0, -1) : w);
const meaningful = (w: string) => (/^\d/.test(w) ? w.length >= 2 : w.length >= 3 && !STOP.has(w));

/** How many of a sheet's "use when" words the text holds, as whole words. "always" with none counts as a half. */
export function useWhenHits(useWhen: string, text: string) {
  const hay = new Set(toks(text).map(stem));
  const want = new Set(toks(useWhen).filter(meaningful).map(stem));
  let n = 0;
  for (const w of want) if (hay.has(w)) n++;
  return n || (/\balways\b/i.test(useWhen) ? 0.5 : 0);
}

/** Each row's share of telling words with the text: words most rows hold rank nothing; numbers weigh double. */
export function rowScores(rows: Record<string, string>[], text: string) {
  const words = [...new Set(toks(text).filter(meaningful).map(stem))];
  const rowWords = rows.map((r) => new Set(toks(Object.values(r).join(' ')).map(stem)));
  const telling = words.filter((w) => rows.length < 4 || rowWords.filter((x) => x.has(w)).length <= rows.length / 2);
  return rowWords.map((x) => telling.reduce((n, w) => n + (x.has(w) ? (/^\d/.test(w) ? 2 : 1) : 0), 0));
}

const UNIT: [RegExp, string][] = [[/sq\.?\s*m|sqm|sqmtr|square\s*met|m2|m²/i, 'sqm'], [/\bkgs?\b|kilo/i, 'kg'], [/\bmtrs?\b|\bmeters?\b|\bmetres?\b|\brmt\b/i, 'm'], [/\bnos?\b|\bpcs?\b|pieces?|numbers?/i, 'nos']];
export const unitOf = (s: any) => UNIT.find(([re]) => re.test(String(s || '')))?.[1] || '';

/**
 * The rate of the price-table row closest to what was asked for: tables whose "use when" fits the text,
 * the row sharing the most telling words, and the rate column in the asked unit when there is one
 * (else the first MRP or rate column). Null when nothing fits or the row has no number.
 */
export function pickRate(tables: { name: string; use_when?: string; columns: string[]; rows: Record<string, string>[] }[], text: string, uom?: string | null) {
  const want = unitOf(uom);
  type T = (typeof tables)[number];
  const cands: { t: T; row: Record<string, string>; score: number }[] = [];
  for (const t of tables) {
    const hits = useWhenHits(String(t.use_when || ''), text);
    if (!hits) continue;
    rowScores(t.rows, text).forEach((v, i) => { if (v > 0) cands.push({ t, row: t.rows[i], score: v + hits / 10 }); });
  }
  // the best-fitting row that carries a plain number in a rate column (an index row with "Rs 266/kg, …" is passed over)
  for (const { t, row } of cands.sort((x, y) => y.score - x.score)) {
    const money = t.columns.filter((c) => /\b(rs|rate|price|mrp|inr)\b|₹/i.test(c) && !/approval|off\b|discount/i.test(c) && /^\s*(rs\.?|inr|₹)?\s*[\d,]+(\.\d+)?\s*$/i.test(String(row[c] || '')));
    const col = money.find((c) => want && unitOf(c.split('/').pop()) === want) || money.find((c) => /mrp/i.test(c)) || money[0];
    if (!col) continue;
    let rate = parseFloat(String(row[col]).replace(/[^0-9.]/g, ''));
    if (!Number.isFinite(rate)) continue;
    let unit = unitOf(col.split('/').pop()) || unitOf(row.Unit || row.unit || row.UOM || '') || '';
    let column = `${col} ${row[col]}`;
    if (want && unit && unit !== want) {
      // a per-kg rate for a fabric asked per sqm: a sqm of G GSM weighs G/1000 kg; anything else cannot be converted
      const gsm = parseFloat(String(Object.entries(row).find(([k]) => /^gsm$/i.test(k.trim()))?.[1] ?? ''));
      if (!(unit === 'kg' && want === 'sqm' && gsm > 0)) continue;
      rate = Math.round(rate * gsm / 10) / 100; unit = 'sqm'; column = `${col} ${row[col]} × ${gsm} GSM ÷ 1000`;
    }
    const label = t.columns.filter((c) => c !== col && !money.includes(c) && row[c]).slice(0, 2).map((c) => `${c} ${row[c]}`).join(', ');
    return { rate, unit, source: t.name, label, column };
  }
  return null;
}

/** pickRate over the workspace's own price tables (Company data tables Bloomgard AI may read). */
export async function similarRate(tenantId: string, text: string, uom?: string | null) {
  const sheets = (await listSheets(tenantId)).filter((x) => x.type === 'table' && !x.builtin && x.ai_access && x.rows > 0 && x.use_when);
  const tables = [];
  for (const x of sheets.filter((x) => useWhenHits(String(x.use_when), text) > 0).slice(0, 6)) {
    const { columns, rows } = await sheetRows(tenantId, x.tab_type, { limit: 1000 });
    tables.push({ name: x.name, use_when: x.use_when, columns, rows });
  }
  return pickRate(tables, text, uom);
}

/**
 * A sheet's rows as prompt lines, the ones that share words with the text first. Words that most rows
 * hold (a unit, "gsm") don't rank anything; numbers weigh double. When some rows match, only those go
 * in (and a file's first paragraph, which names it); when none do, the rows go in as they are.
 */
export function rowLines(rows: Record<string, string>[], text: string, o: { keepFirst?: boolean } = {}) {
  const scores = rowScores(rows, text);
  const line = (r: Record<string, string>) => Object.entries(r).map(([k, v]) => `${k}: ${v}`).join('; ');
  if (!scores.some((x) => x > 0)) return rows.map(line);
  const order = rows.map((_, i) => i).filter((i) => scores[i] > 0 || (o.keepFirst && i === 0)).sort((a, b) => (o.keepFirst && a === 0 ? -1 : o.keepFirst && b === 0 ? 1 : scores[b] - scores[a] || a - b));
  return order.map((i) => line(rows[i]));
}

/**
 * The datasheets that apply to a piece of text (an email, a quote): those whose "use when" shares
 * a whole word with it (most shared words first), or says "always". As a prompt block of rows, most
 * relevant first; no one sheet takes more than about half the room, so the next ones still fit.
 */
export async function sheetsFor(tenantId: string, text: string, maxChars = 6000) {
  const sheets = (await listSheets(tenantId)).filter((s) => s.ai_access && s.tab_type !== 'auto' && s.type !== 'folder' && s.use_when && (s.rows > 0 || s.has_text));
  const picked = sheets.map((s, i) => ({ s, i, hits: useWhenHits(String(s.use_when), text) })).filter((x) => x.hits > 0)
    .sort((a, b) => b.hits - a.hits || a.i - b.i).slice(0, 8).map((x) => x.s);
  if (!picked.length) return '';
  const parts: string[] = [];
  let left = maxChars;
  for (const s of picked) {
    const { rows } = await sheetRows(tenantId, s.tab_type, { limit: 1000 });
    const room = Math.min(left, Math.max(800, Math.floor(maxChars * 0.45)));
    let block = `DATASHEET "${s.name}" (use it ${s.use_when}):\n`;
    for (const l of rowLines(rows, text, { keepFirst: s.type === 'file' })) { if (block.length + l.length + 1 > room) break; block += `${l}\n`; }
    if (!block.includes('\n', block.indexOf(':\n') + 2)) continue;   // not one row fitted
    parts.push(block);
    left -= block.length;
    if (left < 400) break;
  }
  if (!parts.length) return '';
  return `${parts.join('\n')}\nUse these datasheets for facts they hold; never invent a value that is not in them.`;
}
