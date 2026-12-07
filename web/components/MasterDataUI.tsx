"use client";

import React, { useEffect, useMemo, useRef, useState } from "react";
import { MasterDataEntry, MasterDataValue, useMasterDataFields } from "@/hooks/useMasterDataFields";
import { autoMapColumns } from "@/lib/fieldMatch";
import { Wand2, X, Save, Trash2, Plus, Upload, Sparkles, ArrowUp, ArrowDown, Loader2, HelpCircle, Columns3, CornerDownRight } from "lucide-react";
import { supabase } from "@/utils/supabaseClient";

type MasterDataUIProps = {
  tenantId: string;
  schemaFields: string[];
};

const API = "/api/master-data";
const post = (action: string, payload: any) =>
  fetch(API, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ action, payload }),
  }).then((r) => r.json());

// A "grid" = one root key plus its descendant keys flattened depth-first into an
// ordered column chain. Each row is a parent -> child value path.
type Grid = { columns: MasterDataEntry[] };
type Cell = { id: string; text: string } | null;

function flattenChain(root: MasterDataEntry): MasterDataEntry[] {
  const cols: MasterDataEntry[] = [];
  let node: MasterDataEntry | undefined = root;
  while (node) {
    cols.push(node);
    node = node.children && node.children.length > 0 ? node.children[0] : undefined;
  }
  return cols;
}

function valuesFor(entry: MasterDataEntry, parentValueId: string | null): MasterDataValue[] {
  return (entry.values || []).filter((v) => (v.parent_value_id ?? null) === parentValueId);
}

// Reconstruct grid rows from the value graph.
function buildRows(columns: MasterDataEntry[]): Cell[][] {
  const expand = (colIdx: number, parentValueId: string | null): Cell[][] => {
    const entry = columns[colIdx];
    const vals = valuesFor(entry, parentValueId);
    if (vals.length === 0) return [];
    const isLast = colIdx === columns.length - 1;
    const rows: Cell[][] = [];
    for (const v of vals) {
      const cell: Cell = { id: v.id, text: v.value_text };
      if (isLast) {
        rows.push([cell]);
        continue;
      }
      const childRows = expand(colIdx + 1, v.id);
      if (childRows.length === 0) {
        rows.push([cell, ...Array(columns.length - colIdx - 1).fill(null)]);
      } else {
        for (const cr of childRows) rows.push([cell, ...cr]);
      }
    }
    return rows;
  };
  return expand(0, null);
}

/* ---- the grid's working copy: flat lists, edited locally, saved as one diff ---------------- */
type FlatEntry = { id: string; key_name: string; parent_id: string | null; ai_description: string | null; tab_type: string; is_auto_extractable: boolean };
type FlatValue = { id: string; entry_id: string; value_text: string; parent_value_id: string | null; is_default: boolean };
type Work = { entries: FlatEntry[]; values: FlatValue[] };
let tmpN = 0;
const tmp = () => `tmp-${Date.now().toString(36)}-${(tmpN++).toString(36)}`;

function flatten(tree: MasterDataEntry[]): Work {
  const entries: FlatEntry[] = [], values: FlatValue[] = [];
  const walk = (e: MasterDataEntry) => {
    entries.push({ id: e.id, key_name: e.key_name, parent_id: e.parent_id ?? null, ai_description: e.ai_description ?? null, tab_type: e.tab_type, is_auto_extractable: !!e.is_auto_extractable });
    for (const v of e.values || []) values.push({ id: v.id, entry_id: e.id, value_text: v.value_text, parent_value_id: v.parent_value_id ?? null, is_default: !!v.is_default });
    (e.children || []).forEach(walk);
  };
  tree.forEach(walk);
  return { entries, values };
}
function nest(w: Work): MasterDataEntry[] {
  const mk = (e: FlatEntry): MasterDataEntry => ({
    ...e, tab_type: e.tab_type as any,
    values: w.values.filter((v) => v.entry_id === e.id).map((v) => ({ id: v.id, value_text: v.value_text, is_default: v.is_default, parent_value_id: v.parent_value_id })),
    children: w.entries.filter((c) => c.parent_id === e.id).map(mk),
  });
  return w.entries.filter((e) => !e.parent_id).map(mk);
}
/** What changed between the loaded copy and the edited one, for the server's saveDiff. */
function diffOf(a: Work, b: Work, tab: string) {
  const aE = new Map(a.entries.map((e) => [e.id, e])), bE = new Map(b.entries.map((e) => [e.id, e]));
  const aV = new Map(a.values.map((v) => [v.id, v])), bV = new Map(b.values.map((v) => [v.id, v]));
  const entries = {
    create: b.entries.filter((e) => !aE.has(e.id)).map((e) => ({ tmp: e.id, key_name: e.key_name, parent: e.parent_id })),
    update: b.entries.filter((e) => aE.has(e.id)).map((e) => {
      const o = aE.get(e.id)!; const u: any = { id: e.id };
      if (o.key_name !== e.key_name) u.key_name = e.key_name;
      if (o.parent_id !== e.parent_id) u.parent = e.parent_id;
      if ((o.ai_description || "") !== (e.ai_description || "")) u.ai_description = e.ai_description;
      return u;
    }).filter((u) => Object.keys(u).length > 1),
    delete: a.entries.filter((e) => !bE.has(e.id) && !(e.parent_id && !bE.has(e.parent_id))).map((e) => e.id),
  };
  const values = {
    create: b.values.filter((v) => !aV.has(v.id)).map((v) => ({ tmp: v.id, entry: v.entry_id, parent: v.parent_value_id, text: v.value_text })),
    update: b.values.filter((v) => aV.has(v.id)).map((v) => {
      const o = aV.get(v.id)!; const u: any = { id: v.id };
      if (o.value_text !== v.value_text) u.text = v.value_text;
      if (o.parent_value_id !== v.parent_value_id) u.parent = v.parent_value_id;
      return u;
    }).filter((u) => Object.keys(u).length > 1),
    // a value whose parent value or key also goes is removed with it
    delete: a.values.filter((v) => !bV.has(v.id) && bE.has(v.entry_id) && !(v.parent_value_id && !bV.has(v.parent_value_id))).map((v) => v.id),
  };
  return { tab_type: tab, entries, values };
}

export default function MasterDataUI({ tenantId, schemaFields, tabType, readOnly: readOnlyProp }: MasterDataUIProps & {
  /** one sheet of Company data (its tab_type); without it the old Manual / Auto-captured tabs show */
  tabType?: string;
  readOnly?: boolean;
}) {
  const [ownTab, setActiveTab] = useState<string>("manual");
  const activeTab = tabType || ownTab;
  const { masterTree: loadedTree, isLoading, refreshTree } = useMasterDataFields(tenantId, activeTab);

  // the grid edits a copy; nothing reaches the server until Save
  const orig = useMemo(() => flatten(loadedTree), [loadedTree]);
  const [work, setWork] = useState<Work>(orig);
  useEffect(() => { setWork(orig); }, [orig]);
  const masterTree = useMemo(() => nest(work), [work]);
  const dirty = useMemo(() => JSON.stringify(orig) !== JSON.stringify(work), [orig, work]);
  const edit = (fn: (w: Work) => Work) => setWork((w) => fn({ entries: [...w.entries], values: [...w.values] }));
  useEffect(() => {
    if (!dirty) return;
    const warn = (e: BeforeUnloadEvent) => { e.preventDefault(); e.returnValue = ""; };
    window.addEventListener("beforeunload", warn);
    return () => window.removeEventListener("beforeunload", warn);
  }, [dirty]);

  const [busy, setBusy] = useState(false);
  const [saveErr, setSaveErr] = useState("");
  const [savedNote, setSavedNote] = useState("");
  const [editing, setEditing] = useState<string | null>(null); // value id
  const [editText, setEditText] = useState("");
  const [draft, setDraft] = useState<Record<string, string>>({}); // cellKey -> pending text
  const [aiFor, setAiFor] = useState<MasterDataEntry | null>(null);
  const [aiText, setAiText] = useState("");
  const [addColFor, setAddColFor] = useState<string | null>(null); // parent entry id, "" = new root
  const [insertCol, setInsertCol] = useState(false);             // the new column goes between addColFor and its child
  const [insertAt, setInsertAt] = useState<{ gi: number; ri: number } | null>(null);
  const [newKey, setNewKey] = useState("");
  type AiCol = { action: string; confidence: number; reason: string; question: string | null; options: string[] };
  type MapRow = { col: number; header: string; keyName: string | null; ai?: AiCol; resolved?: boolean };
  const [importState, setImportState] = useState<null | {
    headers: string[];
    rows: string[][];
    mapping: MapRow[];
    ai: "loading" | "done" | "error";
    summary?: string;
  }>(null);
  const fileRef = useRef<HTMLInputElement>(null);

  const allTargets = useMemo(() => Array.from(new Set([
    ...masterTree.flatMap((root) => flattenChain(root).map((e) => e.key_name)),
    ...schemaFields,
  ])), [masterTree, schemaFields]);

  const grids: Grid[] = useMemo(
    () => masterTree.map((root) => ({ columns: flattenChain(root) })),
    [masterTree]
  );

  const save = async () => {
    setBusy(true); setSaveErr(""); setSavedNote("");
    try {
      const out = await post("saveDiff", { tenant_id: tenantId, ...diffOf(orig, work, activeTab) });
      if (!out?.success) throw new Error(out?.error || "Could not save.");
      await refreshTree();
      setSavedNote("Saved.");
    } catch (e: any) { setSaveErr(e.message); }
    finally { setBusy(false); }
  };
  const discard = () => { setWork(orig); setSaveErr(""); setSavedNote(""); setInsertAt(null); };

  // ---- cell + row changes (local until Save) ---------------------------------
  const addValue = (entryId: string, text: string, parentValueId: string | null) => {
    const t = text.trim();
    if (!t) return;
    edit((w) => {
      if (w.values.some((v) => v.entry_id === entryId && v.parent_value_id === parentValueId && v.value_text === t)) return w;
      w.values.push({ id: tmp(), entry_id: entryId, value_text: t, parent_value_id: parentValueId, is_default: false });
      return w;
    });
    setSavedNote("");
  };

  const saveEdit = (id: string) => {
    const t = editText.trim();
    setEditing(null);
    if (!t) return;
    edit((w) => ({ ...w, values: w.values.map((v) => (v.id === id ? { ...v, value_text: t } : v)) }));
  };

  /** A value and everything below it. */
  const deleteValue = (id: string) => edit((w) => {
    const gone = new Set([id]);
    let grew = true;
    while (grew) { grew = false; for (const v of w.values) if (v.parent_value_id && gone.has(v.parent_value_id) && !gone.has(v.id)) { gone.add(v.id); grew = true; } }
    return { ...w, values: w.values.filter((v) => !gone.has(v.id)) };
  });

  const deleteRow = (row: Cell[]) => {
    // remove the deepest concrete value (its descendants go with it)
    for (let i = row.length - 1; i >= 0; i--) {
      if (row[i]) return deleteValue(row[i]!.id);
    }
  };

  // ---- key / column changes (local until Save) ---------------------------------
  const createKey = () => {
    if (!newKey) return;
    const parent_id = addColFor || null;
    edit((w) => {
      const id = tmp();
      const child = insertCol && parent_id ? w.entries.find((e) => e.parent_id === parent_id) : undefined;
      w.entries.push({ id, key_name: newKey, parent_id, ai_description: null, tab_type: activeTab, is_auto_extractable: false });
      if (child) {
        // a column between two others: the old child now hangs off the new one, and each parent value
        // that had children gets a placeholder in the new column for them to hang off
        w.entries = w.entries.map((e) => (e.id === child.id ? { ...e, parent_id: id } : e));
        const parents = Array.from(new Set(w.values.filter((v) => v.entry_id === child.id).map((v) => v.parent_value_id)));
        for (const pv of parents) {
          const mid = tmp();
          w.values.push({ id: mid, entry_id: id, value_text: "—", parent_value_id: pv, is_default: false });
          w.values = w.values.map((v) => (v.entry_id === child.id && v.parent_value_id === pv ? { ...v, parent_value_id: mid } : v));
        }
      }
      return w;
    });
    setAddColFor(null); setInsertCol(false);
    setNewKey("");
  };
  const deleteKey = (id: string) => {
    if (!confirm("Remove this column and every value under it? It is gone when you Save.")) return;
    edit((w) => {
      const gone = new Set([id]);
      let grew = true;
      while (grew) { grew = false; for (const e of w.entries) if (e.parent_id && gone.has(e.parent_id) && !gone.has(e.id)) { gone.add(e.id); grew = true; } }
      return { entries: w.entries.filter((e) => !gone.has(e.id)), values: w.values.filter((v) => !gone.has(v.entry_id)) };
    });
  };
  const renameKey = (id: string, key_name: string) => {
    setEditing(null);
    if (!key_name.trim()) return;
    edit((w) => ({ ...w, entries: w.entries.map((e) => (e.id === id ? { ...e, key_name: key_name.trim() } : e)) }));
  };
  const saveAi = () => {
    if (!aiFor) return;
    edit((w) => ({ ...w, entries: w.entries.map((e) => (e.id === aiFor.id ? { ...e, ai_description: aiText } : e)) }));
    setAiFor(null);
  };

  // ---- Excel paste + import ---------------------------------------------
  /** Rows into the grid the way the server's bulk import does it: find or make each column and value, left to right. */
  const bulkImport = (columns: { key_name: string }[], rows: string[][]) => edit((w) => {
    const chain: string[] = [];
    let parent: string | null = null;
    for (const c of columns) {
      const k = String(c.key_name || "").trim();
      let e = w.entries.find((x) => x.key_name === k && x.parent_id === parent);
      if (!e) { e = { id: tmp(), key_name: k, parent_id: parent, ai_description: null, tab_type: activeTab, is_auto_extractable: false }; w.entries.push(e); }
      chain.push(e.id); parent = e.id;
    }
    for (const r of rows) {
      let pv: string | null = null;
      for (let i = 0; i < chain.length; i++) {
        const t = String(r[i] ?? "").trim();
        if (!t) break;
        let v = w.values.find((x) => x.entry_id === chain[i] && x.parent_value_id === pv && x.value_text === t);
        if (!v) { v = { id: tmp(), entry_id: chain[i], value_text: t, parent_value_id: pv, is_default: false }; w.values.push(v); }
        pv = v.id;
      }
    }
    return w;
  });

  const handlePaste = (grid: Grid, startCol: number, e: React.ClipboardEvent) => {
    const text = e.clipboardData.getData("text/plain");
    if (!text || !/[\t\n]/.test(text)) return;
    e.preventDefault();
    const matrix = text
      .replace(/\r/g, "")
      .split("\n")
      .filter((l) => l.length > 0)
      .map((l) => l.split("\t"));
    const width = Math.max(...matrix.map((r) => r.length));
    const cols = grid.columns.slice(startCol, startCol + width).map((c) => ({ key_name: c.key_name }));
    if (cols.length === 0) return;
    bulkImport(cols, matrix);
  };

  const parseFile = async (file: File) => {
    // @ts-ignore - xlsx has no bundled types; loaded lazily so the page works without it
    const XLSX: any = await import("xlsx");
    const buf = await file.arrayBuffer();
    const wb = XLSX.read(buf, { type: "array" });
    const sheet = wb.Sheets[wb.SheetNames[0]];
    const aoa: any[][] = XLSX.utils.sheet_to_json(sheet, { header: 1, blankrows: false, defval: "" });
    if (aoa.length < 2) { alert("Sheet needs a header row and at least one data row."); return; }
    const headers = aoa[0].map((h) => String(h ?? "").trim());
    const rows = aoa.slice(1).map((r) => headers.map((_, i) => String(r[i] ?? "").trim()));
    // Instant name-based guess first, then let Bloomgard AI read the values and refine it.
    const quick = autoMapColumns(headers, schemaFields).map((m, i) => ({ col: i, header: m.header, keyName: m.keyName }));
    setImportState({ headers, rows, mapping: quick, ai: "loading" });
    try {
      const { data } = await supabase.auth.getSession();
      const res = await fetch("/api/master-data/ai-map", {
        method: "POST",
        headers: { "Content-Type": "application/json", Authorization: `Bearer ${data.session?.access_token || ""}` },
        body: JSON.stringify({ headers, rows: rows.slice(0, 12), fields: allTargets }),
      });
      const out = await res.json();
      if (!res.ok) throw new Error(out.error || "AI unavailable");
      const byCol = new Map<number, any>((out.columns || []).map((c: any) => [c.column, c]));
      let mapping: MapRow[] = headers.map((h, i) => {
        const c = byCol.get(i);
        if (!c) return quick[i];
        const keyName = c.action === "map" ? c.target : c.action === "new" ? c.new_key : null;
        return { col: i, header: h, keyName, ai: { action: c.action, confidence: c.confidence, reason: c.reason, question: c.question, options: c.options || [] }, resolved: !c.question };
      });
      // the AI's parent -> child order, then everything else
      const order: number[] = out.order || [];
      if (order.length) mapping = [...order.map((i) => mapping.find((m) => m.col === i)!).filter(Boolean), ...mapping.filter((m) => !order.includes(m.col))];
      setImportState((st) => (st ? { ...st, mapping, ai: "done", summary: out.summary } : st));
    } catch {
      setImportState((st) => (st ? { ...st, ai: "error" } : st));
    }
  };

  const setMap = (idx: number, keyName: string | null) => setImportState((st) => {
    if (!st) return st;
    const mapping = [...st.mapping];
    mapping[idx] = { ...mapping[idx], keyName, resolved: true };
    return { ...st, mapping };
  });
  const move = (idx: number, dir: -1 | 1) => setImportState((st) => {
    if (!st) return st;
    const j = idx + dir;
    if (j < 0 || j >= st.mapping.length) return st;
    const mapping = [...st.mapping];
    [mapping[idx], mapping[j]] = [mapping[j], mapping[idx]];
    return { ...st, mapping };
  });

  const confirmImport = () => {
    if (!importState) return;
    const picked = importState.mapping
      .map((m) => ({ ...m, i: m.col }))
      .filter((m) => m.keyName);
    if (picked.length === 0) { alert("Map at least one column to a field."); return; }
    const columns = picked.map((m) => ({ key_name: m.keyName! }));
    const rows = importState.rows.map((r) => picked.map((m) => r[m.i] ?? ""));
    setImportState(null);
    bulkImport(columns, rows);
  };

  const doubts = importState ? importState.mapping.filter((m) => m.ai?.question && !m.resolved).length : 0;

  // ---- render -----------------------------------------------------------
  const readOnly = readOnlyProp ?? activeTab === "auto";

  const renderGrid = (grid: Grid, gi: number) => {
    const rows = buildRows(grid.columns);
    const last = grid.columns[grid.columns.length - 1];
    return (
      <div key={gi} className="mb-8 border border-gray-200 rounded-xl overflow-hidden shadow-sm bg-white inline-block min-w-full">
        <div className="overflow-x-auto">
          <table className="border-collapse text-sm w-full">
            <thead>
              <tr className="bg-gray-50 border-b border-gray-200">
                {grid.columns.map((col) => (
                  <th key={col.id} className="text-left px-3 py-2 font-semibold text-gray-700 border-r border-gray-100 min-w-[180px] group/col">
                    <div className="flex items-center gap-2">
                      {editing === `k-${col.id}` ? (
                        <input
                          autoFocus defaultValue={col.key_name}
                          className="border border-[#436bf9] rounded px-1.5 py-0.5 text-xs font-semibold w-36 outline-none"
                          onBlur={(e) => renameKey(col.id, e.target.value)}
                          onKeyDown={(e) => { if (e.key === "Enter") renameKey(col.id, (e.target as HTMLInputElement).value); if (e.key === "Escape") setEditing(null); }}
                        />
                      ) : (
                        <span className="cursor-pointer hover:text-[#436bf9]" onClick={() => !readOnly && setEditing(`k-${col.id}`)}>
                          {col.key_name}
                        </span>
                      )}
                      <span className="ml-auto flex items-center gap-1 opacity-0 group-hover/col:opacity-100 transition-opacity">
                        <button title="AI knowledge" onClick={() => { setAiFor(col); setAiText(col.ai_description || ""); }} className="text-[#f042d7] hover:scale-110 transition-transform">
                          <Sparkles size={13} />
                        </button>
                        {!readOnly && col.id !== last.id && (
                          <button title="Insert a column after this one" aria-label={`Insert a column after ${col.key_name}`} onClick={() => { setAddColFor(col.id); setInsertCol(true); setNewKey(schemaFields[0] || ""); }} className="text-gray-300 hover:text-[#436bf9]">
                            <Columns3 size={13} />
                          </button>
                        )}
                        {!readOnly && (
                          <button title="Delete column" aria-label={`Delete column ${col.key_name}`} onClick={() => deleteKey(col.id)} className="text-gray-300 hover:text-red-500">
                            <Trash2 size={13} />
                          </button>
                        )}
                      </span>
                    </div>
                  </th>
                ))}
                {!readOnly && (
                  <th className="px-2 py-2 w-10">
                    <button title="Add child column" onClick={() => { setAddColFor(last.id); setNewKey(schemaFields[0] || ""); }} className="w-6 h-6 rounded-md bg-[#436bf9] text-white flex items-center justify-center hover:scale-110 transition-transform">
                      <Plus size={13} />
                    </button>
                  </th>
                )}
              </tr>
            </thead>
            <tbody>
              {rows.map((row, ri) => (
                <React.Fragment key={ri}>
                <tr className="border-b border-gray-100 hover:bg-blue-50/30 group/row">
                  {grid.columns.map((col, ci) => {
                    const cell = row[ci];
                    const parentCell = ci === 0 ? undefined : row[ci - 1];
                    const canFill = ci === 0 || !!parentCell;
                    const ck = `${gi}-${ri}-${ci}`;
                    return (
                      <td key={ci} className="border-r border-gray-100 px-0 py-0 relative group/cell align-middle">
                        {cell ? (
                          editing === cell.id ? (
                            <input
                              autoFocus value={editText}
                              onChange={(e) => setEditText(e.target.value)}
                              onBlur={() => saveEdit(cell.id)}
                              onKeyDown={(e) => { if (e.key === "Enter") saveEdit(cell.id); if (e.key === "Escape") setEditing(null); }}
                              className="w-full px-3 py-2 text-sm outline-none border-2 border-[#436bf9] bg-white"
                            />
                          ) : (
                            <div className="px-3 py-2 flex items-center">
                              <span
                                className={`flex-1 truncate ${readOnly ? "" : "cursor-text"}`}
                                onClick={() => { if (readOnly) return; setEditing(cell.id); setEditText(cell.text); }}
                              >
                                {cell.text}
                              </span>
                              {!readOnly && (
                                <button onClick={() => deleteValue(cell.id)} className="opacity-0 group-hover/cell:opacity-100 text-gray-300 hover:text-red-500 ml-1">
                                  <X size={12} />
                                </button>
                              )}
                            </div>
                          )
                        ) : readOnly ? (
                          <div className="px-3 py-2 text-gray-300">—</div>
                        ) : (
                          <input
                            placeholder={canFill ? "+ add" : ""}
                            disabled={!canFill}
                            value={draft[ck] || ""}
                            onChange={(e) => setDraft({ ...draft, [ck]: e.target.value })}
                            onPaste={(e) => handlePaste(grid, ci, e)}
                            onKeyDown={(e) => {
                              if (e.key === "Enter" && draft[ck]?.trim()) {
                                addValue(col.id, draft[ck], parentCell ? parentCell.id : null);
                                setDraft({ ...draft, [ck]: "" });
                              }
                            }}
                            className="w-full px-3 py-2 text-sm outline-none bg-transparent placeholder-gray-300 focus:bg-white focus:border-2 focus:border-[#436bf9] disabled:cursor-not-allowed"
                          />
                        )}
                      </td>
                    );
                  })}
                  {!readOnly && (
                    <td className="px-2 text-center whitespace-nowrap">
                      <button title="Insert a row below" aria-label={`Insert a row below row ${ri + 1}`} onClick={() => setInsertAt({ gi, ri })} className="opacity-0 group-hover/row:opacity-100 text-gray-300 hover:text-[#436bf9] transition-opacity mr-1.5">
                        <CornerDownRight size={12} />
                      </button>
                      <button title="Delete row" aria-label={`Delete row ${ri + 1}`} onClick={() => deleteRow(row)} className="opacity-0 group-hover/row:opacity-100 text-gray-300 hover:text-red-500 transition-opacity">
                        <Trash2 size={12} />
                      </button>
                    </td>
                  )}
                </tr>
                {insertAt?.gi === gi && insertAt.ri === ri && !readOnly && (() => {
                  // a new row right below: same parents as this one, a new value in the last column
                  const lastCi = grid.columns.length - 1;
                  const parent = lastCi > 0 ? row[lastCi - 1] : null;
                  const ck = `${gi}-ins-${ri}`;
                  return (
                    <tr className="bg-blue-50/40 border-b border-gray-100">
                      {grid.columns.map((col, ci) => (
                        <td key={ci} className="border-r border-gray-100">
                          {ci < lastCi ? (
                            <div className="px-3 py-2 text-gray-400 text-sm truncate">{row[ci]?.text || "—"}</div>
                          ) : (
                            <input
                              autoFocus placeholder={`New ${col.key_name}, then Enter`} value={draft[ck] || ""}
                              aria-label={`New ${col.key_name} below row ${ri + 1}`}
                              onChange={(e) => setDraft({ ...draft, [ck]: e.target.value })}
                              onKeyDown={(e) => {
                                if (e.key === "Escape") setInsertAt(null);
                                if (e.key === "Enter" && draft[ck]?.trim()) { addValue(col.id, draft[ck], parent ? parent.id : null); setDraft({ ...draft, [ck]: "" }); setInsertAt(null); }
                              }}
                              className="w-full px-3 py-2 text-sm outline-none bg-white border-2 border-[#436bf9]"
                            />
                          )}
                        </td>
                      ))}
                      <td className="px-2 text-center"><button aria-label="Cancel the new row" onClick={() => setInsertAt(null)} className="text-gray-400 hover:text-gray-700"><X size={12} /></button></td>
                    </tr>
                  );
                })()}
                </React.Fragment>
              ))}
              {/* new-row: type in first column to append */}
              {!readOnly && (
                <tr className="bg-gray-50/60">
                  {grid.columns.map((col, ci) => {
                    const ck = `${gi}-new-${ci}`;
                    return (
                      <td key={ci} className="border-r border-gray-100">
                        {ci === 0 ? (
                          <input
                            placeholder="+ new row"
                            value={draft[ck] || ""}
                            onChange={(e) => setDraft({ ...draft, [ck]: e.target.value })}
                            onPaste={(e) => handlePaste(grid, 0, e)}
                            onKeyDown={(e) => {
                              if (e.key === "Enter" && draft[ck]?.trim()) {
                                addValue(col.id, draft[ck], null);
                                setDraft({ ...draft, [ck]: "" });
                              }
                            }}
                            className="w-full px-3 py-2 text-sm outline-none bg-transparent placeholder-gray-400 focus:bg-white"
                          />
                        ) : (
                          <div className="px-3 py-2 text-gray-200 text-xs">↳ fill after saving row</div>
                        )}
                      </td>
                    );
                  })}
                  <td />
                </tr>
              )}
            </tbody>
          </table>
        </div>
      </div>
    );
  };

  return (
    <div className="bg-white border border-gray-200 rounded-2xl shadow-sm overflow-hidden flex flex-col h-[800px]">
      {/* Tabs + toolbar */}
      <div className="flex items-center border-b border-gray-200 bg-gray-50 px-4 pt-3 gap-2">
        {!tabType && (["manual", "auto"] as const).map((t) => (
          <button
            key={t}
            onClick={() => setActiveTab(t)}
            className={`px-5 py-2.5 text-sm font-semibold border-b-2 rounded-t-lg transition-colors flex items-center gap-2 ${activeTab === t ? "border-[#436bf9] text-[#436bf9] bg-white" : "border-transparent text-gray-500 hover:text-gray-700"}`}
          >
            {t === "auto" && <Wand2 size={14} />}
            {t === "manual" ? "Manual Data" : "Auto-Captured"}
          </button>
        ))}
        <div className="ml-auto flex items-center gap-2 pb-2">
          {saveErr && <span className="text-xs text-red-600" role="alert">{saveErr}</span>}
          {savedNote && !dirty && <span className="text-xs text-green-700" role="status">{savedNote}</span>}
          {!readOnly && dirty && <span className="text-xs font-semibold text-[var(--sindoor)]">Unsaved changes</span>}
          {!readOnly && dirty && (
            <button onClick={discard} disabled={busy} className="text-xs font-semibold text-gray-600 border border-gray-200 rounded-lg px-3 py-1.5 hover:bg-gray-100">Discard changes</button>
          )}
          {!readOnly && (
            <button onClick={save} disabled={!dirty || busy} data-testid="catalogue-save" className="text-xs font-semibold text-white bg-gray-900 rounded-lg px-4 py-1.5 disabled:opacity-40 flex items-center gap-1.5">
              {busy ? <Loader2 size={13} className="animate-spin" /> : <Save size={13} />}{busy ? "Saving…" : "Save"}
            </button>
          )}
          {!readOnly && (
            <>
              <button
                onClick={() => { setAddColFor(""); setNewKey(schemaFields[0] || ""); }}
                className="text-xs font-semibold text-gray-600 border border-gray-200 rounded-lg px-3 py-1.5 hover:bg-gray-100 flex items-center gap-1.5"
              >
                <Plus size={13} /> New Key
              </button>
              <button
                onClick={() => fileRef.current?.click()}
                className="text-xs font-semibold text-white bg-[#436bf9] rounded-lg px-3 py-1.5 hover:bg-blue-700 flex items-center gap-1.5"
              >
                <Upload size={13} /> Import Excel
              </button>
              <input
                ref={fileRef} type="file" accept=".xlsx,.xls,.csv" className="hidden" aria-label="Import Excel into Products"
                onChange={(e) => { const f = e.target.files?.[0]; if (f) parseFile(f); e.target.value = ""; }}
              />
            </>
          )}
        </div>
      </div>

      <div className="p-6 flex-1 overflow-auto bg-[#fafafa]">
        {isLoading ? (
          <div className="text-gray-400 text-center mt-20 font-medium">Loading…</div>
        ) : grids.length === 0 ? (
          <div className="flex flex-col items-center justify-center h-full text-gray-400 gap-3">
            <p className="font-medium">No columns yet.</p>
            {!readOnly && (
              <button onClick={() => { setAddColFor(""); setNewKey(schemaFields[0] || ""); }} className="text-sm font-semibold text-[#436bf9] flex items-center gap-1.5">
                <Plus size={16} /> Add your first key
              </button>
            )}
          </div>
        ) : (
          <>
            <p className="text-xs text-gray-500 mb-4">
              Each table is a key and its child keys. A row is a parent → child path — fill left to right.
              Paste straight from Excel into any cell, or use <strong>Import Excel</strong> for a whole sheet. Changes stay here until you press <strong>Save</strong>.
            </p>
            {grids.map(renderGrid)}
          </>
        )}
      </div>

      {/* New key modal */}
      {addColFor !== null && (
        <div className="fixed inset-0 bg-gray-900/40 backdrop-blur-sm z-50 flex items-center justify-center p-4">
          <div className="bg-white rounded-2xl max-w-md w-full shadow-2xl overflow-hidden">
            <div className="p-5 border-b border-gray-100 flex justify-between items-center">
              <h3 className="font-bold text-lg text-gray-900">{insertCol ? "Insert a column here" : addColFor ? "Add Child Column" : "Add New Key"}</h3>
              <button onClick={() => { setAddColFor(null); setInsertCol(false); }} className="text-gray-400 hover:text-gray-900 p-1"><X size={18} /></button>
            </div>
            <div className="p-5 bg-gray-50">
              {schemaFields.length === 0 ? (
                <div className="p-4 bg-orange-50 text-orange-700 text-sm rounded-xl border border-orange-200">
                  No schema fields found. Configure your Quote blueprint first.
                </div>
              ) : (
                <select
                  value={newKey}
                  onChange={(e) => setNewKey(e.target.value)}
                  className="w-full bg-white border border-gray-200 px-4 py-3 rounded-xl text-sm font-medium outline-none focus:border-[#436bf9] mb-5"
                >
                  <option value="" disabled>Select a field…</option>
                  {schemaFields.map((f) => <option key={f} value={f}>{f}</option>)}
                </select>
              )}
              <div className="flex justify-end gap-3">
                <button onClick={() => setAddColFor(null)} className="px-4 py-2 text-sm font-semibold text-gray-600 hover:bg-gray-200 rounded-xl">Cancel</button>
                <button onClick={createKey} disabled={!newKey} className="bg-[#436bf9] text-white px-5 py-2 rounded-xl text-sm font-bold hover:bg-blue-700 disabled:opacity-50">Create</button>
              </div>
            </div>
          </div>
        </div>
      )}

      {/* Import mapping modal */}
      {importState && (
        <div className="fixed inset-0 bg-gray-900/40 backdrop-blur-sm z-50 flex items-center justify-center p-4">
          <div className="bg-white rounded-2xl max-w-2xl w-full shadow-2xl overflow-hidden flex flex-col max-h-[85vh]">
            <div className="p-5 border-b border-gray-100 flex justify-between items-center">
              <div>
                <h3 className="font-bold text-lg text-gray-900">Map Columns</h3>
                <p className="text-xs text-gray-500 mt-0.5">{importState.rows.length} rows · match each sheet column to a field key. Column order sets the parent → child hierarchy.</p>
              </div>
              <button onClick={() => setImportState(null)} className="text-gray-400 hover:text-gray-900 p-1"><X size={18} /></button>
            </div>
            <div className="p-5 overflow-auto flex-1 space-y-2">
              <div className={`md-ai ${importState.ai === "error" ? "md-ai--err" : ""}`}>
                {importState.ai === "loading" && <><Loader2 size={14} className="animate-spin" /> Bloomgard AI is reading your sheet and matching columns…</>}
                {importState.ai === "done" && <><Sparkles size={14} /> {importState.summary || "Bloomgard AI matched the columns below."} {doubts > 0 ? <b className="ml-1">{doubts} question{doubts === 1 ? "" : "s"} for you.</b> : null}</>}
                {importState.ai === "error" && <>AI matching is unavailable right now; columns were matched by name. Check them before importing.</>}
              </div>
              {importState.mapping.map((m, i) => {
                const unsure = !!m.ai?.question && !m.resolved;
                const isNew = !!m.keyName && !allTargets.includes(m.keyName);
                return (
                  <div key={m.col} className={`rounded-xl px-3 py-2 ${unsure ? "bg-amber-50 border border-amber-200" : "bg-gray-50"}`} data-col={m.header}>
                    <div className="flex items-center gap-3">
                      <div className="flex flex-col">
                        <button type="button" onClick={() => move(i, -1)} className="text-gray-400 hover:text-gray-900" aria-label="Move up"><ArrowUp size={12} /></button>
                        <button type="button" onClick={() => move(i, 1)} className="text-gray-400 hover:text-gray-900" aria-label="Move down"><ArrowDown size={12} /></button>
                      </div>
                      <span className="text-sm font-mono text-gray-700 w-36 truncate" title={m.header}>{m.header || <em className="text-gray-400">col {m.col + 1}</em>}</span>
                      <span className="text-gray-300">→</span>
                      <select value={m.keyName || ""} onChange={(e) => setMap(i, e.target.value || null)} aria-label={`Field for ${m.header}`}
                        className="flex-1 min-w-0 bg-white border border-gray-200 rounded-lg px-3 py-2 text-sm outline-none focus:border-[#436bf9]">
                        <option value="">— ignore —</option>
                        {allTargets.map((f) => <option key={f} value={f}>{f}</option>)}
                        {isNew && <option value={m.keyName!}>New field: {m.keyName}</option>}
                      </select>
                      {m.ai && !unsure && <span className={`md-conf ${m.ai.confidence >= 0.85 ? "md-conf--hi" : ""}`} title={m.ai.reason}>AI {Math.round(m.ai.confidence * 100)}%</span>}
                      <span className="text-[10px] text-gray-400 w-24 truncate" title={importState.rows[0]?.[m.col]}>e.g. {importState.rows[0]?.[m.col] || "—"}</span>
                    </div>
                    {unsure && (
                      <div className="mt-2 ml-8 text-xs text-amber-900">
                        <p className="flex items-center gap-1.5"><HelpCircle size={13} />{m.ai!.question}</p>
                        <div className="flex flex-wrap gap-1.5 mt-1.5">
                          {m.ai!.options.map((o) => (
                            <button key={o} type="button" onClick={() => setMap(i, o === "ignore" ? null : o.replace(/^new:/, ""))} className="md-choice">
                              {o === "ignore" ? "Ignore this column" : o.startsWith("new:") ? `New field “${o.slice(4)}”` : o}
                            </button>
                          ))}
                        </div>
                      </div>
                    )}
                  </div>
                );
              })}
              <p className="text-[11px] text-gray-500 pt-1">Order matters: the first imported column is the parent, the next its child, and so on (e.g. code → name → unit → rate).</p>
            </div>
            <div className="p-5 border-t border-gray-100 flex justify-end gap-3 bg-white">
              <button onClick={() => setImportState(null)} className="px-4 py-2 text-sm font-semibold text-gray-600 hover:bg-gray-100 rounded-xl">Cancel</button>
              <button onClick={confirmImport} disabled={doubts > 0 || importState.ai === "loading"} title={doubts > 0 ? "Answer the questions above first" : ""} className="bg-[#436bf9] text-white px-5 py-2 rounded-xl text-sm font-bold hover:bg-blue-700 flex items-center gap-2 disabled:opacity-50">
                <Upload size={14} /> {doubts > 0 ? `Answer ${doubts} question${doubts === 1 ? "" : "s"} to import` : "Import"}
              </button>
            </div>
          </div>
        </div>
      )}

      {/* AI drawer */}
      {aiFor && (
        <>
          <div className="absolute inset-0 bg-gray-900/20 z-10" onClick={() => setAiFor(null)} />
          <div className="absolute inset-y-0 right-0 w-[400px] bg-white border-l border-gray-200 shadow-2xl z-20 flex flex-col">
            <div className="flex items-center justify-between p-5 border-b border-gray-100">
              <h3 className="font-bold text-gray-900 flex items-center gap-2"><Wand2 size={16} className="text-[#f042d7]" /> AI Knowledge</h3>
              <button onClick={() => setAiFor(null)} className="text-gray-400 hover:text-gray-700 p-1"><X size={18} /></button>
            </div>
            <div className="p-5 flex-1 flex flex-col bg-gray-50">
              <p className="text-sm text-gray-600 mb-3">How should the AI understand <strong>"{aiFor.key_name}"</strong>?</p>
              <textarea
                readOnly={readOnly}
                className="w-full flex-1 border border-gray-200 rounded-xl p-3 text-sm outline-none focus:border-[#f042d7] resize-none bg-white"
                placeholder="e.g. 'Use this key to classify…'"
                value={aiText}
                onChange={(e) => setAiText(e.target.value)}
              />
            </div>
            <div className="p-4 border-t border-gray-100 flex justify-end gap-3">
              <button onClick={() => setAiFor(null)} className="px-4 py-2 text-sm font-semibold text-gray-600 hover:bg-gray-100 rounded-xl">Cancel</button>
              {!readOnly && <button onClick={saveAi} className="px-5 py-2 text-sm font-bold text-white bg-[#f042d7] hover:bg-pink-600 rounded-xl flex items-center gap-2"><Save size={14} /> Done</button>}
            </div>
          </div>
        </>
      )}
    </div>
  );
}
