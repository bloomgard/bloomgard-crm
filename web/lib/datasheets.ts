import crypto from 'node:crypto';
import { db, AgentCtx } from '@/lib/agent/core';
import { createRec, deleteRec, getRec, listRecs, replaceRec } from '@/lib/platform/store';

/**
 * Company data: named datasheets. The catalogue is the built-in "Products" sheet (master_data_entries
 * with tab_type 'manual', the linked-keys grid) and auto-captured form values are the read-only
 * "Auto-captured" sheet ('auto'). The company's own sheets are plain tables (columns and rows) kept
 * on their 'datasheet' record: master_data_entries only accepts 'manual' and 'auto', and has no
 * room for a sheet id. Every sheet's record also says what it holds and when Bloomgard AI uses it.
 */

export type SheetData = {
  tab_type: string;            // 'manual' / 'auto' for the built-ins; an id ("s_…") for the company's own
  columns?: string[];          // the company's own sheets: the table itself
  rows?: string[][];
  description?: string;
  /** "Bloomgard AI uses this sheet when…": topics, e.g. "an email asks about steel grades or prices" */
  use_when?: string;
  ai_access: boolean;
  created_by?: string | null;
  updated_at?: string;
};
export type Sheet = Omit<SheetData, 'rows' | 'columns'> & { id: string; name: string; builtin: boolean; read_only: boolean; rows: number; keys: string[] };

const BUILTIN: Record<string, { name: string; description: string; read_only: boolean }> = {
  manual: { name: 'Products', description: 'Your catalogue: item codes, names, units and rates. Quotes and enquiries are matched against it.', read_only: false },
  auto: { name: 'Auto-captured', description: 'Values typed into the quote form, kept so they are suggested next time.', read_only: true },
};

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
  const [recs, c] = await Promise.all([listRecs<SheetData>(tenantId, 'datasheet', { limit: 100, newestFirst: false }), counts(tenantId)]);
  const out: Sheet[] = [];
  for (const [tab, b] of Object.entries(BUILTIN)) {
    const own = recs.find((r) => r.data.tab_type === tab);   // a renamed or described built-in
    out.push({
      id: own?.id || tab, name: own?.title || b.name, tab_type: tab, builtin: true, read_only: b.read_only,
      description: own?.data.description ?? b.description, use_when: own?.data.use_when || '', ai_access: own ? own.data.ai_access !== false : true,
      rows: c.rows[tab] || 0, keys: c.keys[tab] || [],
    });
  }
  for (const r of recs) {
    if (BUILTIN[r.data.tab_type]) continue;
    const { columns, rows, ...about } = r.data;
    out.push({ id: r.id, name: r.title, ...about, ai_access: r.data.ai_access !== false, builtin: false, read_only: false, rows: (rows || []).length, keys: columns || [] });
  }
  return out;
}

const cleanName = (n: any) => String(n || '').replace(/\s+/g, ' ').trim().slice(0, 60);

export async function findSheet(tenantId: string, nameOrId: string) {
  const sheets = await listSheets(tenantId);
  const want = String(nameOrId || '').trim().toLowerCase();
  return sheets.find((s) => s.id === nameOrId || s.tab_type === nameOrId) || sheets.find((s) => s.name.toLowerCase() === want)
    || sheets.find((s) => s.name.toLowerCase().includes(want) && want.length >= 3) || null;
}

export async function createSheet(ctx: AgentCtx, body: { name?: string; description?: string; use_when?: string; ai_access?: boolean }) {
  if (!ctx.isManager) throw new Error('Only managers and admins can add company data.');
  const name = cleanName(body.name);
  if (!name) throw new Error('Give the datasheet a name.');
  const sheets = await listSheets(ctx.tenantId);
  if (sheets.some((s) => s.name.toLowerCase() === name.toLowerCase())) throw new Error(`There is already a datasheet called "${name}".`);
  if (sheets.length >= 40) throw new Error('A workspace can have up to 40 datasheets.');
  // tab_type is varchar(10) in the database: "s_" and 8 hex characters
  let tab_type = '';
  do { tab_type = `s_${crypto.randomBytes(4).toString('hex')}`; } while (sheets.some((x) => x.tab_type === tab_type));
  const rec = await createRec<SheetData>(ctx.tenantId, 'datasheet', name, {
    tab_type, description: String(body.description || '').slice(0, 500), use_when: String(body.use_when || '').slice(0, 500),
    ai_access: body.ai_access !== false, created_by: ctx.email,
  });
  return { id: rec.id, name, tab_type };
}

export async function updateSheet(ctx: AgentCtx, idOrTab: string, patch: { name?: string; description?: string; use_when?: string; ai_access?: boolean }) {
  if (!ctx.isManager) throw new Error('Only managers and admins can change company data.');
  const sheet = await findSheet(ctx.tenantId, idOrTab);
  if (!sheet) throw new Error('No such datasheet.');
  const name = patch.name != null ? cleanName(patch.name) : sheet.name;
  if (!name) throw new Error('Give the datasheet a name.');
  if (patch.name != null && (await listSheets(ctx.tenantId)).some((s) => s.id !== sheet.id && s.name.toLowerCase() === name.toLowerCase())) throw new Error(`There is already a datasheet called "${name}".`);
  const existing = await getRec<SheetData>(ctx.tenantId, 'datasheet', sheet.id);
  const data: SheetData = {
    ...(existing?.data || {}),
    tab_type: sheet.tab_type,
    description: patch.description != null ? String(patch.description).slice(0, 500) : sheet.description,
    use_when: patch.use_when != null ? String(patch.use_when).slice(0, 500) : sheet.use_when,
    ai_access: patch.ai_access != null ? !!patch.ai_access : sheet.ai_access,
    created_by: sheet.created_by || ctx.email,
  };
  if (existing) await replaceRec(ctx.tenantId, 'datasheet', sheet.id, data, name);
  else await createRec<SheetData>(ctx.tenantId, 'datasheet', name, data);   // first change to a built-in sheet
  return { ok: true, name };
}

export async function deleteSheet(ctx: AgentCtx, idOrTab: string) {
  if (!ctx.isManager) throw new Error('Only managers and admins can delete company data.');
  const sheet = await findSheet(ctx.tenantId, idOrTab);
  if (!sheet) throw new Error('No such datasheet.');
  if (sheet.builtin) throw new Error(`"${sheet.name}" is built in and cannot be deleted.`);
  await deleteRec(ctx.tenantId, 'datasheet', sheet.id);
  return { ok: true };
}

/** A sheet as plain rows: each path from a top key down to a last value becomes one row. */
export async function sheetRows(tenantId: string, tabType: string, o: { query?: string; limit?: number } = {}) {
  if (!BUILTIN[tabType]) {
    const [rec] = await listRecs<SheetData>(tenantId, 'datasheet', { match: { tab_type: tabType }, limit: 1 });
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
  const cols = (columns || []).map((c) => String(c ?? '').trim().slice(0, 60)).slice(0, 30);
  if (!cols.some(Boolean)) throw new Error('The table needs at least one column with a heading.');
  if (cols.filter(Boolean).length !== new Set(cols.filter(Boolean).map((c) => c.toLowerCase())).size) throw new Error('Two columns have the same heading.');
  const body = (rows || []).slice(0, 5000).map((r) => cols.map((_, i) => String(r?.[i] ?? '').trim().slice(0, 1000))).filter((r) => r.some(Boolean));
  return { columns: cols.map((c, i) => c || `Column ${i + 1}`), rows: body };
};

/** Replace one of the company's own sheets' table (the table editor saves this way). */
export async function saveTable(ctx: AgentCtx, idOrTab: string, columns: any[], rows: any[][]) {
  if (!ctx.isManager) throw new Error('Only managers and admins can change company data.');
  const sheet = await findSheet(ctx.tenantId, idOrTab);
  if (!sheet) throw new Error('No such datasheet.');
  if (sheet.builtin) throw new Error(`"${sheet.name}" is edited in its own grid.`);
  const rec = await getRec<SheetData>(ctx.tenantId, 'datasheet', sheet.id);
  const t = cleanTable(columns, rows);
  await replaceRec(ctx.tenantId, 'datasheet', sheet.id, { ...(rec!.data), ...t, updated_at: new Date().toISOString() }, sheet.name);
  return { ok: true, rows: t.rows.length, columns: t.columns };
}

/**
 * Put a table into a sheet. The company's own sheets take it as it is; the Products catalogue takes it
 * as linked keys (the first column is the top key, each next column the child of the one before).
 */
export async function importRows(ctx: AgentCtx, tabType: string, columns: string[], rows: any[][]) {
  if (!ctx.isManager) throw new Error('Only managers and admins can add company data.');
  if (!BUILTIN[tabType]) {
    const [rec] = await listRecs<SheetData>(ctx.tenantId, 'datasheet', { match: { tab_type: tabType }, limit: 1 });
    if (!rec) throw new Error('No such datasheet.');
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

const STOP = new Set(['about', 'asks', 'asking', 'email', 'emails', 'when', 'with', 'their', 'there', 'these', 'those', 'from', 'that', 'this', 'what', 'which', 'reply', 'replies', 'replying', 'regarding', 'question', 'questions', 'client', 'clients', 'customer', 'customers', 'someone', 'anything', 'something']);

/**
 * The datasheets that apply to a piece of text (an email, a quote): those whose "use when" shares
 * a meaningful word with it, or says "always". As a prompt block of rows, most relevant first.
 */
export async function sheetsFor(tenantId: string, text: string, maxChars = 6000) {
  const hay = String(text || '').toLowerCase();
  const sheets = (await listSheets(tenantId)).filter((s) => s.ai_access && s.tab_type !== 'auto' && s.use_when && s.rows > 0);
  const picked = sheets.filter((s) => {
    const u = String(s.use_when).toLowerCase();
    if (/\balways\b/.test(u)) return true;
    const words = u.split(/[^a-z0-9]+/).filter((w) => w.length >= 4 && !STOP.has(w));
    return words.some((w) => hay.includes(w.replace(/s$/, '')));
  });
  if (!picked.length) return '';
  const parts: string[] = [];
  let left = maxChars;
  const tokens = hay.split(/[^a-z0-9]+/).filter((w) => w.length >= 3);
  for (const s of picked) {
    const { rows } = await sheetRows(tenantId, s.tab_type, { limit: 1000 });
    const score = (r: Record<string, string>) => { const t = Object.values(r).join(' ').toLowerCase(); return tokens.filter((w) => t.includes(w)).length; };
    const lines = [...rows].sort((a, b) => score(b) - score(a)).map((r) => Object.entries(r).map(([k, v]) => `${k}: ${v}`).join('; '));
    let block = `DATASHEET "${s.name}" (use it ${s.use_when}):\n`;
    for (const l of lines) { if (block.length + l.length + 1 > left) break; block += `${l}\n`; }
    parts.push(block);
    left -= block.length;
    if (left < 400) break;
  }
  return `${parts.join('\n')}\nUse these datasheets for facts they hold; never invent a value that is not in them.`;
}
