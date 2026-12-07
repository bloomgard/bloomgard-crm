"use client";

import { api } from "@/lib/platform/client";
import { supabase } from "@/utils/supabaseClient";

/** A file picked or dropped, with its path inside the folder it came from ("products/Item A/code.txt"). */
export type Picked = { rel: string; file: File };
export type ParsedTable = { columns: string[]; rows: string[][] };

const SHEET = /\.(xlsx|xlsm|xls|ods|csv|tsv)$/i;
const TEXTISH = /\.(txt|md|json|xml|html?|yml|yaml|log)$/i;
export const MAX_FILE = 15 * 1024 * 1024;

/** Files from a folder picker (webkitdirectory) or a plain multi-file picker. */
export const fromInput = (list: FileList | null): Picked[] =>
  Array.from(list || []).map((file) => ({ rel: ((file as any).webkitRelativePath || file.name) as string, file }));

/** Files and whole folders dropped on the page, walked recursively. */
export async function fromDrop(dt: DataTransfer): Promise<Picked[]> {
  const out: Picked[] = [];
  const entries = Array.from(dt.items || []).map((i) => (i as any).webkitGetAsEntry?.()).filter(Boolean);
  if (!entries.length) return fromInput(dt.files);
  const walk = async (entry: any, prefix: string): Promise<void> => {
    if (out.length > 1000) return;
    if (entry.isFile) {
      const file: File = await new Promise((res, rej) => entry.file(res, rej));
      out.push({ rel: `${prefix}${file.name}`, file });
    } else if (entry.isDirectory) {
      const reader = entry.createReader();
      for (;;) {
        const batch: any[] = await new Promise((res, rej) => reader.readEntries(res, rej));
        if (!batch.length) break;
        for (const e of batch) await walk(e, `${prefix}${entry.name}/`);
      }
    }
  };
  for (const e of entries) await walk(e, "");
  return out;
}

/** A spreadsheet's first sheet as a table (the first row with anything in it is the heading). */
export async function parseSheet(file: File): Promise<ParsedTable | null> {
  // @ts-ignore - xlsx ships no types here
  const XLSX: any = await import("xlsx");
  const wb = /\.tsv$/i.test(file.name)
    ? XLSX.read(await file.text(), { type: "string", FS: "\t" })
    : XLSX.read(await file.arrayBuffer(), { type: "array" });
  const aoa: any[][] = XLSX.utils.sheet_to_json(wb.Sheets[wb.SheetNames[0]], { header: 1, blankrows: false, defval: "" });
  const head = aoa.findIndex((r) => r.some((c) => String(c).trim()));
  if (head < 0) return null;
  const columns = aoa[head].map((x, i) => String(x).trim() || `Column ${i + 1}`);
  const rows = aoa.slice(head + 1).map((r) => columns.map((_, i) => String(r[i] ?? "").trim())).filter((r) => r.some(Boolean));
  return { columns, rows };
}

/** A JSON file holding a list of objects, as a table. */
export async function parseJsonTable(file: File): Promise<ParsedTable | null> {
  try {
    const v = JSON.parse(await file.text());
    const list = Array.isArray(v) ? v : Array.isArray(v?.data) ? v.data : null;
    if (!list?.length || typeof list[0] !== "object") return null;
    const columns = Array.from(new Set(list.slice(0, 200).flatMap((o: any) => Object.keys(o || {})))).slice(0, 60) as string[];
    return { columns, rows: list.slice(0, 5000).map((o: any) => columns.map((c) => (o?.[c] == null ? "" : typeof o[c] === "object" ? JSON.stringify(o[c]) : String(o[c])))) };
  } catch { return null; }
}

/** What the server needs to plan a folder upload, and the full tables kept here for the commit. */
export async function manifestOf(picked: Picked[]) {
  const tables: Record<string, ParsedTable> = {};
  const files = [];
  for (const p of picked.slice(0, 600)) {
    const f: any = { path: p.rel, size: p.file.size, type: p.file.type };
    try {
      if (SHEET.test(p.rel) && p.file.size <= MAX_FILE) {
        const t = await parseSheet(p.file);
        if (t) { tables[p.rel] = t; f.table = { columns: t.columns, rows: t.rows.slice(0, 8), total: t.rows.length }; }
      } else if (TEXTISH.test(p.rel) && p.file.size <= 64 * 1024) {
        f.text = (await p.file.text()).slice(0, 4000);
      }
    } catch { /* unreadable: kept as a plain file */ }
    files.push(f);
  }
  return { files, tables };
}

/** Upload files straight to storage (100 slots a request). Calls onProgress after each file. */
export async function uploadAll(picked: Picked[], onProgress?: (done: number, total: number) => void) {
  const uploaded: Record<string, { path: string; size: number; type: string }> = {};
  const failed: string[] = [];
  let done = 0;
  for (let i = 0; i < picked.length; i += 100) {
    const batch = picked.slice(i, i + 100);
    const { slots } = await api<{ slots: Array<{ key: string; path?: string; token?: string; error?: string }> }>("/api/company-data", {
      json: { action: "slots", files: batch.map((p) => ({ key: p.rel, filename: p.rel.split("/").pop(), size: p.file.size })) },
    });
    let next = 0;
    const worker = async () => {
      while (next < batch.length) {
        const p = batch[next++];
        const slot = slots.find((s) => s.key === p.rel);
        try {
          if (!slot?.path || !slot.token) throw new Error(slot?.error || "no upload slot");
          const { error } = await supabase.storage.from("email-files").uploadToSignedUrl(slot.path, slot.token, p.file, { contentType: p.file.type || "application/octet-stream" });
          if (error) throw new Error(error.message);
          uploaded[p.rel] = { path: slot.path, size: p.file.size, type: p.file.type || "application/octet-stream" };
        } catch (e: any) { failed.push(`${p.rel}: ${e.message}`); }
        onProgress?.(++done, picked.length);
      }
    };
    await Promise.all([worker(), worker(), worker(), worker()]);
  }
  return { uploaded, failed };
}

/** A cell that links a kept file: ⟦file:<id>|<name>⟧. */
export const FILE_CELL = /^⟦file:([0-9a-f-]{36})\|([^⟧]*)⟧$/i;
export async function openCompanyFile(id: string, download = false) {
  const w = download ? null : window.open("about:blank", "_blank");
  try {
    const r = await api<{ url: string }>(`/api/company-data?file=${encodeURIComponent(id)}${download ? "&download=1" : ""}`);
    if (w) w.location.href = r.url; else window.location.href = r.url;
  } catch (e: any) { w?.close(); alert(e.message); }
}
