"use client";

import { api } from "@/lib/platform/client";
import { supabase } from "@/utils/supabaseClient";
import { MAX_FILE, parseSheet, type Picked } from "@/components/platform/companyClient";

/**
 * Files and folders attached in the Home chat: uploaded to the workspace's private storage and
 * recorded as one attachment, so Bloomgard AI can read any of them and act (make a datasheet, keep
 * them in Company data, summarise). What the browser can read cheaply (spreadsheet headings, the
 * start of a text file) goes in the note the AI sees with the message.
 */

export type FileKind = "sheet" | "text" | "office" | "pdf" | "image" | "video" | "audio" | "other";
export type ChatAttachment = {
  upload_id: string;
  name: string;
  /** "folder" for a dropped folder or several files, otherwise the one file's kind. */
  kind: FileKind | "folder";
  size: number;
  count: number;
  /** One spreadsheet: its headings, row count and first rows. */
  columns?: string[];
  rows?: number;
  preview?: string[][];
  /** The start of one text file. */
  excerpt?: string;
  /** A folder: what is in it ("3 spreadsheets, 5 PDFs") and its first paths. */
  parts?: string;
  paths?: string[];
  skipped?: string[];
};

const JUNK = /(^|\/)(\.DS_Store|Thumbs\.db|desktop\.ini|\._[^/]*|~\$[^/]*)$/i;
const SHEET = /\.(xlsx|xlsm|xls|ods|csv|tsv)$/i;
const TEXTISH = /\.(txt|md|json|xml|html?|yml|yaml|log)$/i;
export const MAX_ATTACH = 300;

export function kindOf(name: string, type = ""): FileKind {
  const n = name.toLowerCase();
  if (SHEET.test(n)) return "sheet";
  if (/\.(txt|md|json|xml|html?|yml|yaml|log|rtf)$/.test(n) || type.startsWith("text/")) return "text";
  if (/\.(docx?|pptx?|odt|odp)$/.test(n)) return "office";
  if (/\.pdf$/.test(n) || type === "application/pdf") return "pdf";
  if (/\.(png|jpe?g|gif|webp|bmp|svg|heic)$/.test(n) || type.startsWith("image/")) return "image";
  if (/\.(mp4|mov|webm|mkv|avi|m4v)$/.test(n) || type.startsWith("video/")) return "video";
  if (/\.(mp3|wav|m4a|ogg|aac|flac)$/.test(n) || type.startsWith("audio/")) return "audio";
  return "other";
}

const NOUN: Record<FileKind, [string, string]> = {
  sheet: ["spreadsheet", "spreadsheets"], text: ["text file", "text files"], office: ["document", "documents"], pdf: ["PDF", "PDFs"],
  image: ["picture", "pictures"], video: ["video", "videos"], audio: ["recording", "recordings"], other: ["other file", "other files"],
};
export const fmtSize = (n: number) => (n >= 1024 * 1024 ? `${(n / 1024 / 1024).toFixed(1)} MB` : `${Math.max(1, Math.round(n / 1024))} KB`);
export const LABEL: Record<FileKind | "folder", string> = {
  sheet: "Spreadsheet", text: "Text", office: "Document", pdf: "PDF", image: "Picture", video: "Video", audio: "Audio", other: "File", folder: "Folder",
};

/** Drop junk, too-big and too-many files; say what was left out. */
export function sortOut(picked: Picked[]) {
  const skipped: string[] = [];
  const keep: Picked[] = [];
  for (const p of picked) {
    if (JUNK.test(p.rel) || !p.file.size) continue;
    if (p.file.size > MAX_FILE) { skipped.push(`${p.rel} (over ${MAX_FILE / 1024 / 1024} MB)`); continue; }
    if (keep.length >= MAX_ATTACH) { skipped.push(p.rel); continue; }
    keep.push(p);
  }
  return { keep, skipped };
}

/** The name of what was attached: the dropped folder, the one file, or "N files". */
export function nameOf(picked: Picked[]) {
  const tops = Array.from(new Set(picked.map((p) => (p.rel.includes("/") ? p.rel.split("/")[0] : ""))));
  if (tops.length === 1 && tops[0]) return tops[0];
  if (picked.length === 1) return picked[0].rel.split("/").pop() || picked[0].rel;
  return `${picked.length} files`;
}

/** Upload, read what the browser can, and record the attachment. */
export async function attachToChat(input: Picked[], onProgress?: (done: number, total: number) => void): Promise<ChatAttachment> {
  const { keep: picked, skipped } = sortOut(input);
  if (!picked.length) throw new Error(skipped.length ? `Nothing could be attached: ${skipped.slice(0, 3).join(", ")}.` : "Those files are empty.");
  const name = nameOf(picked);
  const isFolder = picked.length > 1 || picked[0].rel.includes("/");

  // headings of spreadsheets (first 40), the start of small text files
  const tables: Record<string, { columns: string[]; total: number; preview: string[][] }> = {};
  let excerpt = "";
  for (const p of picked.filter((x) => SHEET.test(x.rel)).slice(0, 40)) {
    try { const t = await parseSheet(p.file); if (t) tables[p.rel] = { columns: t.columns, total: t.rows.length, preview: t.rows.slice(0, 5) }; } catch { /* read later by the AI */ }
  }
  if (!isFolder && TEXTISH.test(picked[0].rel) && picked[0].file.size <= 64 * 1024) {
    try { excerpt = (await picked[0].file.text()).slice(0, 1500); } catch { /* read later */ }
  }

  // upload, four at a time
  const uploaded: Record<string, string> = {};
  const failed: string[] = [];
  let done = 0;
  onProgress?.(0, picked.length);
  for (let i = 0; i < picked.length; i += 100) {
    const batch = picked.slice(i, i + 100);
    const { slots } = await api<{ slots: Array<{ key: string; path?: string; token?: string; error?: string }> }>("/api/agent/attachments", {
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
          uploaded[p.rel] = slot.path;
        } catch (e: any) { failed.push(`${p.rel} (${e.message})`); }
        onProgress?.(++done, picked.length);
      }
    };
    await Promise.all([worker(), worker(), worker(), worker()]);
  }
  const ok = picked.filter((p) => uploaded[p.rel]);
  if (!ok.length) throw new Error(`Could not upload: ${failed.slice(0, 3).join(", ")}.`);

  const reg = await api<{ upload_id: string; name: string; count: number }>("/api/agent/attachments", {
    json: {
      action: "register", name,
      items: ok.map((p) => ({ rel: p.rel, path: uploaded[p.rel], size: p.file.size, type: p.file.type, ...(tables[p.rel] ? { table: { columns: tables[p.rel].columns, total: tables[p.rel].total } } : {}) })),
    },
  });

  const size = ok.reduce((a, p) => a + p.file.size, 0);
  const out: ChatAttachment = { upload_id: reg.upload_id, name, kind: "folder", size, count: ok.length, ...((skipped.length || failed.length) ? { skipped: [...skipped, ...failed].slice(0, 20) } : {}) };
  if (!isFolder) {
    const p = ok[0];
    out.kind = kindOf(p.rel, p.file.type);
    const t = tables[p.rel];
    if (t) Object.assign(out, { columns: t.columns, rows: t.total, preview: t.preview });
    if (excerpt) out.excerpt = excerpt;
    return out;
  }
  const counts = new Map<FileKind, number>();
  for (const p of ok) { const k = kindOf(p.rel, p.file.type); counts.set(k, (counts.get(k) || 0) + 1); }
  out.parts = Array.from(counts.entries()).sort((a, b) => b[1] - a[1]).map(([k, n]) => `${n} ${NOUN[k][n === 1 ? 0 : 1]}`).join(", ");
  out.paths = ok.slice(0, 60).map((p) => {
    const t = tables[p.rel];
    return t ? `${p.rel} (${t.total} rows: ${t.columns.slice(0, 8).join(", ")})` : p.rel;
  });
  return out;
}

/** The note the AI sees with the message, one per attachment. */
export function attachmentNote(a: any): string {
  // spreadsheets attached before folders could be (kept in old chats): rows parsed in the browser
  if (!a.kind && Array.isArray(a.columns)) {
    return `\n\n[Attached spreadsheet "${a.name}": upload_id=${a.upload_id}; ${a.rows} rows; columns: ${a.columns.join(", ")}. First rows:\n${(a.preview || []).map((r: string[]) => r.join(" | ")).join("\n")}]`;
  }
  const at = a as ChatAttachment;
  if (at.kind === "folder") {
    return `\n\n[Attached folder "${at.name}": upload_id=${at.upload_id}; ${at.count} file${at.count === 1 ? "" : "s"} (${at.parts}), ${fmtSize(at.size)}. Files:\n${(at.paths || []).join("\n")}${at.count > (at.paths || []).length ? `\n… and ${at.count - (at.paths || []).length} more (read_attachment lists them all)` : ""}${at.skipped?.length ? `\nLeft out: ${at.skipped.join(", ")}` : ""}]`;
  }
  if (at.columns) {
    return `\n\n[Attached spreadsheet "${at.name}": upload_id=${at.upload_id}; ${at.rows} rows; columns: ${at.columns.join(", ")}. First rows:\n${(at.preview || []).map((r) => r.join(" | ")).join("\n")}]`;
  }
  return `\n\n[Attached ${LABEL[at.kind].toLowerCase()} "${at.name}": upload_id=${at.upload_id}; ${fmtSize(at.size)}.${at.excerpt ? ` It begins:\n"""\n${at.excerpt}\n"""` : " Read it with read_attachment."}]`;
}
