import crypto from 'node:crypto';
import { assertAllowedName } from '@/lib/security/files';
import { db, AgentCtx, mayWriteCompany, NO_COMPANY_WRITE } from '@/lib/agent/core';
import { BUCKET, MAX_FILE, ensureBucket, ownsPath } from '@/lib/mail/store';
import { createRec, getRec, updateRec } from '@/lib/platform/store';
import { aiText, kindOf, plainText, tableFromBuffer, type FileKind } from '@/lib/companyFiles';

/**
 * Files and folders attached in the Home chat. Anyone can attach (to ask about them); only managers
 * can keep them in Company data. The bytes go from the browser to the private bucket under
 * <tenant>/chat/<id>/<name>; one record per attachment (a single file or a whole folder) lists its
 * files, so Bloomgard AI can read any of them, turn one into a datasheet or file them all.
 * An attachment is its sender's own: nobody else in the workspace can read it through the AI.
 */

export const MAX_ITEMS = 300;
const JUNK = /(^|\/)(\.DS_Store|Thumbs\.db|desktop\.ini|\._[^/]*|~\$[^/]*)$/i;
const SHEETS = /\.(xlsx|xlsm|xls|ods|csv|tsv)$/i;

export type ChatItem = {
  rel: string; path: string; size: number; type: string; kind: FileKind;
  table?: { columns: string[]; total: number };
  text?: string;
};
export type ChatAttachment = { name: string; kind: 'files'; items: ChatItem[]; created_by: string };

const safeName = (n: string) => String(n || 'file').replace(/[^\w.\- ()]+/g, '_').replace(/\s+/g, ' ').slice(0, 120) || 'file';
const cleanRel = (r: any) => String(r || '').split('/').map((x) => x.trim()).filter((x) => x && x !== '.' && x !== '..').join('/').slice(0, 400);

/** One-time upload slots, for up to 100 files a request. */
export async function chatSlots(ctx: AgentCtx, files: Array<{ key: string; filename: string; size: number }>) {
  await ensureBucket();
  return Promise.all(files.slice(0, 100).map(async (f) => {
    try {
      if (!f.filename) throw new Error('The file needs a name.');
      assertAllowedName(f.filename);
      if (!(Number(f.size) > 0)) throw new Error(`${f.filename} is empty.`);
      if (Number(f.size) > MAX_FILE) throw new Error(`${f.filename} is over ${MAX_FILE / 1024 / 1024} MB.`);
      const path = `${ctx.tenantId}/chat/${crypto.randomUUID()}/${safeName(f.filename)}`;
      const { data, error } = await db.storage.from(BUCKET).createSignedUploadUrl(path);
      if (error || !data) throw new Error(error?.message || 'Could not prepare the upload.');
      return { key: f.key, path, token: data.token };
    } catch (e: any) { return { key: f.key, error: e.message as string }; }
  }));
}

const ownsChatPath = (tenantId: string, path: string) => ownsPath(tenantId, path) && path.startsWith(`${tenantId}/chat/`);

/** Record what was uploaded as one attachment. */
export async function registerAttachment(ctx: AgentCtx, body: { name?: string; items?: any[] }) {
  const items: ChatItem[] = [];
  for (const it of (Array.isArray(body.items) ? body.items : []).slice(0, MAX_ITEMS)) {
    const rel = cleanRel(it?.rel);
    const path = String(it?.path || '');
    if (!rel || JUNK.test(rel) || !ownsChatPath(ctx.tenantId, path)) continue;
    const type = String(it?.type || '').slice(0, 120);
    const item: ChatItem = { rel, path, size: Number(it?.size) || 0, type, kind: kindOf(rel, type) };
    if (it?.table && Array.isArray(it.table.columns)) item.table = { columns: it.table.columns.map((c: any) => String(c ?? '').slice(0, 60)).slice(0, 60), total: Number(it.table.total) || 0 };
    items.push(item);
  }
  if (!items.length) throw new Error('Nothing was uploaded.');
  const name = String(body.name || (items.length === 1 ? items[0].rel.split('/').pop() : 'Files')).slice(0, 120);
  const rec = await createRec<ChatAttachment>(ctx.tenantId, 'upload', name, { name, kind: 'files', items, created_by: ctx.email });
  return { upload_id: rec.id, name, count: items.length };
}

/** The attachment, if it is this person's. */
export async function getAttachment(ctx: AgentCtx, id: string) {
  const rec = await getRec<ChatAttachment>(ctx.tenantId, 'upload', String(id || ''));
  if (!rec || rec.data.kind !== 'files') throw new Error('That attachment is no longer here. Attach it again.');
  if (String(rec.data.created_by || '').toLowerCase() !== String(ctx.email || '').toLowerCase()) throw new Error('That attachment belongs to someone else.');
  return rec;
}

/** One file of an attachment: by path (exact, then ending, then name), or the only one. */
export function pickItem(att: ChatAttachment, path?: string) {
  const want = cleanRel(path).toLowerCase();
  if (!want) {
    if (att.items.length === 1) return att.items[0];
    throw new Error(`"${att.name}" holds ${att.items.length} files. Say which one (path).`);
  }
  const hit = att.items.find((i) => i.rel.toLowerCase() === want)
    || att.items.find((i) => i.rel.toLowerCase().endsWith(`/${want}`))
    || att.items.find((i) => (i.rel.split('/').pop() || '').toLowerCase() === want.split('/').pop());
  if (!hit) throw new Error(`No file "${path}" in "${att.name}".`);
  return hit;
}

async function bytesOf(ctx: AgentCtx, item: ChatItem) {
  if (!ownsChatPath(ctx.tenantId, item.path)) throw new Error('That file belongs to another workspace.');
  const { data: blob, error } = await db.storage.from(BUCKET).download(item.path);
  if (error || !blob) throw new Error(`Could not read ${item.rel}.`);
  return Buffer.from(await blob.arrayBuffer());
}

/** A spreadsheet's first sheet as a table (the first row with anything in it is the heading). */
async function sheetTable(buf: Buffer, filename: string) {
  // @ts-ignore - xlsx ships no types here
  const XLSX: any = await import('xlsx');
  const wb = /\.tsv$/i.test(filename) ? XLSX.read(buf.toString('utf8'), { type: 'string', FS: '\t' }) : XLSX.read(buf, { type: 'buffer' });
  const aoa: any[][] = XLSX.utils.sheet_to_json(wb.Sheets[wb.SheetNames[0]], { header: 1, blankrows: false, defval: '' });
  const head = aoa.findIndex((r) => r.some((c) => String(c).trim()));
  if (head < 0) return { columns: [] as string[], rows: [] as string[][], sheets: wb.SheetNames as string[] };
  const columns = aoa[head].map((x, i) => String(x).trim() || `Column ${i + 1}`);
  const rows = aoa.slice(head + 1).map((r) => columns.map((_, i) => String(r[i] ?? '').trim())).filter((r) => r.some(Boolean));
  return { columns, rows, sheets: wb.SheetNames as string[] };
}

const fmtSize = (n: number) => (n >= 1024 * 1024 ? `${(n / 1024 / 1024).toFixed(1)} MB` : `${Math.max(1, Math.round(n / 1024))} KB`);

/** For read_attachment: a folder's list of files, a spreadsheet's rows or a file's text. */
export async function readAttachment(ctx: AgentCtx, id: string, o: { path?: string; query?: string; limit?: number } = {}) {
  const rec = await getAttachment(ctx, id);
  const att = rec.data;
  if (!o.path && att.items.length > 1) {
    return {
      attachment: att.name, files: att.items.length,
      items: att.items.slice(0, 300).map((i) => ({ path: i.rel, kind: i.kind, size: fmtSize(i.size), ...(i.table ? { columns: i.table.columns, rows: i.table.total } : {}) })),
      note: 'Pass path to read one file.',
    };
  }
  const item = pickItem(att, o.path);
  const buf = await bytesOf(ctx, item);
  if (SHEETS.test(item.rel)) {
    const t = await sheetTable(buf, item.rel);
    const words = String(o.query || '').toLowerCase().split(/\s+/).filter(Boolean);
    const hits = words.length ? t.rows.filter((r) => { const line = r.join(' ').toLowerCase(); return words.every((w) => line.includes(w)); }) : t.rows;
    const limit = Math.min(Math.max(Number(o.limit) || 50, 1), 300);
    return { file: item.rel, type: 'spreadsheet', sheets: t.sheets, columns: t.columns, total: hits.length, rows: hits.slice(0, limit) };
  }
  let text = item.text || '';
  if (!text) {
    text = await plainText(buf, item.rel, item.type).catch(() => '');
    if (!text) text = await aiText(ctx, buf, item.rel, item.type).catch(() => '');
    if (text) {
      const items = att.items.map((i) => (i.path === item.path ? { ...i, text: text.slice(0, 60000) } : i));
      await updateRec<ChatAttachment>(ctx.tenantId, 'upload', rec.id, { items }).catch(() => null);
    }
  }
  if (!text) return { file: item.rel, type: item.kind, size: fmtSize(item.size), text: '', note: 'No readable text in this file.' };
  return { file: item.rel, type: item.kind, size: fmtSize(item.size), text: text.slice(0, 15000), ...(text.length > 15000 ? { clipped: `showing 15000 of ${text.length} characters` } : {}) };
}

/** One attached file as columns and rows: a spreadsheet as it is; anything else read by the AI. */
export async function attachmentTable(ctx: AgentCtx, id: string, path?: string) {
  const rec = await getAttachment(ctx, id);
  const item = pickItem(rec.data, path);
  const buf = await bytesOf(ctx, item);
  if (SHEETS.test(item.rel)) {
    const t = await sheetTable(buf, item.rel);
    if (!t.columns.length || !t.rows.length) throw new Error(`${item.rel} has no rows under a heading row.`);
    return { name: item.rel.split('/').pop() || item.rel, columns: t.columns, rows: t.rows };
  }
  const t = await tableFromBuffer(ctx, buf, item.rel, item.type);
  return { name: item.rel.split('/').pop() || item.rel, columns: t.columns, rows: t.rows, note: t.note };
}

/** What keep_attachments would make: every chosen file under `folder`, keeping its sub-folders. */
export async function keepPlan(ctx: AgentCtx, id: string, folder: string, paths?: string[]) {
  const rec = await getAttachment(ctx, id);
  const want = (paths || []).map((p) => String(p || '').trim()).filter(Boolean);
  const items = want.length ? want.map((p) => pickItem(rec.data, p)) : rec.data.items;
  const uniq = Array.from(new Map(items.map((i) => [i.path, i])).values());
  // a dropped folder arrives as "<folder>/…"; keeping it under `folder` keeps that top folder too
  return { rec, items: uniq.map((i) => ({ item: i, folder: [folder, ...i.rel.split('/').slice(0, -1)].filter(Boolean).join('/'), name: (i.rel.split('/').pop() || i.rel).slice(0, 80) })) };
}

/** Keep attached files in Company data: spreadsheets become tables, anything else a file. */
export async function keepAttachments(ctx: AgentCtx, id: string, folder: string, paths?: string[]) {
  if (!mayWriteCompany(ctx)) throw new Error(NO_COMPANY_WRITE);
  const { createSheet, cleanFolder, listSheets } = await import('@/lib/datasheets');
  const { readFiles } = await import('@/lib/companyImport');
  const { items } = await keepPlan(ctx, id, cleanFolder(folder), paths);
  const known = await listSheets(ctx.tenantId);
  const made: string[] = []; const failed: string[] = []; const fileIds: string[] = [];
  const free = (dir: string, base: string) => {
    let n = base, i = 2;
    while (known.some((s) => s.folder === dir && s.name.toLowerCase() === n.toLowerCase())) n = `${base} (${i++})`;
    return n;
  };
  for (const { item, folder: dir0, name } of items) {
    const dir = cleanFolder(dir0);
    try {
      if (SHEETS.test(item.rel)) {
        const t = await sheetTable(await bytesOf(ctx, item), item.rel);
        if (t.columns.length && t.rows.length) {
          const nm = free(dir, name.replace(/\.[^.]+$/, ''));
          await createSheet(ctx, { type: 'table', name: nm, folder: dir, columns: t.columns, rows: t.rows }, known);
          made.push(dir ? `${dir}/${nm}` : nm);
          continue;
        }
      }
      const to = `${ctx.tenantId}/company/${crypto.randomUUID()}/${safeName(name)}`;
      const { error } = await db.storage.from(BUCKET).copy(item.path, to);
      if (error) throw new Error(error.message);
      const nm = free(dir, name);
      const r = await createSheet(ctx, { type: 'file', name: nm, folder: dir, file: { path: to, filename: name, content_type: item.type || 'application/octet-stream', size: item.size }, ...(item.text ? { text: item.text } : {}) }, known);
      fileIds.push(r.id);
      made.push(dir ? `${dir}/${nm}` : nm);
    } catch (e: any) { failed.push(`${item.rel}: ${e.message}`); }
  }
  return { made, failed, fileIds, readLater: () => readFiles(ctx, fileIds) };
}
