import { mayReadCompany, mayWriteCompany, NO_COMPANY_READ, NO_COMPANY_WRITE } from '@/lib/agent/core';
import { after } from 'next/server';
import { withCtx } from '@/lib/platform/route';
import { companySlot, fileLink, ownsCompanyPath, readIntoRecord, tableFromFile } from '@/lib/companyFiles';
import { commitImport, planImport, readFiles } from '@/lib/companyImport';
import { createSheet, cleanFolder, listSheets } from '@/lib/datasheets';

export const maxDuration = 120;

/**
 * Files and folders in Company data.
 * GET ?file=<id>[&download=1] — a link to open a file (anyone in the workspace).
 * POST { action: 'slot', filename, size }            — where the browser uploads one file (managers)
 * POST { action: 'slots', files: [{ key, filename, size }] } — the same for up to 100 files
 * POST { action: 'plan', files }                     — what a folder upload would become, with the AI's questions
 * POST { action: 'commit', plan, uploaded, tables, under } — make it so
 * POST { action: 'file', path, filename, size, type, folder, name } — keep one uploaded file
 * POST { action: 'read', id }                        — read a file's text now (for the AI)
 */
export const GET = withCtx(async (ctx, req) => {
  const q = new URL(req.url).searchParams;
  const id = q.get('file');
  if (!id) throw new Error('Which file?');
  if (!mayReadCompany(ctx)) throw new Error(NO_COMPANY_READ);
  return fileLink(ctx.tenantId, id, q.get('download') === '1');
});

export const POST = withCtx(async (ctx, _req, body) => {
  switch (body.action) {
    case 'slot': return companySlot(ctx, String(body.filename || ''), Number(body.size || 0));
    // many at once, for a folder upload: one request instead of one a file
    case 'slots': {
      const list = (Array.isArray(body.files) ? body.files : []).slice(0, 100);
      return { slots: await Promise.all(list.map((f: any) => companySlot(ctx, String(f.filename || ''), Number(f.size || 0)).then((x) => ({ ...x, key: f.key }), (e) => ({ key: f.key, error: e.message })))) };
    }
    case 'plan': return planImport(ctx, Array.isArray(body.files) ? body.files : [], Array.isArray(body.answers) ? body.answers : []);
    case 'commit': {
      const out = await commitImport(ctx, body.plan || { groups: [] }, body.uploaded || {}, body.tables || {}, String(body.under || ''));
      if (out.fileIds.length) after(() => readFiles(ctx, out.fileIds));
      return out;
    }
    case 'file': {
      if (!mayWriteCompany(ctx)) throw new Error(NO_COMPANY_WRITE);
      const path = String(body.path || '');
      if (!ownsCompanyPath(ctx.tenantId, path)) throw new Error('That upload belongs to another workspace.');
      const folder = cleanFolder(body.folder);
      const known = await listSheets(ctx.tenantId);
      const base = String(body.name || body.filename || 'file').slice(0, 80);
      let name = base, i = 2;
      while (known.some((s) => s.folder === folder && s.name.toLowerCase() === name.toLowerCase())) name = `${base} (${i++})`;
      const r = await createSheet(ctx, { type: 'file', name, folder, description: body.description, use_when: body.use_when, file: { path, filename: String(body.filename || name), content_type: String(body.type || ''), size: Number(body.size || 0) } }, known);
      after(() => readFiles(ctx, [r.id]));
      return { id: r.id, name, tab_type: r.tab_type };
    }
    // any file into a table's editor (unsaved): a PDF price list, a photo of a rate card
    case 'table_from_file': if (!mayWriteCompany(ctx)) throw new Error(NO_COMPANY_WRITE); return tableFromFile(ctx, String(body.path || ''), String(body.filename || ''), String(body.type || ''));
    case 'read': if (!mayReadCompany(ctx)) throw new Error(NO_COMPANY_READ); return { text: (await readIntoRecord(ctx, String(body.id || ''), { ai: true })).slice(0, 20000) };
    default: throw new Error('Unknown action.');
  }
});
