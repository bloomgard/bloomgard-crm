"use client";

import { useEffect, useMemo, useRef, useState } from "react";
import { Plus, X, Upload, Download, Search } from "lucide-react";
import { api } from "@/lib/platform/client";
import s from "./SheetTable.module.css";

const PAGE = 200;

/**
 * One of the company's own datasheets as a spreadsheet: edit any cell or heading, add or remove rows
 * and columns, paste a block straight from Excel, import a whole file, download it as CSV, then
 * Save. Nothing changes until Save.
 */
export default function SheetTable({ sheetId, name, canEdit, onSaved }: { sheetId: string; name: string; canEdit: boolean; onSaved?: () => void }) {
  const [cols, setCols] = useState<string[]>([]);
  const [rows, setRows] = useState<string[][]>([]);
  const [saved, setSaved] = useState("");
  const [q, setQ] = useState("");
  const [shown, setShown] = useState(PAGE);
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState("");
  const [note, setNote] = useState("");
  const fileRef = useRef<HTMLInputElement>(null);

  const load = async () => {
    try {
      const r = await api<{ columns: string[]; rows: Record<string, string>[] }>(`/api/datasheets?sheet=${encodeURIComponent(sheetId)}&limit=5000`);
      const c = r.columns.length ? r.columns : ["Column 1"];
      const body = r.rows.map((o) => c.map((k) => o[k] ?? ""));
      setCols(c); setRows(body); setSaved(JSON.stringify([c, body])); setErr("");
    } catch (e: any) { setErr(e.message); }
  };
  useEffect(() => { load(); }, [sheetId]); // eslint-disable-line react-hooks/exhaustive-deps

  const dirty = saved !== JSON.stringify([cols, rows]);
  const visible = useMemo(() => {
    const words = q.trim().toLowerCase().split(/\s+/).filter(Boolean);
    return rows.map((r, i) => [r, i] as const).filter(([r]) => !words.length || words.every((w) => r.join(" ").toLowerCase().includes(w)));
  }, [rows, q]);

  const setCell = (ri: number, ci: number, v: string) => setRows((rs) => rs.map((r, i) => (i === ri ? r.map((x, j) => (j === ci ? v : x)) : r)));
  /** A block copied from Excel (tabs and new lines) fills the grid from this cell, growing it as needed. */
  const paste = (e: React.ClipboardEvent, ri: number, ci: number) => {
    const text = e.clipboardData.getData("text/plain");
    if (!/[\t\n]/.test(text.trim())) return;
    e.preventDefault();
    const block = text.replace(/\r/g, "").replace(/\n$/, "").split("\n").map((l) => l.split("\t"));
    const width = Math.max(cols.length, ci + Math.max(...block.map((b) => b.length)));
    setCols((c) => [...c, ...Array.from({ length: width - c.length }, (_, i) => `Column ${c.length + i + 1}`)]);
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

  const importFile = async (f: File) => {
    if (rows.some((r) => r.some(Boolean)) && !window.confirm(`Replace the ${rows.length} rows in “${name}” with ${f.name}?`)) return;
    try {
      const XLSX: any = await import("xlsx");
      const wb = XLSX.read(await f.arrayBuffer(), { type: "array" });
      const aoa: any[][] = XLSX.utils.sheet_to_json(wb.Sheets[wb.SheetNames[0]], { header: 1, blankrows: false, defval: "" });
      const head = aoa.findIndex((r) => r.some((c) => String(c).trim()));
      if (head < 0) throw new Error("That file is empty.");
      const c = aoa[head].map((x, i) => String(x).trim() || `Column ${i + 1}`);
      setCols(c);
      setRows(aoa.slice(head + 1).map((r) => c.map((_, i) => String(r[i] ?? "").trim())).filter((r) => r.some(Boolean)));
      setNote(`Read ${f.name}. Check it, then Save.`);
    } catch (e: any) { setErr(e.message); }
    finally { if (fileRef.current) fileRef.current.value = ""; }
  };

  const download = () => {
    const esc = (v: string) => `"${String(v).replace(/"/g, '""')}"`;
    const csv = [cols.map(esc).join(","), ...rows.map((r) => r.map(esc).join(","))].join("\n");
    const url = URL.createObjectURL(new Blob(["﻿" + csv], { type: "text/csv;charset=utf-8" }));
    const a = document.createElement("a"); a.href = url; a.download = `${name}.csv`; a.click();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
  };

  const save = async () => {
    setBusy(true); setErr(""); setNote("");
    try {
      const r = await api<{ rows: number }>("/api/datasheets", { json: { action: "save", id: sheetId, columns: cols, rows } });
      await load(); setNote(`Saved ${r.rows} row${r.rows === 1 ? "" : "s"}.`); onSaved?.();
    } catch (e: any) { setErr(e.message); }
    finally { setBusy(false); }
  };

  return (
    <div className={s.wrap}>
      <div className={s.bar}>
        <div className={s.search}><Search aria-hidden /><input value={q} onChange={(e) => setQ(e.target.value)} placeholder={`Search ${rows.length} rows`} aria-label="Search rows" /></div>
        {canEdit && (
          <>
            <button type="button" className={s.ghost} onClick={() => setRows((r) => [...r, cols.map(() => "")])}><Plus aria-hidden />Row</button>
            <button type="button" className={s.ghost} onClick={() => { setCols((c) => [...c, `Column ${c.length + 1}`]); setRows((r) => r.map((x) => [...x, ""])); }}><Plus aria-hidden />Column</button>
            <button type="button" className={s.ghost} onClick={() => fileRef.current?.click()}><Upload aria-hidden />Import Excel or CSV</button>
            <input ref={fileRef} type="file" accept=".xlsx,.xls,.csv" className="hidden" onChange={(e) => { const f = e.target.files?.[0]; if (f) importFile(f); }} aria-label="Import a file" />
          </>
        )}
        <button type="button" className={s.ghost} onClick={download} disabled={!rows.length}><Download aria-hidden />Download</button>
        <span className={s.grow} />
        {note && <span className={s.note} role="status">{note}</span>}
        {err && <span className={s.error} role="alert">{err}</span>}
        {canEdit && dirty && <button type="button" className={s.ghost} onClick={load} disabled={busy}>Discard changes</button>}
        {canEdit && <button type="button" className={s.primary} onClick={save} disabled={!dirty || busy}>{busy ? "Saving…" : "Save"}</button>}
      </div>

      <div className={s.scroll}>
        <table className={s.table} aria-label={name}>
          <thead>
            <tr>
              <th className={s.num} aria-hidden>#</th>
              {cols.map((c, ci) => (
                <th key={ci}>
                  <span className={s.head}>
                    <input value={c} readOnly={!canEdit} aria-label={`Column ${ci + 1} heading`} onChange={(e) => setCols((x) => x.map((y, j) => (j === ci ? e.target.value : y)))} />
                    {canEdit && cols.length > 1 && (
                      <button type="button" aria-label={`Remove column ${c}`} onClick={() => { if (!rows.some((r) => r[ci]) || window.confirm(`Remove the column “${c}” and its values?`)) { setCols((x) => x.filter((_, j) => j !== ci)); setRows((rs) => rs.map((r) => r.filter((_, j) => j !== ci))); } }}><X /></button>
                    )}
                  </span>
                </th>
              ))}
              {canEdit && <th className={s.num} aria-hidden />}
            </tr>
          </thead>
          <tbody>
            {visible.slice(0, shown).map(([r, ri]) => (
              <tr key={ri}>
                <td className={s.num}>{ri + 1}</td>
                {cols.map((_, ci) => (
                  <td key={ci}><input value={r[ci] ?? ""} readOnly={!canEdit} aria-label={`Row ${ri + 1}, ${cols[ci]}`} onChange={(e) => setCell(ri, ci, e.target.value)} onPaste={(e) => canEdit && paste(e, ri, ci)} /></td>
                ))}
                {canEdit && <td className={s.num}><button type="button" className={s.rowX} aria-label={`Remove row ${ri + 1}`} onClick={() => setRows((rs) => rs.filter((_, j) => j !== ri))}><X /></button></td>}
              </tr>
            ))}
          </tbody>
        </table>
        {!rows.length && <p className={s.empty}>{canEdit ? "No rows yet. Add a row, paste a block from Excel into a cell, or import a file." : "No rows yet."}</p>}
        {visible.length > shown && <button type="button" className={s.more} onClick={() => setShown((n) => n + PAGE)}>Show {Math.min(PAGE, visible.length - shown)} more of {visible.length}</button>}
      </div>
    </div>
  );
}
