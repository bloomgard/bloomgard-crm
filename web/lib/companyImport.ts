import { AgentCtx, db } from '@/lib/agent/core';
import { createSheet, cleanFolder, listSheets, importRows, Sheet } from '@/lib/datasheets';
import { kindOf, ownsCompanyPath, readIntoRecord } from '@/lib/companyFiles';

/**
 * Uploading folders into Company data. The browser sends what it found (every file's path, and the
 * contents of small text files and spreadsheets); this turns it into a plan:
 *
 *  - a "tree": a folder whose sub-folders are items, each holding the same few files. For example
 *    products/<item name>/code.txt and rate.txt. It becomes one table whose first columns are the
 *    folder levels (parent before child) and whose other columns are the files: a short text file's
 *    contents is the value, any other file is kept and linked from its cell.
 *  - a "table": a spreadsheet, as it is.
 *  - a "file": anything else, kept as it is in a folder of the same name.
 *
 * Bloomgard AI names the columns, says which quote-form field each one fills and asks when it is
 * unsure. The person checks, answers and confirms; then the browser uploads the files and the plan
 * is committed.
 */

export type ManifestFile = { path: string; size: number; type?: string; text?: string; table?: { columns: string[]; rows: string[][]; total?: number } };
export type PlanColumn = {
  key: string; source: 'level' | 'file'; level?: number; stem?: string; name: string; field: string | null;
  confidence: number; reason?: string; question?: string | null; options?: string[]; samples: string[]; binary?: boolean; include: boolean;
};
export type TreeItem = { levels: string[]; values: Record<string, { text?: string; file?: string }> };
export type Group =
  | { id: string; kind: 'tree'; root: string; folder: string; name: string; description: string; use_when: string; destination: 'table' | 'products'; columns: PlanColumn[]; items: TreeItem[]; include: boolean }
  | { id: string; kind: 'table'; file: string; folder: string; name: string; description: string; use_when: string; columns: PlanColumn[]; total: number; include: boolean }
  | { id: string; kind: 'file'; file: string; folder: string; name: string; include: boolean };
export type Plan = { summary: string; questions: Array<{ id: string; question: string; options: string[]; answer?: string | null }>; groups: Group[]; targets: string[] };

const SMALL = 600;                     // a text file this short is a value, not a document
const stemOf = (p: string) => (p.split('/').pop() || p).replace(/\.[^.]+$/, '').trim();
const dirOf = (p: string) => p.split('/').slice(0, -1).join('/');
const isValueFile = (f: ManifestFile) => kindOf(f.path, f.type) === 'text' && !/\.(csv|tsv|json|xml|html?)$/i.test(f.path) && typeof f.text === 'string' && f.text.trim().length <= SMALL && f.size <= 4096;
const singular = (w: string) => w.replace(/ies$/i, 'y').replace(/(ss)$/i, '$1').replace(/s$/i, '');
const keyOf = (s: string) => String(s || '').trim().toLowerCase().replace(/[^a-z0-9]+/g, '_').replace(/^_+|_+$/g, '');

/** The quote-form fields and catalogue keys a column can fill. */
export async function fieldTargets(ctx: AgentCtx) {
  const { loadForm } = await import('@/lib/agent/tools');
  const { modules } = await loadForm(ctx);
  const form: string[] = modules.filter((m: any) => !m.is_log).flatMap((m: any) => (m.fields || []).map((f: any) => String(f.name || ''))).filter(Boolean);
  const { data: entries } = await db.from('master_data_entries').select('key_name').eq('tenant_id', ctx.tenantId).eq('tab_type', 'manual');
  return Array.from(new Set([...form, ...(entries || []).map((e: any) => String(e.key_name))])).filter(Boolean).slice(0, 200);
}

/** The structure, before the AI: which folders are trees, which files are tables or plain files. */
export function shape(files: ManifestFile[]): Group[] {
  const clean = files.map((f) => ({ ...f, path: f.path.split('/').map((x) => x.trim()).filter(Boolean).join('/') })).filter((f) => f.path && !/(^|\/)(\.DS_Store|Thumbs\.db|desktop\.ini|\._.*)$/i.test(f.path));
  const groups: Group[] = [];
  let n = 0;
  const id = () => `g${++n}`;
  const tops = Array.from(new Set(clean.map((f) => (f.path.includes('/') ? f.path.split('/')[0] : ''))));
  for (const top of tops) {
    const mine = clean.filter((f) => (top ? f.path.startsWith(`${top}/`) : !f.path.includes('/')));
    const used = new Set<string>();
    if (top) {
      // leaf folders: hold files, no folders below them
      const dirs = Array.from(new Set(mine.map((f) => dirOf(f.path))));
      const leaves = dirs.filter((d) => d !== top && !dirs.some((o) => o !== d && o.startsWith(`${d}/`)));
      const depths = Array.from(new Set(leaves.map((d) => d.split('/').length - 1)));
      const inLeaves = mine.filter((f) => leaves.includes(dirOf(f.path)));
      const valueShare = inLeaves.length ? inLeaves.filter(isValueFile).length / inLeaves.length : 0;
      const stems = Array.from(new Set(inLeaves.map((f) => stemOf(f.path).toLowerCase())));
      // a tree: two or more items at the same depth, mostly small value files, a handful of kinds of file
      if (leaves.length >= 2 && depths.length === 1 && valueShare >= 0.4 && stems.length <= 25) {
        const depth = depths[0];
        const levelNames = Array.from({ length: depth }, (_, i) => (depth === 1 ? singular(top) : `Level ${i + 1}`));
        const items: TreeItem[] = leaves.sort().map((d) => {
          const values: TreeItem['values'] = {};
          for (const f of inLeaves.filter((x) => dirOf(x.path) === d)) {
            const stem = stemOf(f.path).toLowerCase();
            values[stem] = isValueFile(f) ? { text: String(f.text).trim() } : { file: f.path };
            used.add(f.path);
          }
          return { levels: d.split('/').slice(1), values };
        });
        const columns: PlanColumn[] = [
          ...levelNames.map((name, i) => ({ key: `l${i + 1}`, source: 'level' as const, level: i + 1, name, field: null, confidence: 0, samples: Array.from(new Set(items.map((it) => it.levels[i]))).slice(0, 6), include: true })),
          ...stems.map((stem) => {
            const vals = items.map((it) => it.values[stem]).filter(Boolean);
            const binary = vals.some((v) => v.file);
            return {
              key: `f_${stem}`, source: 'file' as const, stem, name: inLeaves.find((f) => stemOf(f.path).toLowerCase() === stem) ? stemOf(inLeaves.find((f) => stemOf(f.path).toLowerCase() === stem)!.path) : stem,
              field: null, confidence: 0, binary, include: true,
              samples: vals.map((v) => v.text || (v.file ? `📎 ${v.file.split('/').pop()}` : '')).filter(Boolean).slice(0, 6),
            };
          }),
        ];
        groups.push({ id: id(), kind: 'tree', root: top, folder: top, name: top, description: '', use_when: '', destination: 'table', columns, items, include: true });
      }
    }
    for (const f of mine.filter((x) => !used.has(x.path))) {
      const folder = dirOf(f.path);
      if (f.table && f.table.columns?.length) {
        const cols = f.table.columns.map((c, i) => String(c || '').trim() || `Column ${i + 1}`);
        groups.push({
          id: id(), kind: 'table', file: f.path, folder, name: stemOf(f.path), description: '', use_when: '', total: f.table.total ?? f.table.rows.length, include: true,
          columns: cols.map((c, i) => ({ key: `c${i}`, source: 'file' as const, name: c, field: null, confidence: 0, include: true, samples: (f.table!.rows || []).map((r) => String(r[i] ?? '')).filter(Boolean).slice(0, 6) })),
        });
      } else {
        groups.push({ id: id(), kind: 'file', file: f.path, folder, name: (f.path.split('/').pop() || f.path).slice(0, 80), include: true });
      }
    }
  }
  return groups;
}

/** The structure, then Bloomgard AI's names, links and questions on top. */
export async function planImport(ctx: AgentCtx, files: ManifestFile[], answers: Array<{ question: string; answer: string }> = []): Promise<Plan> {
  if (!ctx.isManager) throw new Error('Only managers and admins can add company data.');
  if (!Array.isArray(files) || !files.length) throw new Error('Choose a folder or some files first.');
  if (files.length > 600) throw new Error('Upload up to 600 files at a time.');
  const groups = shape(files.slice(0, 600));
  const targets = await fieldTargets(ctx);
  const plan: Plan = { summary: '', questions: [], groups, targets };
  const named = groups.filter((g) => g.kind !== 'file') as Array<Extract<Group, { columns: PlanColumn[] }>>;
  // the name-only guess first, so the plan is usable even without the AI
  for (const g of named) for (const c of g.columns) {
    const k = keyOf(c.name);
    c.field = targets.find((t) => t === k) || targets.find((t) => keyOf(t).includes(k) && k.length >= 3) || null;
    c.confidence = c.field ? 0.6 : 0;
  }
  if (!named.length) { plan.summary = `${groups.length} file${groups.length === 1 ? '' : 's'} to keep in Company data.`; return plan; }

  const brief = {
    files: files.length,
    groups: named.map((g) => ({
      id: g.id, kind: g.kind, where: g.kind === 'tree' ? `folder "${g.root}", ${g.items.length} items` : `spreadsheet "${g.file}", ${g.total} rows`,
      columns: g.columns.map((c) => ({ key: c.key, from: c.source === 'level' ? `folder level ${c.level}` : g.kind === 'tree' ? `file "${c.name}" in each item folder${c.binary ? ' (a document, kept as a link)' : ''}` : `column "${c.name}"`, samples: c.samples })),
    })),
    loose_files: groups.filter((g) => g.kind === 'file').slice(0, 30).map((g: any) => g.file),
  };
  const prompt = `A company is uploading folders of files into its Company data. Bloomgard (a sales CRM) will keep each group below as a table; its quote form has fields that a column can fill.
Fields a column can fill (use only these keys, or null): ${JSON.stringify(targets)}
The groups found, with sample values: ${JSON.stringify(brief)}

For each group: give it a short human "name", a one-line "description" of what it holds, and "use_when" (when an AI assistant should read it, e.g. "an email asks about product codes or rates").
For each column: a short "name" (snake_case like item_name, item_code, rate), the "field" it fills (a key from the list, or null), and "confidence" 0..1.
A folder level whose samples are product names is usually item_name; a file named code with codes is item_code; rate/price is the rate field.
Judge by the sample VALUES as much as by the names. Below 0.7 confidence, add a short plain "question" for the person and 2-3 "options" (field keys, or "none").
Never give two columns of one group the same field.
Add top-level "questions" only when the structure itself is unclear (at most 2), each with 2-3 short options.
${answers.length ? `The person already answered: ${JSON.stringify(answers.slice(0, 4).map((a) => ({ question: String(a.question).slice(0, 200), answer: String(a.answer).slice(0, 200) })))}. Follow their answers and do not ask those again.\n` : ''}Reply as JSON only: {"summary":"one sentence","groups":[{"id":"g1","name":"","description":"","use_when":"","columns":[{"key":"l1","name":"item_name","field":"item_name","confidence":0.9,"reason":"","question":null,"options":[]}]}],"questions":[{"question":"","options":[]}]}`;

  let usage: any = null;
  try {
    const { aiComplete } = await import('@/lib/ai/client');
    const { SMART_MODEL, parseModelJson } = await import('@/lib/ai/models');
    const out = await aiComplete({ model: SMART_MODEL, prompt, maxTokens: 4000 });
    usage = out.usage;
    const parsed: any = parseModelJson(out.text || '{}');
    for (const g of named) {
      const a = (parsed.groups || []).find((x: any) => x.id === g.id) || {};
      if (a.name) g.name = String(a.name).replace(/[\\/]+/g, '-').trim().slice(0, 80) || g.name;
      g.description = String(a.description || '').slice(0, 300);
      g.use_when = String(a.use_when || '').slice(0, 300);
      const used = new Set<string>();
      for (const c of g.columns) {
        const x = (a.columns || []).find((y: any) => y.key === c.key) || {};
        if (x.name) c.name = String(x.name).trim().slice(0, 60) || c.name;
        const field = targets.includes(x.field) ? String(x.field) : null;
        c.confidence = Math.max(0, Math.min(1, Number(x.confidence) || 0));
        c.reason = String(x.reason || '').slice(0, 200);
        if (field && used.has(field)) { c.field = null; c.confidence = 0.4; c.question = `Another column already fills ${field}. What does "${c.name}" fill?`; }
        else { c.field = field; if (field) used.add(field); c.question = c.confidence < 0.7 ? String(x.question || `Which field does "${c.name}" fill?`) : null; }
        c.options = c.question ? (Array.isArray(x.options) ? x.options.map(String) : []).filter((o: string) => o === 'none' || targets.includes(o)).slice(0, 3) : [];
        if (c.question && !c.options?.length) c.options = [...(c.field ? [c.field] : []), 'none'];
      }
      // tables keep their column names apart
      const seen = new Set<string>();
      for (const c of g.columns) { let nm = c.name, i = 2; while (seen.has(nm.toLowerCase())) nm = `${c.name} ${i++}`; c.name = nm; seen.add(nm.toLowerCase()); }
    }
    plan.questions = (Array.isArray(parsed.questions) ? parsed.questions : []).slice(0, 2).map((q: any, i: number) => ({ id: `q${i + 1}`, question: String(q.question || '').slice(0, 300), options: (q.options || []).map(String).slice(0, 4), answer: null })).filter((q: any) => q.question);
    plan.summary = String(parsed.summary || '').slice(0, 300);
  } catch (e: any) {
    plan.summary = `AI matching is unavailable right now (${e.message || 'no answer'}); columns were matched by name. Check them before importing.`;
  } finally {
    if (usage) import('@/utils/usageLogger').then((m) => m.logAiUsage(ctx.tenantId, ctx.userId, 'company-data-import', usage)).catch(() => {});
  }
  return plan;
}

export type Uploaded = Record<string, { path: string; size: number; type?: string }>;

/**
 * Make it so: folders, tables (with their levels and field links) and files. `tables` carries each
 * spreadsheet's full rows (the plan only had a few); `uploaded` each kept file's place in storage.
 */
export async function commitImport(ctx: AgentCtx, plan: Plan, uploaded: Uploaded, tables: Record<string, { columns: string[]; rows: string[][] }>, under = '') {
  if (!ctx.isManager) throw new Error('Only managers and admins can add company data.');
  const base = cleanFolder(under);
  const known: Sheet[] = await listSheets(ctx.tenantId);
  const made: string[] = [];
  const fileIds: string[] = [];
  const into = (f: string) => cleanFolder([base, f].filter(Boolean).join('/'));

  const ensureFolder = async (path: string) => {
    const parts = cleanFolder(path).split('/').filter(Boolean);
    for (let i = 0; i < parts.length; i++) {
      await createSheet(ctx, { type: 'folder', name: parts[i], folder: parts.slice(0, i).join('/') }, known);
    }
  };
  const keepFile = async (rel: string, folder: string, name?: string) => {
    const up = uploaded[rel];
    if (!up || !ownsCompanyPath(ctx.tenantId, up.path)) return null;
    await ensureFolder(folder);
    let nm = (name || rel.split('/').pop() || 'file').slice(0, 80), i = 2;
    while (known.some((s) => s.folder === cleanFolder(folder) && s.name.toLowerCase() === nm.toLowerCase())) nm = `${name || rel.split('/').pop()} (${i++})`;
    const r = await createSheet(ctx, { type: 'file', name: nm, folder, file: { path: up.path, filename: rel.split('/').pop() || nm, content_type: up.type || 'application/octet-stream', size: up.size } }, known);
    fileIds.push(r.id);
    return { id: r.id, name: nm };
  };

  for (const q of plan.groups || []) {
    if (!q.include) continue;
    if (q.kind === 'file') {
      const r = await keepFile(q.file, into(q.folder), q.name);
      if (r) made.push(`file ${[into(q.folder), r.name].filter(Boolean).join('/')}`);
      continue;
    }
    const cols = q.columns.filter((c) => c.include);
    if (!cols.length) continue;
    const links = Object.fromEntries(cols.filter((c) => c.field).map((c) => [c.name, c.field as string]));
    if (q.kind === 'table') {
      const t = tables[q.file];
      if (!t) continue;
      const idx = cols.map((c) => Number(c.key.slice(1)));
      const rows = t.rows.map((r) => idx.map((i) => String(r[i] ?? '')));
      await ensureFolder(into(q.folder));
      let nm = q.name, i = 2;
      while (known.some((s) => s.folder === into(q.folder) && s.name.toLowerCase() === nm.toLowerCase())) nm = `${q.name} (${i++})`;
      await createSheet(ctx, { type: 'table', name: nm, folder: into(q.folder), description: q.description, use_when: q.use_when, columns: cols.map((c) => c.name), rows, links }, known);
      made.push(`table ${[into(q.folder), nm].filter(Boolean).join('/')} (${rows.length} rows)`);
      continue;
    }
    // a tree
    const levelCols = cols.filter((c) => c.source === 'level');
    const rows: string[][] = [];
    for (const it of q.items) {
      const row: string[] = [];
      for (const c of cols) {
        if (c.source === 'level') { row.push(it.levels[(c.level || 1) - 1] || ''); continue; }
        const v = it.values[c.stem || ''];
        if (!v) { row.push(''); continue; }
        if (v.text != null) { row.push(v.text); continue; }
        const r = v.file ? await keepFile(v.file, into([q.root, ...it.levels].join('/'))) : null;
        row.push(r ? `⟦file:${r.id}|${r.name}⟧` : '');
      }
      rows.push(row);
    }
    if (q.destination === 'products') {
      // into the Products catalogue as linked keys, each column the child of the one before
      const keep = cols.map((c, i) => ({ c, i })).filter(({ c }) => !c.binary);
      const keys = keep.map(({ c }) => c.field || keyOf(c.name));
      await importRows(ctx, 'manual', keys, rows.map((r) => keep.map(({ i }) => r[i])));
      made.push(`${rows.length} items into Products (${keys.join(' → ')})`);
    } else {
      await ensureFolder(into(q.folder));
      let nm = q.name, i = 2;
      while (known.some((s) => s.folder === into(q.folder) && s.name.toLowerCase() === nm.toLowerCase())) nm = `${q.name} (${i++})`;
      await createSheet(ctx, { type: 'table', name: nm, folder: into(q.folder), description: q.description, use_when: q.use_when, columns: cols.map((c) => c.name), rows, levels: levelCols.length, links }, known);
      made.push(`table ${[into(q.folder), nm].filter(Boolean).join('/')} (${rows.length} items)`);
    }
  }
  return { made, fileIds };
}

/** Read every new file's text in the background, the AI reading at most `aiLimit` PDFs and pictures. */
export async function readFiles(ctx: AgentCtx, ids: string[], aiLimit = 25) {
  let ai = 0;
  for (const id of ids.slice(0, 300)) {
    try {
      const text = await readIntoRecord(ctx, id, { ai: false });
      if (!text && ai < aiLimit) { ai++; await readIntoRecord(ctx, id, { ai: true }); }
    } catch (e) { console.warn('[company-data] could not read a file:', (e as any)?.message); }
  }
}
