"use client";

import React, { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  Plus, Trash2, Sparkles, Database, Lock, Folder, FolderOpen, FileText, Image as ImageIcon, Film, Music, ChevronRight,
  Upload, FolderUp, Table2, HelpCircle, Download, ExternalLink, Loader2,
} from "lucide-react";
import MasterDataUI from "@/components/MasterDataUI";
import SheetTable from "./SheetTable";
import CompanyImport from "./CompanyImport";
import AiQuestions from "./AiQuestions";
import { api } from "@/lib/platform/client";
import { fromDrop, fromInput, type Picked } from "./companyClient";
import s from "./CompanyData.module.css";

type Item = {
  id: string; name: string; tab_type: string; type: "table" | "file" | "folder"; folder: string; builtin: boolean; read_only: boolean; owner?: "ai" | null;
  description?: string; use_when?: string; ai_access: boolean; rows: number; keys: string[]; has_text: boolean;
  file?: { filename: string; content_type: string; size: number }; links?: Record<string, string>; levels?: number;
};
const AUTO = "Auto-captured";
const pathOf = (i: { folder: string; name: string }) => (i.folder ? `${i.folder}/${i.name}` : i.name);
const parentOf = (p: string) => p.split("/").slice(0, -1).join("/");
const leaf = (p: string) => p.split("/").pop() || p;
const size = (n = 0) => (n < 1024 ? `${n} B` : n < 1048576 ? `${Math.round(n / 1024)} KB` : `${(n / 1048576).toFixed(1)} MB`);
const fileIcon = (i: Item) => {
  const t = `${i.file?.content_type || ""} ${i.name}`.toLowerCase();
  if (/image\/|\.(png|jpe?g|gif|webp|svg)/.test(t)) return ImageIcon;
  if (/video\/|\.(mp4|mov|webm)/.test(t)) return Film;
  if (/audio\/|\.(mp3|wav|m4a)/.test(t)) return Music;
  return FileText;
};

/**
 * Settings → Company data: a tree of folders holding the Products catalogue, the company's own
 * tables and any files (PDFs, pictures, documents, video). Upload whole folders and Bloomgard AI
 * connects them into tables, parent before child, and asks what it is unsure of. The Auto-captured
 * folder is the AI's own: what it has learned about the workspace, and its questions.
 * Managers and admins change it; everyone else reads it. Nothing saves until Save.
 */
export default function CompanyData({ tenantId, schemaFields }: { tenantId: string; schemaFields: string[] }) {
  const [items, setItems] = useState<Item[]>([]);
  const [canEdit, setCanEdit] = useState(false);
  const [sel, setSel] = useState<string>("manual");          // an item id, 'manual', 'folder:<path>' or 'questions'
  const [openDirs, setOpenDirs] = useState<Record<string, boolean>>({});
  const [form, setForm] = useState({ name: "", description: "", use_when: "", ai_access: true, folder: "" });
  const [busy, setBusy] = useState("");
  const [err, setErr] = useState("");
  const [note, setNote] = useState("");
  const [picked, setPicked] = useState<Picked[] | null>(null);
  const [dragging, setDragging] = useState(false);
  const [openQs, setOpenQs] = useState(0);
  const filesRef = useRef<HTMLInputElement>(null);
  const dirRef = useRef<HTMLInputElement>(null);

  const load = useCallback(async (select?: string) => {
    try {
      const r = await api<{ sheets: Item[]; can_edit: boolean }>("/api/datasheets");
      setItems(r.sheets); setCanEdit(r.can_edit);
      if (select) setSel(select);
    } catch (e: any) { setErr(e.message); }
  }, []);
  useEffect(() => { load(); }, [load]);
  useEffect(() => { api<{ questions: any[] }>("/api/ai-questions").then((r) => setOpenQs(r.questions.length)).catch(() => {}); }, []);
  // the folder upload picker needs a non-standard attribute
  useEffect(() => { dirRef.current?.setAttribute("webkitdirectory", ""); dirRef.current?.setAttribute("directory", ""); }, [canEdit]);

  /* ------------------------------------------------------------------ the tree */
  const folders = useMemo(() => {
    const all = new Set<string>([AUTO]);
    for (const i of items) {
      const parts = (i.type === "folder" ? pathOf(i) : i.folder).split("/").filter(Boolean);
      for (let k = 1; k <= parts.length; k++) all.add(parts.slice(0, k).join("/"));
    }
    return [...all].sort((a, b) => a.localeCompare(b));
  }, [items]);
  const folderRec = (p: string) => items.find((i) => i.type === "folder" && pathOf(i) === p);
  const childItems = (p: string) => items.filter((i) => i.type !== "folder" && i.folder === p).sort((a, b) => Number(b.builtin) - Number(a.builtin) || a.name.localeCompare(b.name));

  const selected = sel.startsWith("folder:") ? null : items.find((i) => i.id === sel || (i.builtin && i.tab_type === sel)) || null;
  const selFolder = sel.startsWith("folder:") ? sel.slice(7) : null;
  const selFolderRec = selFolder != null ? folderRec(selFolder) : null;
  const metaOf = selected || selFolderRec || null;
  const here = selFolder != null ? selFolder : selected ? selected.folder : "";       // where new things go
  const inAuto = here === AUTO || here.startsWith(`${AUTO}/`);
  const under = inAuto ? "" : here;

  useEffect(() => {
    if (metaOf) setForm({ name: metaOf.name, description: metaOf.description || "", use_when: metaOf.use_when || "", ai_access: metaOf.ai_access, folder: metaOf.folder });
    setNote(""); setErr("");
  }, [metaOf?.id]); // eslint-disable-line react-hooks/exhaustive-deps
  // open the folders on the way to what is selected
  useEffect(() => {
    const p = selFolder ?? selected?.folder ?? "";
    if (!p) return;
    setOpenDirs((o) => { const n = { ...o }; const parts = p.split("/"); for (let k = 1; k <= parts.length; k++) n[parts.slice(0, k).join("/")] = true; return n; });
  }, [sel]); // eslint-disable-line react-hooks/exhaustive-deps

  /* ------------------------------------------------------------------ changes */
  const create = async (type: "table" | "folder") => {
    const name = window.prompt(type === "folder" ? `Name the new folder${under ? ` (in ${under})` : ""}:` : `Name the new table${under ? ` (in ${under})` : ""}, for example “Pipe price list”:`);
    if (!name?.trim()) return;
    setBusy("create"); setErr("");
    try {
      const r = await api<{ id: string; tab_type: string }>("/api/datasheets", { json: { action: "create", type, name, folder: under } });
      await load(type === "folder" ? `folder:${[under, name.trim()].filter(Boolean).join("/")}` : r.id);
    } catch (e: any) { setErr(e.message); } finally { setBusy(""); }
  };
  const save = async () => {
    if (!metaOf) return;
    setBusy("save"); setErr(""); setNote("");
    try {
      await api("/api/datasheets", { json: { action: "update", id: metaOf.id, ...form } });
      const movedFolder = metaOf.type === "folder" ? `folder:${[form.folder, form.name.trim()].filter(Boolean).join("/")}` : undefined;
      await load(movedFolder); setNote("Saved.");
    } catch (e: any) { setErr(e.message); } finally { setBusy(""); }
  };
  const remove = async () => {
    if (!metaOf) return;
    const inside = metaOf.type === "folder" ? items.filter((i) => i.folder === pathOf(metaOf) || i.folder.startsWith(`${pathOf(metaOf)}/`)).length : 0;
    const what = metaOf.type === "folder" ? `the folder “${metaOf.name}”${inside ? ` and the ${inside} item${inside === 1 ? "" : "s"} in it` : ""}` : metaOf.type === "file" ? `the file “${metaOf.name}”` : `the table “${metaOf.name}” and all ${metaOf.rows} of its rows`;
    if (!window.confirm(`Delete ${what}? This cannot be undone.`)) return;
    setBusy("delete"); setErr("");
    try { await api("/api/datasheets", { json: { action: "delete", id: metaOf.id } }); await load(metaOf.folder ? `folder:${metaOf.folder}` : "manual"); }
    catch (e: any) { setErr(e.message); } finally { setBusy(""); }
  };
  const dirty = !!metaOf && (form.name !== metaOf.name || form.description !== (metaOf.description || "") || form.use_when !== (metaOf.use_when || "") || form.ai_access !== metaOf.ai_access || form.folder !== metaOf.folder);
  const metaEditable = canEdit && !!metaOf && metaOf.owner !== "ai";
  const movable = metaEditable && !metaOf!.builtin;

  const onDrop = async (e: React.DragEvent) => {
    e.preventDefault(); setDragging(false);
    if (!canEdit) return;
    const p = await fromDrop(e.dataTransfer);
    if (p.length) setPicked(p);
  };

  /* ------------------------------------------------------------------ render */
  const node = (i: Item, depth: number) => {
    const Icon = i.type === "file" ? fileIcon(i) : i.read_only ? Lock : i.builtin ? Database : Table2;
    const on = selected?.id === i.id;
    return (
      <button key={i.id} type="button" role="treeitem" aria-selected={on} className={`${s.node} ${on ? s.nodeOn : ""}`} style={{ paddingLeft: 10 + depth * 14 }} onClick={() => setSel(i.builtin ? i.tab_type : i.id)} title={pathOf(i)}>
        <Icon aria-hidden className={i.type === "file" ? s.fileIco : ""} /><span className={s.trunc}>{i.name}</span>
        {i.type === "table" && <b>{i.rows}</b>}
      </button>
    );
  };
  const dir = (p: string, depth: number): React.ReactNode => {
    const open = openDirs[p] ?? false;
    const on = selFolder === p;
    const ai = p === AUTO;
    return (
      <div role="group" key={p}>
        <div className={`${s.node} ${on ? s.nodeOn : ""}`} style={{ paddingLeft: 4 + depth * 14 }}>
          <button type="button" className={s.caret} aria-label={open ? `Close ${leaf(p)}` : `Open ${leaf(p)}`} onClick={() => setOpenDirs((o) => ({ ...o, [p]: !open }))}><ChevronRight className={open ? s.caretOpen : ""} /></button>
          <button type="button" role="treeitem" aria-selected={on} aria-expanded={open} className={s.dirBtn} onClick={() => { setSel(`folder:${p}`); setOpenDirs((o) => ({ ...o, [p]: true })); }}>
            {ai ? <Sparkles aria-hidden className={s.aiIco} /> : open ? <FolderOpen aria-hidden /> : <Folder aria-hidden />}
            <span className={s.trunc}>{leaf(p)}</span>
            {ai && openQs > 0 && <em className={s.badge} title={`${openQs} question${openQs === 1 ? "" : "s"}`}>{openQs}</em>}
          </button>
        </div>
        {open && (
          <>
            {folders.filter((f) => parentOf(f) === p).map((f) => dir(f, depth + 1))}
            {childItems(p).map((i) => node(i, depth + 1))}
            {ai && (
              <button type="button" role="treeitem" aria-selected={sel === "questions"} className={`${s.node} ${sel === "questions" ? s.nodeOn : ""}`} style={{ paddingLeft: 10 + (depth + 1) * 14 }} onClick={() => setSel("questions")}>
                <HelpCircle aria-hidden /><span className={s.trunc}>Questions</span>{openQs > 0 && <b>{openQs}</b>}
              </button>
            )}
          </>
        )}
      </div>
    );
  };

  return (
    <div className={s.page} onDragOver={(e) => { if (canEdit && e.dataTransfer.types.includes("Files")) { e.preventDefault(); setDragging(true); } }} onDragLeave={(e) => { if (e.currentTarget === e.target) setDragging(false); }} onDrop={onDrop}>
      <p className={s.lede}>Everything your company keeps: the product catalogue, your own tables (price lists, specifications, terms) and any files, in folders. Bloomgard AI reads what applies when it replies or fills a quote. Drop whole folders here and it connects them into tables for you; its own <b>Auto-captured</b> folder holds what it has learned about your workspace.{!canEdit && " You can read Company data; managers and admins change it."}</p>

      {canEdit && (
        <div className={s.toolbar}>
          <button type="button" className={s.tool} onClick={() => create("folder")} disabled={!!busy}><Folder aria-hidden />New folder</button>
          <button type="button" className={s.tool} onClick={() => create("table")} disabled={!!busy}><Plus aria-hidden />New table</button>
          <button type="button" className={s.tool} onClick={() => filesRef.current?.click()}><Upload aria-hidden />Upload files</button>
          <button type="button" className={`${s.tool} ${s.toolAi}`} onClick={() => dirRef.current?.click()} title="Bloomgard AI connects the folders into tables and asks what it is unsure of"><FolderUp aria-hidden /><Sparkles aria-hidden className={s.aiIco} />Upload folders with AI</button>
          <span className={s.where}>into <b>{under || "the top level"}</b></span>
          <input ref={filesRef} type="file" multiple className="hidden" aria-label="Upload files" onChange={(e) => { const p = fromInput(e.target.files); if (p.length) setPicked(p); e.target.value = ""; }} />
          <input ref={dirRef} type="file" multiple className="hidden" aria-label="Upload a folder" onChange={(e) => { const p = fromInput(e.target.files); if (p.length) setPicked(p); e.target.value = ""; }} />
        </div>
      )}

      <div className={s.layout}>
        <nav className={s.tree} role="tree" aria-label="Company data">
          {childItems("").map((i) => node(i, 0))}
          {folders.filter((f) => !f.includes("/") && f !== AUTO).map((f) => dir(f, 0))}
          {dir(AUTO, 0)}
        </nav>

        <div className={s.main}>
          {metaOf && (
            <section className={s.meta} aria-label={`About ${metaOf.name}`}>
              <div className={s.fields}>
                <label><span>Name</span><input value={form.name} disabled={!metaEditable} onChange={(e) => setForm({ ...form, name: e.target.value })} /></label>
                <label><span>What it holds</span><input value={form.description} disabled={!metaEditable} placeholder="e.g. List prices for HDPE pipes, by size and pressure class" onChange={(e) => setForm({ ...form, description: e.target.value })} /></label>
                {metaOf.tab_type !== "auto" && metaOf.type !== "folder" && (
                  <label className={s.wide}><span><Sparkles aria-hidden /> Bloomgard AI uses it when…</span>
                    <input value={form.use_when} disabled={!metaEditable || !form.ai_access} placeholder="e.g. an email asks about pipe sizes, pressure classes or pipe prices (write “always” to use it every time)" onChange={(e) => setForm({ ...form, use_when: e.target.value })} />
                  </label>
                )}
                {movable && (
                  <label><span>Folder</span>
                    <select value={form.folder} onChange={(e) => setForm({ ...form, folder: e.target.value })}>
                      <option value="">Top level</option>
                      {folders.filter((f) => f !== AUTO && !f.startsWith(`${AUTO}/`) && !(metaOf.type === "folder" && (f === pathOf(metaOf) || f.startsWith(`${pathOf(metaOf)}/`)))).map((f) => <option key={f} value={f}>{f}</option>)}
                    </select>
                  </label>
                )}
              </div>
              <div className={s.row}>
                {metaOf.tab_type !== "auto" && metaOf.type !== "folder" && (
                  <label className={s.check}><input type="checkbox" checked={form.ai_access} disabled={!metaEditable} onChange={(e) => setForm({ ...form, ai_access: e.target.checked })} /> Bloomgard AI can read it</label>
                )}
                {metaOf.owner === "ai" && <span className={s.aiNote}><Sparkles aria-hidden /> Kept by Bloomgard AI. Teach it through its questions.</span>}
                {note && <span className={s.note} role="status">{note}</span>}
                {err && <span className={s.error} role="alert">{err}</span>}
                <span className={s.grow} />
                {metaEditable && !metaOf.builtin && <button type="button" className={s.danger} onClick={remove} disabled={!!busy}><Trash2 aria-hidden />Delete</button>}
                {metaEditable && <button type="button" className={s.primary} onClick={save} disabled={!dirty || !!busy}>{busy === "save" ? "Saving…" : "Save"}</button>}
              </div>
            </section>
          )}
          {!metaOf && err && <p className={s.error} role="alert">{err}</p>}

          {sel === "questions" || selFolder === AUTO ? (
            <>
              {selFolder === AUTO && <p className={s.lede}>Bloomgard AI&apos;s own folder. It notes who writes in (your own people and domain are filed on their own), the clients you have quoted, what your products are for and anything you tell it, and asks when it is unsure. It uses all of it when it replies and fills quotes.</p>}
              <AiQuestions onCount={setOpenQs} />
            </>
          ) : selFolder != null ? (
            <FolderView path={selFolder} folders={folders.filter((f) => parentOf(f) === selFolder)} items={childItems(selFolder)} onOpen={(k) => setSel(k)} canEdit={canEdit && !inAuto} onUpload={() => dirRef.current?.click()} />
          ) : selected?.builtin ? (
            <MasterDataUI key={selected.tab_type} tenantId={tenantId} schemaFields={schemaFields} tabType={selected.tab_type} readOnly={selected.read_only || !canEdit} />
          ) : selected?.type === "file" ? (
            <FileView key={selected.id} item={selected} onRead={() => load()} />
          ) : selected ? (
            <SheetTable key={selected.id} sheetId={selected.id} name={selected.name} canEdit={canEdit && !selected.read_only} targets={schemaFields} onSaved={() => load()} />
          ) : null}
        </div>
      </div>

      {dragging && <div className={s.drop} aria-hidden><FolderUp /> Drop files or folders to upload into {under || "Company data"}</div>}
      {picked && <CompanyImport picked={picked} under={under} onClose={() => setPicked(null)} onDone={() => load()} />}
    </div>
  );
}

function FolderView({ path, folders, items, onOpen, canEdit, onUpload }: { path: string; folders: string[]; items: Item[]; onOpen: (key: string) => void; canEdit: boolean; onUpload: () => void }) {
  if (!folders.length && !items.length) {
    return (
      <div className={s.empty}>
        <p>This folder is empty.</p>
        {canEdit && <button type="button" className={s.tool} onClick={onUpload}><FolderUp aria-hidden />Upload folders here</button>}
        {canEdit && <p className={s.hint}>Or drop files and folders anywhere on this page.</p>}
      </div>
    );
  }
  return (
    <ul className={s.grid} aria-label={`In ${path}`}>
      {folders.map((f) => (
        <li key={f}><button type="button" onClick={() => onOpen(`folder:${f}`)}><Folder aria-hidden /><span className={s.trunc}>{leaf(f)}</span><small>Folder</small></button></li>
      ))}
      {items.map((i) => {
        const Icon = i.type === "file" ? fileIcon(i) : Table2;
        return (
          <li key={i.id}><button type="button" onClick={() => onOpen(i.builtin ? i.tab_type : i.id)}><Icon aria-hidden /><span className={s.trunc}>{i.name}</span><small>{i.type === "file" ? size(i.file?.size) : `${i.rows} row${i.rows === 1 ? "" : "s"}`}</small></button></li>
        );
      })}
    </ul>
  );
}

/** A file, shown where it can be: pictures, video, sound and PDFs open right here; any file opens or downloads. */
function FileView({ item, onRead }: { item: Item; onRead: () => void }) {
  const [url, setUrl] = useState("");
  const [text, setText] = useState<string | null>(null);
  const [reading, setReading] = useState(false);
  const [err, setErr] = useState("");
  const t = `${item.file?.content_type || ""} ${item.name}`.toLowerCase();
  const kind = /image\/|\.(png|jpe?g|gif|webp|svg)/.test(t) ? "image" : /video\/|\.(mp4|mov|webm)/.test(t) ? "video" : /audio\/|\.(mp3|wav|m4a|ogg)/.test(t) ? "audio" : /pdf/.test(t) ? "pdf" : "other";

  useEffect(() => {
    api<{ url: string }>(`/api/company-data?file=${item.id}`).then((r) => setUrl(r.url)).catch((e) => setErr(e.message));
    if (item.has_text) api<{ rows: Array<{ Text: string }> }>(`/api/datasheets?sheet=${item.id}&limit=400`).then((r) => setText(r.rows.map((x) => x.Text).join("\n\n"))).catch(() => {});
  }, [item.id, item.has_text]);

  const readNow = async () => {
    setReading(true); setErr("");
    try { const r = await api<{ text: string }>("/api/company-data", { json: { action: "read", id: item.id } }); setText(r.text || ""); if (!r.text) setErr("Bloomgard AI found no text in this file."); onRead(); }
    catch (e: any) { setErr(e.message); } finally { setReading(false); }
  };
  const download = async () => {
    try { const r = await api<{ url: string }>(`/api/company-data?file=${item.id}&download=1`); window.location.href = r.url; } catch (e: any) { setErr(e.message); }
  };

  return (
    <div className={s.fileView}>
      <div className={s.row}>
        <span className={s.fileName}>{item.file?.filename || item.name} · {size(item.file?.size)}</span>
        <span className={s.grow} />
        {url && <a className={s.tool} href={url} target="_blank" rel="noopener noreferrer"><ExternalLink aria-hidden />Open</a>}
        <button type="button" className={s.tool} onClick={download}><Download aria-hidden />Download</button>
      </div>
      {err && <p className={s.error} role="alert">{err}</p>}
      {url && kind === "image" && <img src={url} alt={item.name} className={s.preview} />}
      {url && kind === "video" && <video src={url} controls className={s.preview} />}
      {url && kind === "audio" && <audio src={url} controls className={s.audio} />}
      {url && kind === "pdf" && <iframe src={url} title={item.name} className={s.pdf} />}
      <div className={s.textBox}>
        <div className={s.row}>
          <b>What Bloomgard AI reads in it</b><span className={s.grow} />
          {!item.has_text && <button type="button" className={s.tool} onClick={readNow} disabled={reading}>{reading ? <Loader2 className="animate-spin" aria-hidden /> : <Sparkles aria-hidden />}{reading ? "Reading…" : "Read it now"}</button>}
        </div>
        <pre>{text ?? (item.has_text ? "Loading…" : "Not read yet. Files are read in the background after upload; video and sound have no text.")}</pre>
      </div>
    </div>
  );
}
