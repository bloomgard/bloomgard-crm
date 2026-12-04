"use client";

import { useCallback, useEffect, useState } from "react";
import { Plus, Trash2, Sparkles, Database, Lock } from "lucide-react";
import MasterDataUI from "@/components/MasterDataUI";
import SheetTable from "./SheetTable";
import { api } from "@/lib/platform/client";
import s from "./CompanyData.module.css";

type Sheet = { id: string; name: string; tab_type: string; builtin: boolean; read_only: boolean; description?: string; use_when?: string; ai_access: boolean; rows: number; keys: string[] };

/**
 * Settings → Company data: the Products catalogue, Auto-captured values, and any number of the
 * company's own datasheets, each in the same grid. Each sheet says what it holds and when
 * Bloomgard AI should use it ("an email asks about pipe sizes"); the AI reads it then.
 */
export default function CompanyData({ tenantId, schemaFields }: { tenantId: string; schemaFields: string[] }) {
  const [sheets, setSheets] = useState<Sheet[]>([]);
  const [canEdit, setCanEdit] = useState(false);
  const [active, setActive] = useState("manual");
  const [form, setForm] = useState({ name: "", description: "", use_when: "", ai_access: true });
  const [busy, setBusy] = useState("");
  const [err, setErr] = useState("");
  const [note, setNote] = useState("");

  const load = useCallback(async (select?: string) => {
    try {
      const r = await api<{ sheets: Sheet[]; can_edit: boolean }>("/api/datasheets");
      setSheets(r.sheets); setCanEdit(r.can_edit);
      if (select) setActive(select);
    } catch (e: any) { setErr(e.message); }
  }, []);
  useEffect(() => { load(); }, [load]);

  const sheet = sheets.find((x) => x.tab_type === active) || sheets[0];
  useEffect(() => {
    if (sheet) setForm({ name: sheet.name, description: sheet.description || "", use_when: sheet.use_when || "", ai_access: sheet.ai_access });
    setNote(""); setErr("");
  }, [sheet?.id]); // eslint-disable-line react-hooks/exhaustive-deps

  const create = async () => {
    const name = window.prompt("Name the new datasheet (for example “Pipe price list” or “Payment terms”):");
    if (!name?.trim()) return;
    setBusy("create"); setErr("");
    try { const r = await api<{ tab_type: string }>("/api/datasheets", { json: { action: "create", name } }); await load(r.tab_type); }
    catch (e: any) { setErr(e.message); } finally { setBusy(""); }
  };
  const save = async () => {
    if (!sheet) return;
    setBusy("save"); setErr(""); setNote("");
    try { await api("/api/datasheets", { json: { action: "update", id: sheet.id, ...form } }); await load(sheet.tab_type); setNote("Saved."); }
    catch (e: any) { setErr(e.message); } finally { setBusy(""); }
  };
  const remove = async () => {
    if (!sheet || !window.confirm(`Delete the datasheet “${sheet.name}” and all ${sheet.rows} of its rows? This cannot be undone.`)) return;
    setBusy("delete"); setErr("");
    try { await api("/api/datasheets", { json: { action: "delete", id: sheet.id } }); await load("manual"); }
    catch (e: any) { setErr(e.message); } finally { setBusy(""); }
  };

  const dirty = !!sheet && (form.name !== sheet.name || form.description !== (sheet.description || "") || form.use_when !== (sheet.use_when || "") || form.ai_access !== sheet.ai_access);

  return (
    <div className={s.page}>
      <p className={s.lede}>Everything your company keeps as tables: the product catalogue, and your own datasheets such as price lists, specifications, freight rates or payment terms. Bloomgard AI reads a datasheet when it applies, for example when it drafts a reply about something the sheet covers. You can also attach a spreadsheet in the Home chat and ask the AI to file it here.</p>

      <div className={s.tabs} role="tablist" aria-label="Datasheets">
        {sheets.map((x) => (
          <button key={x.id} role="tab" aria-selected={x.tab_type === sheet?.tab_type} className={`${s.tab} ${x.tab_type === sheet?.tab_type ? s.tabOn : ""}`} onClick={() => setActive(x.tab_type)}>
            {x.read_only ? <Lock aria-hidden /> : <Database aria-hidden />}{x.name}<b>{x.rows}</b>
          </button>
        ))}
        {canEdit && <button type="button" className={s.add} onClick={create} disabled={!!busy}><Plus aria-hidden />New datasheet</button>}
      </div>

      {sheet && (
        <section className={s.meta} aria-label={`About ${sheet.name}`}>
          <div className={s.fields}>
            <label><span>Name</span><input value={form.name} disabled={!canEdit} onChange={(e) => setForm({ ...form, name: e.target.value })} /></label>
            <label><span>What it holds</span><input value={form.description} disabled={!canEdit} placeholder="e.g. List prices for HDPE pipes, by size and pressure class" onChange={(e) => setForm({ ...form, description: e.target.value })} /></label>
            {sheet.tab_type !== "auto" && (
              <label className={s.wide}><span><Sparkles aria-hidden /> Bloomgard AI uses it when…</span>
                <input value={form.use_when} disabled={!canEdit || !form.ai_access} placeholder="e.g. an email asks about pipe sizes, pressure classes or pipe prices (write “always” to use it every time)" onChange={(e) => setForm({ ...form, use_when: e.target.value })} />
              </label>
            )}
          </div>
          <div className={s.row}>
            {sheet.tab_type !== "auto" && (
              <label className={s.check}><input type="checkbox" checked={form.ai_access} disabled={!canEdit} onChange={(e) => setForm({ ...form, ai_access: e.target.checked })} /> Bloomgard AI can read it</label>
            )}
            {note && <span className={s.note} role="status">{note}</span>}
            {err && <span className={s.error} role="alert">{err}</span>}
            <span className={s.grow} />
            {canEdit && !sheet.builtin && <button type="button" className={s.danger} onClick={remove} disabled={!!busy}><Trash2 aria-hidden />Delete datasheet</button>}
            {canEdit && <button type="button" className={s.primary} onClick={save} disabled={!dirty || !!busy}>{busy === "save" ? "Saving…" : "Save"}</button>}
          </div>
        </section>
      )}

      {sheet && (sheet.builtin
        ? <MasterDataUI key={sheet.tab_type} tenantId={tenantId} schemaFields={schemaFields} tabType={sheet.tab_type} readOnly={sheet.read_only || !canEdit} />
        : <SheetTable key={sheet.id} sheetId={sheet.id} name={sheet.name} canEdit={canEdit} onSaved={() => load(sheet.tab_type)} />)}
    </div>
  );
}
