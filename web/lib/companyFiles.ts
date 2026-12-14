import crypto from 'node:crypto';
import { assertAllowedName } from '@/lib/security/files';
import { db, AgentCtx, mayWriteCompany, NO_COMPANY_WRITE } from '@/lib/agent/core';
import { BUCKET, MAX_FILE, ensureBucket, ownsPath, signedUrl } from '@/lib/mail/store';
import { getRec, replaceRec } from '@/lib/platform/store';
import type { SheetData } from '@/lib/datasheets';

/**
 * Files in Company data: any type. The bytes go straight from the browser to the private storage
 * bucket under the workspace's own id (<tenant>/company/<id>/<name>); the record keeps the readable
 * text so Bloomgard AI can use the file. Text is read here for text, spreadsheets and Word/PowerPoint/
 * OpenDocument files; PDFs and pictures are read by the AI.
 */

export type FileKind = 'sheet' | 'text' | 'office' | 'pdf' | 'image' | 'video' | 'audio' | 'other';

export function kindOf(name: string, type = ''): FileKind {
  const n = String(name || '').toLowerCase();
  const t = String(type || '').toLowerCase();
  if (/\.(xlsx|xlsm|xls|ods|numbers)$/.test(n)) return 'sheet';
  if (/\.(csv|tsv|txt|md|json|xml|html?|yml|yaml|log|rtf)$/.test(n) || t.startsWith('text/') || t === 'application/json') return 'text';
  if (/\.(docx|pptx|odt|odp)$/.test(n)) return 'office';
  if (/\.pdf$/.test(n) || t === 'application/pdf') return 'pdf';
  if (/\.(png|jpe?g|gif|webp|bmp|svg|heic)$/.test(n) || t.startsWith('image/')) return 'image';
  if (/\.(mp4|mov|webm|mkv|avi|m4v)$/.test(n) || t.startsWith('video/')) return 'video';
  if (/\.(mp3|wav|m4a|ogg|aac|flac)$/.test(n) || t.startsWith('audio/')) return 'audio';
  return 'other';
}

const safeName = (n: string) => String(n || 'file').replace(/[^\w.\- ()]+/g, '_').replace(/\s+/g, ' ').slice(0, 120) || 'file';

/** A one-time slot to upload one file into Company data. */
export async function companySlot(ctx: AgentCtx, filename: string, size: number) {
  if (!mayWriteCompany(ctx)) throw new Error(NO_COMPANY_WRITE);
  if (!filename) throw new Error('The file needs a name.');
  assertAllowedName(filename);
  if (!(size > 0)) throw new Error(`${filename} is empty.`);
  if (size > MAX_FILE) throw new Error(`${filename} is over ${MAX_FILE / 1024 / 1024} MB.`);
  await ensureBucket();
  const path = `${ctx.tenantId}/company/${crypto.randomUUID()}/${safeName(filename)}`;
  const { data, error } = await db.storage.from(BUCKET).createSignedUploadUrl(path);
  if (error || !data) throw new Error(error?.message || 'Could not prepare the upload.');
  return { path, token: data.token };
}

export const ownsCompanyPath = (tenantId: string, path: string) => ownsPath(tenantId, path) && path.startsWith(`${tenantId}/company/`);

/** A link to open (or download) a Company data file, for anyone in the workspace. */
export async function fileLink(tenantId: string, id: string, download = false) {
  const rec = await getRec<SheetData>(tenantId, 'datasheet', id);
  if (!rec?.data.file?.path || !ownsPath(tenantId, rec.data.file.path)) throw new Error('No such file.');
  return { url: await signedUrl(rec.data.file.path, 3600, download ? rec.data.file.filename : undefined), file: rec.data.file, name: rec.title };
}

const decode = (s: string) => s.replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"').replace(/&apos;/g, "'").replace(/&#(\d+);/g, (_, n) => String.fromCharCode(Number(n))).replace(/&amp;/g, '&');
const xmlText = (xml: string) => decode(xml.replace(/<\/(w:p|a:p|text:p|text:h)>/g, '\n').replace(/<(w:tab|text:tab)\/?>/g, '\t').replace(/<[^>]+>/g, '')).replace(/[ \t]+\n/g, '\n').replace(/\n{3,}/g, '\n\n').trim();

/** Readable text from the bytes, when it can be read without the AI. '' when it cannot. */
export async function plainText(buf: Buffer, filename: string, type = ''): Promise<string> {
  const kind = kindOf(filename, type);
  if (kind === 'text') {
    const t = buf.toString('utf8');
    return /\.html?$/i.test(filename) ? decode(t.replace(/<(script|style)[\s\S]*?<\/\1>/gi, '').replace(/<br\s*\/?>|<\/p>/gi, '\n').replace(/<[^>]+>/g, '')).trim() : t.trim();
  }
  // @ts-ignore - xlsx ships no types here
  const XLSX: any = await import('xlsx');
  if (kind === 'sheet') {
    const wb = XLSX.read(buf, { type: 'buffer' });
    return wb.SheetNames.slice(0, 10).map((n: string) => `## ${n}\n${XLSX.utils.sheet_to_csv(wb.Sheets[n], { blankrows: false })}`).join('\n\n').trim();
  }
  if (kind === 'office') {
    const zip = XLSX.CFB.read(buf, { type: 'buffer' });
    const names: string[] = zip.FullPaths || [];
    const pick = /\.docx$/i.test(filename) ? names.filter((p) => /word\/document\.xml$/i.test(p))
      : /\.pptx$/i.test(filename) ? names.filter((p) => /ppt\/slides\/slide\d+\.xml$/i.test(p)).sort((a, b) => Number(a.match(/(\d+)\.xml$/)?.[1]) - Number(b.match(/(\d+)\.xml$/)?.[1]))
      : names.filter((p) => /content\.xml$/i.test(p));
    return pick.map((p) => {
      const f = XLSX.CFB.find(zip, p);
      return f?.content ? xmlText(Buffer.from(f.content).toString('utf8')) : '';
    }).filter(Boolean).join('\n\n').trim();
  }
  return '';
}

const AI_TYPES: Record<string, string> = { png: 'image/png', jpg: 'image/jpeg', jpeg: 'image/jpeg', gif: 'image/gif', webp: 'image/webp' };

/** Readable text from a PDF or a picture, by the AI. '' when it cannot be read. */
export async function aiText(ctx: { tenantId: string; userId?: string | null }, buf: Buffer, filename: string, type = ''): Promise<string> {
  const kind = kindOf(filename, type);
  const ext = String(filename).toLowerCase().split('.').pop() || '';
  const media = kind === 'pdf' ? 'application/pdf' : AI_TYPES[ext] || (/^image\/(png|jpeg|gif|webp)$/.test(type) ? type : '');
  if (!media || buf.length > 10 * 1024 * 1024) return '';
  const { aiComplete, aiConfigured } = await import('@/lib/ai/client');
  const { FAST_MODEL } = await import('@/lib/ai/models');
  if (!aiConfigured(FAST_MODEL)) return '';
  const out = await aiComplete({
    model: FAST_MODEL, maxTokens: 6000,
    files: [{ media_type: media, data: buf.toString('base64'), filename }],
    prompt: `Copy out all the readable text in this file ("${filename}"), in reading order. Write tables as rows with " | " between cells. For a photo or drawing with little text, describe in two or three sentences what it shows (product, labels, measurements). No commentary before or after.`,
  });
  try { const { logAiUsage } = await import('@/utils/usageLogger'); await logAiUsage(ctx.tenantId, ctx.userId || null, 'company-file-text', out.usage); } catch { /* usage logging never fails the read */ }
  return out.text.trim();
}

/** Read a stored file's text and keep it on its record. Returns the text ('' when it has none). */
export async function readIntoRecord(ctx: { tenantId: string; userId?: string | null }, id: string, o: { ai?: boolean } = {}) {
  const rec = await getRec<SheetData>(ctx.tenantId, 'datasheet', id);
  const f = rec?.data.file;
  if (!rec || !f?.path || !ownsPath(ctx.tenantId, f.path)) return '';
  if (rec.data.text) return rec.data.text;
  const { data: blob, error } = await db.storage.from(BUCKET).download(f.path);
  if (error || !blob) return '';
  const buf = Buffer.from(await blob.arrayBuffer());
  let text = await plainText(buf, f.filename, f.content_type).catch(() => '');
  if (!text && o.ai !== false) text = await aiText(ctx, buf, f.filename, f.content_type).catch(() => '');
  if (text) await replaceRec(ctx.tenantId, 'datasheet', id, { ...rec.data, text: text.slice(0, 60000) }, rec.title);
  return text;
}

/**
 * Rows out of any file, for "Import file" into a table: a PDF price list, a photo of a rate card, a
 * Word table. Text the server can read is structured by the AI; PDFs and pictures are read by it.
 * The upload is removed afterwards: only the rows are kept, after the person saves them.
 */
export async function tableFromFile(ctx: AgentCtx, path: string, filename: string, type = '') {
  if (!mayWriteCompany(ctx)) throw new Error(NO_COMPANY_WRITE);
  if (!ownsCompanyPath(ctx.tenantId, path)) throw new Error('That upload belongs to another workspace.');
  const { data: blob, error } = await db.storage.from(BUCKET).download(path);
  if (error || !blob) throw new Error('Could not read the upload.');
  const buf = Buffer.from(await blob.arrayBuffer());
  db.storage.from(BUCKET).remove([path]).catch(() => null);
  return tableFromBuffer(ctx, buf, filename, type);
}

/** The main table in a file's bytes, structured by the AI (see tableFromFile). */
export async function tableFromBuffer(ctx: AgentCtx, buf: Buffer, filename: string, type = '') {
  const text = await plainText(buf, filename, type).catch(() => '');
  const kind = kindOf(filename, type);
  const ext = String(filename).toLowerCase().split('.').pop() || '';
  const media = kind === 'pdf' ? 'application/pdf' : AI_TYPES[ext] || '';
  if (!text && !media) throw new Error(`${filename} has no table Bloomgard can read. Keep it as a file in the folder instead.`);
  const { aiComplete } = await import('@/lib/ai/client');
  const { SMART_MODEL, parseModelJson } = await import('@/lib/ai/models');
  const out = await aiComplete({
    model: SMART_MODEL, maxTokens: 12000,
    ...(text ? {} : { files: [{ media_type: media, data: buf.toString('base64'), filename }] }),
    prompt: `${text ? `The text of "${filename}":\n"""\n${text.slice(0, 60000)}\n"""\n\n` : ''}Turn the main table in this file into rows. Use the file's own column headings (short, as written). Keep every row; copy values exactly (codes, numbers, units). Leave out page headers, totals and notes.
Reply as JSON only: {"columns":["..."],"rows":[["...","..."]],"note":"one short sentence on what you read, or what you left out"}`,
  });
  try { const { logAiUsage } = await import('@/utils/usageLogger'); await logAiUsage(ctx.tenantId, ctx.userId, 'company-file-table', out.usage); } catch { /* never fails the import */ }
  const t: any = parseModelJson(out.text || '{}');
  const columns = (Array.isArray(t.columns) ? t.columns : []).map((c: any) => String(c ?? '').trim().slice(0, 60)).slice(0, 60);
  const rows = (Array.isArray(t.rows) ? t.rows : []).slice(0, 5000).map((r: any) => columns.map((_: any, i: number) => String((Array.isArray(r) ? r[i] : '') ?? '').trim()));
  if (!columns.length || !rows.length) throw new Error(`Bloomgard AI found no table in ${filename}.`);
  return { columns, rows, note: String(t.note || '').slice(0, 300) };
}
