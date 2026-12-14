import { withCtx } from '@/lib/platform/route';
import { clampLimit } from '@/lib/rateLimit';
import { db, mayReadCompany, mayWriteCompany, NO_COMPANY_READ, type AgentCtx } from '@/lib/agent/core';

/**
 * Someone an admin kept out of company data still fills in quotes: they get only the tables the
 * quote form reads (the Products catalogue, tables with a column linked to a quote field, and any a
 * field names as its source), never the rest.
 */
async function formTabs(ctx: AgentCtx, sheets: Awaited<ReturnType<typeof listSheets>>) {
  const { data } = await db.from('tenant_schemas').select('schema_config').eq('tenant_id', ctx.tenantId).maybeSingle();
  const fields = (Array.isArray(data?.schema_config) ? data!.schema_config : []).flatMap((s: any) => (Array.isArray(s?.fields) ? s.fields : []));
  const named = new Set(fields.map((f: any) => String(f?.source || '').split(':')[0]).filter(Boolean));
  const fieldNames = new Set(fields.map((f: any) => f?.name).filter(Boolean));
  return new Set(sheets.filter((s: any) => s.tab_type === 'manual' || named.has(s.tab_type)
    || Object.values(s.links || {}).some((f: any) => fieldNames.has(f))).map((s: any) => s.tab_type));
}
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
  const all = await listSheets(ctx.tenantId);
  const allowed = mayReadCompany(ctx) ? null : await formTabs(ctx, all);
  if (!name) return { sheets: allowed ? all.filter((s: any) => allowed.has(s.tab_type)) : all, can_edit: mayWriteCompany(ctx), can_read: !allowed };
  const sheet = await findSheet(ctx.tenantId, name);
  if (!sheet) throw new Error('No such datasheet.');
  if (allowed && !allowed.has(sheet.tab_type)) throw new Error(NO_COMPANY_READ);
  return { sheet, ...(await sheetRows(ctx.tenantId, sheet.tab_type, { query: q.get('q') || '', limit: clampLimit(q.get('limit'), 200, 1000) })) };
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
