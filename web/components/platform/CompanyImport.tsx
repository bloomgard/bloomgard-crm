"use client";

import { useEffect, useMemo, useState } from "react";
import { FolderTree, FileText, Table2, Sparkles, HelpCircle, Loader2, X, Check, Upload } from "lucide-react";
import { api } from "@/lib/platform/client";
import { manifestOf, uploadAll, type Picked, type ParsedTable } from "./companyClient";
import s from "./CompanyImport.module.css";

type Col = { key: string; source: "level" | "file"; level?: number; stem?: string; name: string; field: string | null; confidence: number; reason?: string; question?: string | null; options?: string[]; samples: string[]; binary?: boolean; include: boolean; resolved?: boolean };
type Group =
  | { id: string; kind: "tree"; root: string; folder: string; name: string; description: string; use_when: string; destination: "table" | "products"; columns: Col[]; items: any[]; include: boolean }
  | { id: string; kind: "table"; file: string; folder: string; name: string; description: string; use_when: string; columns: Col[]; total: number; include: boolean }
  | { id: string; kind: "file"; file: string; folder: string; name: string; include: boolean };
type Plan = { summary: string; questions: Array<{ id: string; question: string; options: string[]; answer?: string | null }>; groups: Group[]; targets: string[] };

/**
 * Folders (or loose files) going into Company data: Bloomgard AI reads what was picked, proposes
 * tables (a folder of item folders becomes one table, parent levels first), names each column and
 * links it to a quote-form field, and asks where it is unsure. Nothing is uploaded until Import.
 */
export default function CompanyImport({ picked, under = "", onClose, onDone }: {
  picked: Picked[]; under?: string; onClose: () => void; onDone: (made: string[]) => void;
}) {
  const [stage, setStage] = useState<"reading" | "review" | "importing" | "done" | "error">("reading");
  const [plan, setPlan] = useState<Plan | null>(null);
  const [tables, setTables] = useState<Record<string, ParsedTable>>({});
  const [err, setErr] = useState("");
  const [progress, setProgress] = useState("");
  const [made, setMade] = useState<string[]>([]);
  const [failed, setFailed] = useState<string[]>([]);

  const runPlan = async (answers?: Array<{ question: string; answer: string }>) => {
    setStage("reading"); setErr("");
    try {
      const m = await manifestOf(picked);
      setTables(m.tables);
      const p = await api<Plan>("/api/company-data", { json: { action: "plan", files: m.files, answers } });
      p.groups.forEach((g) => { if (g.kind !== "file") g.columns.forEach((c) => { c.resolved = !c.question; }); });
      setPlan(p); setStage("review");
    } catch (e: any) { setErr(e.message); setStage("error"); }
  };
  useEffect(() => { runPlan(); }, []); // eslint-disable-line react-hooks/exhaustive-deps

  const edit = (fn: (p: Plan) => void) => setPlan((p) => { if (!p) return p; const n: Plan = JSON.parse(JSON.stringify(p)); fn(n); return n; });
  const open = useMemo(() => {
    if (!plan) return 0;
    const cols = plan.groups.flatMap((g) => (g.kind !== "file" && g.include ? g.columns.filter((c) => c.include && c.question && !c.resolved) : []));
    return cols.length + plan.questions.filter((q) => !q.answer).length;
  }, [plan]);
  const files = plan?.groups.filter((g) => g.kind === "file") || [];
  const named = (plan?.groups.filter((g) => g.kind !== "file") || []) as Array<Extract<Group, { columns: Col[] }>>;

  const doImport = async () => {
    if (!plan) return;
    setStage("importing"); setErr("");
    try {
      // the files to keep: loose files, and the documents inside tree items
      const want = new Set<string>();
      for (const g of plan.groups) {
        if (!g.include) continue;
        if (g.kind === "file") want.add(g.file);
        if (g.kind === "tree") for (const c of g.columns.filter((c) => c.include && c.binary)) for (const it of g.items) { const v = it.values[c.stem || ""]; if (v?.file) want.add(v.file); }
      }
      const toSend = picked.filter((p) => want.has(p.rel));
      const up = toSend.length ? await uploadAll(toSend, (d, t) => setProgress(`Uploading ${d} of ${t} file${t === 1 ? "" : "s"}…`)) : { uploaded: {}, failed: [] as string[] };
      setFailed(up.failed);
      setProgress("Filing into Company data…");
      const keepTables = Object.fromEntries(plan.groups.filter((g) => g.kind === "table" && g.include).map((g: any) => [g.file, tables[g.file]]).filter(([, t]) => t));
      const r = await api<{ made: string[] }>("/api/company-data", { json: { action: "commit", plan, uploaded: up.uploaded, tables: keepTables, under } });
      setMade(r.made); setStage("done"); onDone(r.made);
    } catch (e: any) { setErr(e.message); setStage("review"); }
  };

  return (
    <div className={s.backdrop} role="dialog" aria-modal="true" aria-label="Upload into Company data">
      <div className={s.modal}>
        <header className={s.head}>
          <div>
            <h3><FolderTree aria-hidden /> Upload into Company data</h3>
            <p>{picked.length} file{picked.length === 1 ? "" : "s"}{under ? <> into <b>{under}</b></> : null}. Bloomgard AI connects them; you check and confirm.</p>
          </div>
          <button type="button" className={s.x} onClick={onClose} aria-label="Close" disabled={stage === "importing"}><X /></button>
        </header>

        <div className={s.body}>
          {stage === "reading" && <p className={s.ai}><Loader2 className="animate-spin" /> Reading the files and working out how they connect…</p>}
          {stage === "error" && <p className={s.error} role="alert">{err}</p>}
          {(stage === "review" || stage === "importing") && plan && (
            <>
              <p className={s.ai}><Sparkles aria-hidden /> {plan.summary || "Here is how the files would be filed."} {open > 0 && <b>{open} question{open === 1 ? "" : "s"} for you.</b>}</p>
              {err && <p className={s.error} role="alert">{err}</p>}

              {plan.questions.map((q) => (
                <div key={q.id} className={`${s.q} ${q.answer ? s.qDone : ""}`}>
                  <p><HelpCircle aria-hidden />{q.question}</p>
                  <div className={s.choices}>
                    {q.options.map((o) => <button key={o} type="button" className={q.answer === o ? s.on : ""} onClick={() => edit((p) => { p.questions.find((x) => x.id === q.id)!.answer = o; })}>{o}</button>)}
                  </div>
                </div>
              ))}
              {plan.questions.length > 0 && plan.questions.every((q) => q.answer) && (
                <button type="button" className={s.ghost} onClick={() => runPlan(plan.questions.map((q) => ({ question: q.question, answer: q.answer as string })))}><Sparkles aria-hidden /> Update the plan with my answers</button>
              )}

              {named.map((g) => (
                <section key={g.id} className={`${s.group} ${g.include ? "" : s.off}`} data-group={g.kind}>
                  <div className={s.gHead}>
                    <label className={s.inc}><input type="checkbox" checked={g.include} onChange={(e) => edit((p) => { (p.groups.find((x) => x.id === g.id) as any).include = e.target.checked; })} aria-label={`Include ${g.name}`} /></label>
                    {g.kind === "tree" ? <FolderTree aria-hidden /> : <Table2 aria-hidden />}
                    <input className={s.name} value={g.name} aria-label="Table name" onChange={(e) => edit((p) => { (p.groups.find((x) => x.id === g.id) as any).name = e.target.value; })} />
                    <small>{g.kind === "tree" ? `folder “${g.root}” · ${g.items.length} items, parent → child` : `${g.file} · ${g.total} rows`}</small>
                    {g.kind === "tree" && (
                      <select className={s.dest} value={g.destination} aria-label="Where it goes" onChange={(e) => edit((p) => { (p.groups.find((x) => x.id === g.id) as any).destination = e.target.value; })}>
                        <option value="table">New table in Company data</option>
                        <option value="products">Add to the Products catalogue</option>
                      </select>
                    )}
                  </div>
                  {g.description && <p className={s.desc}>{g.description}</p>}
                  <ol className={s.cols}>
                    {g.columns.map((c, ci) => {
                      const unsure = !!c.question && !c.resolved;
                      return (
                        <li key={c.key} className={`${unsure ? s.unsure : ""} ${c.include ? "" : s.off}`} data-col={c.name}>
                          <input type="checkbox" checked={c.include} aria-label={`Include ${c.name}`} onChange={(e) => edit((p) => { (p.groups.find((x) => x.id === g.id) as any).columns[ci].include = e.target.checked; })} />
                          <span className={s.from}>{c.source === "level" ? `Folder level ${c.level}` : g.kind === "tree" ? `${c.binary ? "📎 " : ""}file “${c.stem}”` : "column"}</span>
                          <input className={s.colName} value={c.name} aria-label="Column name" onChange={(e) => edit((p) => { (p.groups.find((x) => x.id === g.id) as any).columns[ci].name = e.target.value; })} />
                          <span aria-hidden>→</span>
                          <select value={c.field || ""} aria-label={`Field for ${c.name}`} onChange={(e) => edit((p) => { const col = (p.groups.find((x) => x.id === g.id) as any).columns[ci]; col.field = e.target.value || null; col.resolved = true; })}>
                            <option value="">— no field —</option>
                            {plan.targets.map((t) => <option key={t} value={t}>{t}</option>)}
                          </select>
                          {c.field && !unsure && c.confidence > 0 && <em className={s.conf} title={c.reason}>AI {Math.round(c.confidence * 100)}%</em>}
                          <small className={s.eg} title={c.samples.join(", ")}>e.g. {c.samples.slice(0, 2).join(", ") || "—"}</small>
                          {unsure && (
                            <div className={s.ask}>
                              <p><HelpCircle aria-hidden />{c.question}</p>
                              <div className={s.choices}>
                                {(c.options || []).map((o) => (
                                  <button key={o} type="button" onClick={() => edit((p) => { const col = (p.groups.find((x) => x.id === g.id) as any).columns[ci]; col.field = o === "none" ? null : o; col.resolved = true; })}>{o === "none" ? "No field" : o}</button>
                                ))}
                              </div>
                            </div>
                          )}
                        </li>
                      );
                    })}
                  </ol>
                </section>
              ))}

              {files.length > 0 && (
                <details className={s.group} open={!named.length}>
                  <summary><FileText aria-hidden /> {files.length} file{files.length === 1 ? "" : "s"} kept as they are, in folders of the same names</summary>
                  <ul className={s.files}>
                    {files.slice(0, 200).map((f: any) => (
                      <li key={f.id}><input type="checkbox" checked={f.include} aria-label={`Include ${f.file}`} onChange={(e) => edit((p) => { (p.groups.find((x) => x.id === f.id) as any).include = e.target.checked; })} />{f.file}</li>
                    ))}
                  </ul>
                </details>
              )}
            </>
          )}
          {stage === "done" && (
            <div className={s.done} role="status">
              <p><Check aria-hidden /> Filed into Company data:</p>
              <ul>{made.map((m) => <li key={m}>{m}</li>)}</ul>
              {failed.length > 0 && <p className={s.error}>Not uploaded: {failed.slice(0, 5).join("; ")}{failed.length > 5 ? ` and ${failed.length - 5} more` : ""}</p>}
              <p className={s.hint}>Text in PDFs, pictures and documents is being read in the background so Bloomgard AI can use them.</p>
            </div>
          )}
        </div>

        <footer className={s.foot}>
          {progress && stage === "importing" && <span className={s.progress}><Loader2 className="animate-spin" /> {progress}</span>}
          <span className={s.grow} />
          {stage === "done" ? (
            <button type="button" className={s.primary} onClick={onClose}>Close</button>
          ) : (
            <>
              <button type="button" className={s.ghost} onClick={onClose} disabled={stage === "importing"}>Cancel</button>
              <button type="button" className={s.primary} onClick={doImport} disabled={stage !== "review" || open > 0 || !plan?.groups.some((g) => g.include)} title={open > 0 ? "Answer the questions first" : ""}>
                <Upload aria-hidden /> {open > 0 ? `Answer ${open} question${open === 1 ? "" : "s"} to import` : "Import"}
              </button>
            </>
          )}
        </footer>
      </div>
    </div>
  );
}
