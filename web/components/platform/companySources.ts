"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { api } from "@/lib/platform/client";
import { clearOnSessionChange } from "@/lib/platform/sessionCache";

/**
 * Where a quote-form field of type "Company data" takes its suggestions from: one column of a table
 * in Company data. A source is written "manual:<key>" for the Products catalogue, or
 * "<tab>:<column>" for any other table.
 *
 * A field needs no setting when Company data already points at it: a Products key with the field's
 * own key, or a table column linked to it. Then it is a Company data field on its own.
 */
export type Source = { value: string; label: string; folder: string; table: string; column: string; tab: string; linked?: string };
type Sheet = { id: string; name: string; tab_type: string; type: string; folder: string; keys: string[]; links?: Record<string, string>; levels?: number };

const cache: { sheets?: Promise<Sheet[]>; rows: Map<string, Promise<Record<string, string>[]>> } = { rows: new Map() };
clearOnSessionChange(() => { cache.sheets = undefined; cache.rows.clear(); });

export function loadSheets(fresh = false) {
  if (fresh || !cache.sheets) cache.sheets = api<{ sheets: Sheet[] }>("/api/datasheets").then((r) => r.sheets).catch(() => []);
  return cache.sheets;
}
function rowsOf(tab: string) {
  if (!cache.rows.has(tab)) cache.rows.set(tab, api<{ rows: Record<string, string>[] }>(`/api/datasheets?sheet=${encodeURIComponent(tab)}&limit=5000`).then((r) => r.rows).catch(() => []));
  return cache.rows.get(tab)!;
}

export function sourcesOf(sheets: Sheet[]): Source[] {
  const out: Source[] = [];
  for (const sh of sheets) {
    if (sh.type && sh.type !== "table") continue;
    if (sh.tab_type === "auto") continue;
    const where = [sh.folder, sh.name].filter(Boolean).join(" / ");
    for (const k of Array.from(new Set(sh.keys))) {
      out.push({
        value: `${sh.tab_type === "manual" ? "manual" : sh.tab_type}:${k}`, label: `${where} › ${k}`, folder: sh.folder, table: sh.name, column: k, tab: sh.tab_type,
        linked: sh.tab_type === "manual" ? k : sh.links?.[k],
      });
    }
  }
  return out;
}

/** The source a field takes its values from: its own setting, else what Company data already links to it. */
export function sourceFor(f: { name: string; type: string; source?: string }, sources: Source[]): Source | null {
  if (f.source) return sources.find((x) => x.value === f.source) || null;
  if (!["text", "company_data"].includes(f.type)) return null;
  // a column linked to this field in one of the company's own tables wins over the catalogue's same-named key
  return sources.find((x) => x.tab !== "manual" && x.linked === f.name) || sources.find((x) => x.tab === "manual" && x.column === f.name) || null;
}
/** The Products catalogue key a field reads (the catalogue grid matches fields by key). */
export const masterKeyOf = (f: { name: string; source?: string }) => (f.source?.startsWith("manual:") ? f.source.slice(7) : f.name);

/**
 * The quote form's side: for every field with a Company data table source, the suggestions, narrowed
 * by what is already chosen in the same section (a parent level narrows its children), and the row
 * to fill the other linked fields from once a choice leaves one.
 */
export function useCompanyValues(blueprint: Array<{ title: string; fields: Array<{ name: string; type: string; source?: string }> }>) {
  const [sources, setSources] = useState<Source[]>([]);
  const [rows, setRows] = useState<Record<string, Record<string, string>[]>>({});
  const asked = useRef(new Set<string>());

  useEffect(() => { loadSheets().then((sh) => setSources(sourcesOf(sh))); }, []);
  useEffect(() => {
    for (const sec of blueprint) for (const f of sec.fields || []) {
      const src = sourceFor(f, sources);
      if (!src || src.tab === "manual" || asked.current.has(src.tab)) continue;
      asked.current.add(src.tab);
      rowsOf(src.tab).then((r) => setRows((x) => ({ ...x, [src.tab]: r })));
    }
  }, [blueprint, sources]);

  /** Values for one field, given the section's current values (field name → value). */
  const valuesFor = useCallback((sectionFields: Array<{ name: string; type: string; source?: string }>, f: { name: string; type: string; source?: string }, current: (name: string) => any) => {
    const src = sourceFor(f, sources);
    if (!src || src.tab === "manual") return [] as string[];
    const all = rows[src.tab] || [];
    // other fields of this section that read the same table, and what they hold now
    const picks = sectionFields
      .filter((o) => o.name !== f.name)
      .map((o) => ({ o, s: sourceFor(o, sources), v: String(current(o.name) ?? "").trim().toLowerCase() }))
      .filter((x) => x.s && x.s.tab === src.tab && x.v);
    let hits = all.filter((r) => picks.every((p) => String(r[p.s!.column] ?? "").trim().toLowerCase() === p.v));
    if (!hits.length) hits = all;
    return Array.from(new Set(hits.map((r) => String(r[src.column] ?? "").trim()).filter(Boolean))).slice(0, 500);
  }, [sources, rows]);

  /** After a choice: the other fields of the section to fill, when exactly one row matches. */
  const fillFrom = useCallback((sectionFields: Array<{ name: string; type: string; source?: string }>, f: { name: string; type: string; source?: string }, value: string, current: (name: string) => any) => {
    const src = sourceFor(f, sources);
    if (!src || src.tab === "manual") return {} as Record<string, string>;
    const same = sectionFields.map((o) => ({ o, s: sourceFor(o, sources) })).filter((x) => x.s && x.s.tab === src.tab);
    const picks = same.map((x) => ({ ...x, v: x.o.name === f.name ? value : String(current(x.o.name) ?? "") })).filter((x) => x.v.trim());
    const hits = (rows[src.tab] || []).filter((r) => picks.every((p) => String(r[p.s!.column] ?? "").trim().toLowerCase() === p.v.trim().toLowerCase()));
    if (hits.length !== 1) return {};
    const out: Record<string, string> = {};
    for (const x of same) if (x.o.name !== f.name && !String(current(x.o.name) ?? "").trim() && hits[0][x.s!.column]) out[x.o.name] = String(hits[0][x.s!.column]).replace(/^⟦file:[^|]*\|([^⟧]*)⟧$/, "$1");
    return out;
  }, [sources, rows]);

  return { sources, valuesFor, fillFrom };
}
