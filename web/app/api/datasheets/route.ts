import { withCtx } from '@/lib/platform/route';
import { createSheet, deleteSheet, findSheet, importRows, listSheets, saveTable, saveUpload, sheetRows, updateSheet } from '@/lib/datasheets';

/**
 * Company data: the workspace's datasheets.
 * GET — every sheet (Products and Auto-captured first), with row counts and what each is for.
 * GET ?sheet=<id or name>&q=&limit= — that sheet as plain rows.
 * POST { action: create | update | delete | import | upload, ... }
 */
export const GET = withCtx(async (ctx, req) => {
  const q = new URL(req.url).searchParams;
  const name = q.get('sheet');
  if (!name) return { sheets: await listSheets(ctx.tenantId), can_edit: ctx.isManager };
  const sheet = await findSheet(ctx.tenantId, name);
  if (!sheet) throw new Error('No such datasheet.');
  return { sheet, ...(await sheetRows(ctx.tenantId, sheet.tab_type, { query: q.get('q') || '', limit: Number(q.get('limit')) || 200 })) };
});

export const POST = withCtx(async (ctx, _req, body) => {
  switch (body.action) {
    case 'create': {
      const made = await createSheet(ctx, body);
      if (Array.isArray(body.columns) && Array.isArray(body.rows) && body.rows.length) await importRows(ctx, made.tab_type, body.columns, body.rows);
      return made;
    }
    case 'update': return updateSheet(ctx, String(body.id || ''), body);
    case 'delete': return deleteSheet(ctx, String(body.id || ''));
    case 'import': {
      const sheet = await findSheet(ctx.tenantId, String(body.id || ''));
      if (!sheet || sheet.read_only) throw new Error('No such datasheet to import into.');
      return importRows(ctx, sheet.tab_type, body.columns || [], body.rows || []);
    }
    // the table editor: the whole table, as it now is
    case 'save': return saveTable(ctx, String(body.id || ''), body.columns || [], body.rows || [], { links: body.links, levels: body.levels });
    // a spreadsheet attached in the chat, parsed in the browser, kept until the AI files it
    case 'upload': return saveUpload(ctx, body);
    default: throw new Error('Unknown action.');
  }
});
