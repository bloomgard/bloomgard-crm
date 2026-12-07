"use client";

import { useEffect, useMemo, useRef, useState } from "react";
import { Plus, X, Upload, Download, Search, MoreHorizontal, Paperclip, Link2, Loader2 } from "lucide-react";
import { api } from "@/lib/platform/client";
import { supabase } from "@/utils/supabaseClient";
import { FILE_CELL, openCompanyFile, parseJsonTable, parseSheet, MAX_FILE } from "./companyClient";
import s from "./SheetTable.module.css";

const PAGE = 200;
const TABLE_FILE = /\.(xlsx|xlsm|xls|ods|csv|tsv)$/i;

type Menu = { kind: "row" | "col"; i: number } | null;

/**
 * One of the company's own tables as a spreadsheet: edit any cell or heading, insert rows and columns
 * anywhere, paste a block straight from Excel, import any file (a spreadsheet as it is; a PDF, picture
 * or document read into rows by Bloomgard AI), link a column to the quote-form field it fills, and
 * download it as CSV. Nothing changes until Save.
 */
export default function SheetTable({ sheetId, name, canEdit, onSaved, targets = [] }: {
  sheetId: string; name: string; canEdit: boolean; onSaved?: () => void; targets?: string[];
}) {
  const [cols, setCols] = useState<string[]>([]);
  const [rows, setRows] = useState<string[][]>([]);
  const [links, setLinks] = useState<Record<string, string>>({});
  const [levels, setLevels] = useState(0);
  const [saved, setSaved] = useState("");
  const [q, setQ] = useState("");
  const [shown, setShown] = useState(PAGE);
  const [busy, setBusy] = useState(false);
  const [reading, setReading] = useState("");
  const [err, setErr] = useState("");
  const [note, setNote] = useState("");
  const [menu, setMenu] = useState<Menu>(null);
  const fileRef = useRef<HTMLInputElement>(null);

  const load = async () => {
    try {
      const r = await api<{ columns: string[]; rows: Record<string, string>[]; sheet: { links?: Record<string, string>; levels?: number } }>(`/api/datasheets?sheet=${encodeURIComponent(sheetId)}&limit=5000`);
      const c = r.columns.length ? r.columns : ["Column 1"];
      const body = r.rows.map((o) => c.map((k) => o[k] ?? ""));
      const l = r.sheet?.links || {};
      const lv = Number(r.sheet?.levels || 0);
      setCols(c); setRows(body); setLinks(l); setLevels(lv); setSaved(JSON.stringify([c, body, l, lv])); setErr("");
    } catch (e: any) { setErr(e.message); }
  };
  useEffect(() => { load(); }, [sheetId]); // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => {
    if (!menu) return;
    const close = () => setMenu(null);
    window.addEventListener("click", close);
    return () => window.removeEventListener("click", close);
  }, [menu]);

  const dirty = saved !== JSON.stringify([cols, rows, links, levels]);
  // leaving with unsaved changes asks first
  useEffect(() => {
    if (!dirty) return;
    const warn = (e: BeforeUnloadEvent) => { e.preventDefault(); e.returnValue = ""; };
    window.addEventListener("beforeunload", warn);
    return () => window.removeEventListener("beforeunload", warn);
  }, [dirty]);

  const visible = useMemo(() => {
    const words = q.trim().toLowerCase().split(/\s+/).filter(Boolean);
    return rows.map((r, i) => [r, i] as const).filter(([r]) => !words.length || words.every((w) => r.join(" ").toLowerCase().includes(w)));
  }, [rows, q]);

  const setCell = (ri: number, ci: number, v: string) => setRows((rs) => rs.map((r, i) => (i === ri ? r.map((x, j) => (j === ci ? v : x)) : r)));
  const freshName = (taken: string[]) => { let n = taken.length + 1; while (taken.includes(`Column ${n}`)) n++; return `Column ${n}`; };

  /* ------------------------------------------------------------------ rows and columns, anywhere */
  const insertRow = (at: number) => setRows((rs) => [...rs.slice(0, at), cols.map(() => ""), ...rs.slice(at)]);
  const removeRow = (ri: number) => setRows((rs) => rs.filter((_, j) => j !== ri));
  const insertCol = (at: number) => {
    const nm = freshName(cols);
    setCols((c) => [...c.slice(0, at), nm, ...c.slice(at)]);
    setRows((rs) => rs.map((r) => [...r.slice(0, at), "", ...r.slice(at)]));
    if (at < levels) setLevels((l) => l + 1);
  };
  const removeCol = (ci: number) => {
    const c = cols[ci];
    if (rows.some((r) => r[ci]) && !window.confirm(`Remove the column “${c}” and its values?`)) return;
    setCols((x) => x.filter((_, j) => j !== ci));
    setRows((rs) => rs.map((r) => r.filter((_, j) => j !== ci)));
    setLinks((l) => { const n = { ...l }; delete n[c]; return n; });
    if (ci < levels) setLevels((l) => l - 1);
  };
  const renameCol = (ci: number, v: string) => {
    const old = cols[ci];
    setCols((x) => x.map((y, j) => (j === ci ? v : y)));
    setLinks((l) => { if (!l[old]) return l; const n = { ...l, [v]: l[old] }; delete n[old]; return n; });
  };

  /** A block copied from Excel (tabs and new lines) fills the grid from this cell, growing it as needed. */
  const paste = (e: React.ClipboardEvent, ri: number, ci: number) => {
    const text = e.clipboardData.getData("text/plain");
    if (!/[\t\n]/.test(text.trim())) return;
    e.preventDefault();
    const block = text.replace(/\r/g, "").replace(/\n$/, "").split("\n").map((l) => l.split("\t"));
    const width = Math.max(cols.length, ci + Math.max(...block.map((b) => b.length)));
    setCols((c) => { const n = [...c]; while (n.length < width) n.push(freshName(n)); return n; });
    setRows((rs) => {
      const next = rs.map((r) => [...r, ...Array(width - r.length).fill("")]);
      block.forEach((b, i) => {
        const at = ri + i;
        while (next.length <= at) next.push(Array(width).fill(""));
        b.forEach((v, j) => { next[at][ci + j] = v.trim(); });
      });
      return next;
    });
  };

  /* ------------------------------------------------------------------ import any file */
  const useTable = (t: { columns: string[]; rows: string[][] }, from: string, extra = "") => {
    setCols(t.columns); setRows(t.rows); setLinks((l) => Object.fromEntries(Object.entries(l).filter(([c]) => t.columns.includes(c)))); setLevels(0);
    setNote(`Read ${t.rows.length} row${t.rows.length === 1 ? "" : "s"} from ${from}. ${extra}Check them, then Save.`);
  };
  const importFile = async (f: File) => {
    setErr(""); setNote("");
    if (rows.some((r) => r.some(Boolean)) && !window.confirm(`Replace the ${rows.length} rows in “${name}” with what is in ${f.name}?`)) return;
    try {
      if (TABLE_FILE.test(f.name)) {
        const t = await parseSheet(f);
        if (!t) throw new Error("That file is empty.");
        return useTable(t, f.name);
      }
      if (/\.json$/i.test(f.name)) {
        const t = await parseJsonTable(f);
        if (t) return useTable(t, f.name);
      }
      if (f.size > MAX_FILE) throw new Error(`${f.name} is over 15 MB.`);
      // anything else: Bloomgard AI reads the rows out of it
      setReading(`Bloomgard AI is reading ${f.name}…`);
      const slot = await api<{ path: string; token: string }>("/api/company-data", { json: { action: "slot", filename: f.name, size: f.size } });
      const { error } = await supabase.storage.from("email-files").uploadToSignedUrl(slot.path, slot.token, f, { contentType: f.type || "application/octet-stream" });
      if (error) throw new Error(error.message);
      const t = await api<{ columns: string[]; rows: string[][]; note: string }>("/api/company-data", { json: { action: "table_from_file", path: slot.path, filename: f.name, type: f.type } });
      useTable(t, f.name, t.note ? `${t.note} ` : "");
    } catch (e: any) { setErr(e.message); }
    finally { setReading(""); if (fileRef.current) fileRef.current.value = ""; }
  };

  const download = () => {
    const esc = (v: string) => `"${String(v).replace(FILE_CELL, "$2").replace(/"/g, '""')}"`;
    const csv = [cols.map(esc).join(","), ...rows.map((r) => r.map(esc).join(","))].join("\n");
    const url = URL.createObjectURL(new Blob(["﻿" + csv], { type: "text/csv;charset=utf-8" }));
    const a = document.createElement("a"); a.href = url; a.download = `${name}.csv`; a.click();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
  };

  const save = async () => {
    setBusy(true); setErr(""); setNote("");
    try {
      const r = await api<{ rows: number }>("/api/datasheets", { json: { action: "save", id: sheetId, columns: cols, rows, links, levels } });
      await load(); setNote(`Saved ${r.rows} row${r.rows === 1 ? "" : "s"}.`); onSaved?.();
    } catch (e: any) { setErr(e.message); }
    finally { setBusy(false); }
  };

  const menuAt = (kind: "row" | "col", i: number) => (e: React.MouseEvent) => { e.stopPropagation(); setMenu(menu?.kind === kind && menu.i === i ? null : { kind, i }); };

  return (
    <div className={s.wrap}>
      <div className={s.bar}>
        <div className={s.search}><Search aria-hidden /><input value={q} onChange={(e) => setQ(e.target.value)} placeholder={`Search ${rows.length} rows`} aria-label="Search rows" /></div>
        {canEdit && (
          <>
            <button type="button" className={s.ghost} onClick={() => insertRow(rows.length)}><Plus aria-hidden />Row</button>
            <button type="button" className={s.ghost} onClick={() => insertCol(cols.length)}><Plus aria-hidden />Column</button>
            <button type="button" className={s.ghost} onClick={() => fileRef.current?.click()} disabled={!!reading} title="A spreadsheet, CSV or JSON is read as it is; a PDF, picture or document is read into rows by Bloomgard AI"><Upload aria-hidden />Import file</button>
            <input ref={fileRef} type="file" className="hidden" onChange={(e) => { const f = e.target.files?.[0]; if (f) importFile(f); }} aria-label="Import a file" />
          </>
        )}
        <button type="button" className={s.ghost} onClick={download} disabled={!rows.length}><Download aria-hidden />Download</button>
        <span className={s.grow} />
        {reading && <span className={s.note} role="status"><Loader2 className="w-3.5 h-3.5 inline animate-spin" /> {reading}</span>}
        {note && <span className={s.note} role="status">{note}</span>}
        {err && <span className={s.error} role="alert">{err}</span>}
        {canEdit && dirty && <span className={s.unsaved}>Unsaved changes</span>}
        {canEdit && dirty && <button type="button" className={s.ghost} onClick={load} disabled={busy}>Discard changes</button>}
        {canEdit && <button type="button" className={s.primary} onClick={save} disabled={!dirty || busy}>{busy ? "Saving…" : "Save"}</button>}
      </div>
      {levels > 0 && <p className={s.levels}>The first {levels === 1 ? "column is the parent" : `${levels} columns are parent levels`} (from folders): choosing one in a quote narrows the columns after it.</p>}

      <div className={s.scroll}>
        <table className={s.table} aria-label={name}>
          <thead>
            <tr>
              <th className={s.num} aria-hidden>#</th>
              {cols.map((c, ci) => (
                <th key={ci} className={ci < levels ? s.level : ""}>
                  <span className={s.head}>
                    <input value={c} readOnly={!canEdit} aria-label={`Column ${ci + 1} heading`} onChange={(e) => renameCol(ci, e.target.value)} />
                    {canEdit && <button type="button" aria-label={`Column ${c} options`} onClick={menuAt("col", ci)}><MoreHorizontal /></button>}
                  </span>
                  {links[c] && <span className={s.link} title={`Fills the quote-form field ${links[c]}`}><Link2 aria-hidden />{links[c]}</span>}
                  {menu?.kind === "col" && menu.i === ci && (
                    <div className={s.menu} role="menu" onClick={(e) => e.stopPropagation()}>
                      <button type="button" role="menuitem" onClick={() => { insertCol(ci); setMenu(null); }}>Insert column left</button>
                      <button type="button" role="menuitem" onClick={() => { insertCol(ci + 1); setMenu(null); }}>Insert column right</button>
                      <label className={s.menuField}>Fills field
                        <select value={links[c] || ""} onChange={(e) => { const v = e.target.value; setLinks((l) => { const n = { ...l }; if (v) n[c] = v; else delete n[c]; return n; }); }} aria-label={`Field ${c} fills`}>
                          <option value="">— none —</option>
                          {targets.map((t) => <option key={t} value={t}>{t}</option>)}
                        </select>
                      </label>
                      {cols.length > 1 && <button type="button" role="menuitem" className={s.menuDanger} onClick={() => { removeCol(ci); setMenu(null); }}>Remove column</button>}
                    </div>
                  )}
                </th>
              ))}
              {canEdit && <th className={s.num} aria-hidden />}
            </tr>
          </thead>
          <tbody>
            {visible.slice(0, shown).map(([r, ri]) => (
              <tr key={ri}>
                <td className={s.num}>{ri + 1}</td>
                {cols.map((_, ci) => {
                  const v = r[ci] ?? "";
                  const file = FILE_CELL.exec(v);
                  return (
                    <td key={ci}>
                      {file ? (
                        <button type="button" className={s.fileCell} onClick={() => openCompanyFile(file[1])} title={`Open ${file[2]}`}><Paperclip aria-hidden />{file[2]}</button>
                      ) : (
                        <input value={v} readOnly={!canEdit} aria-label={`Row ${ri + 1}, ${cols[ci]}`} onChange={(e) => setCell(ri, ci, e.target.value)} onPaste={(e) => canEdit && paste(e, ri, ci)} />
                      )}
                    </td>
                  );
                })}
                {canEdit && (
                  <td className={`${s.num} ${s.rowCtl}`}>
                    <button type="button" className={s.rowX} aria-label={`Row ${ri + 1} options`} onClick={menuAt("row", ri)}><MoreHorizontal /></button>
                    {menu?.kind === "row" && menu.i === ri && (
                      <div className={`${s.menu} ${s.menuRow}`} role="menu" onClick={(e) => e.stopPropagation()}>
                        <button type="button" role="menuitem" onClick={() => { insertRow(ri); setMenu(null); }}>Insert row above</button>
                        <button type="button" role="menuitem" onClick={() => { insertRow(ri + 1); setMenu(null); }}>Insert row below</button>
                        <button type="button" role="menuitem" className={s.menuDanger} onClick={() => { removeRow(ri); setMenu(null); }}>Remove row</button>
                      </div>
                    )}
                  </td>
                )}
              </tr>
            ))}
          </tbody>
        </table>
        {!rows.length && <p className={s.empty}>{canEdit ? "No rows yet. Add a row, paste a block from Excel into a cell, or import any file." : "No rows yet."}</p>}
        {visible.length > shown && <button type="button" className={s.more} onClick={() => setShown((n) => n + PAGE)}>Show {Math.min(PAGE, visible.length - shown)} more of {visible.length}</button>}
      </div>
    </div>
  );
}
