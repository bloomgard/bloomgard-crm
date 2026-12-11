"use client";

import { useCallback, useEffect, useMemo, useState } from "react";
import { Play, Plus, Sparkles, Trash2, X, ArrowUp, ArrowDown, FlaskConical, Pencil, History } from "lucide-react";
import { api } from "@/lib/platform/client";
import {
  ACTION_GROUPS, ACTION_OPTIONS, APPROVABLE, BASE_FIELDS, CLIENT_FACING, OP_OPTIONS, PLACEHOLDERS, STAT_METRICS, TRIGGER_GROUPS, TRIGGER_OPTIONS,
  WEEKDAYS, WORKFLOW_TEMPLATES, describeWorkflow, inr, type FieldDef,
} from "@/lib/platform/workflowTemplates";
import type { ActionType, Condition, TriggerType, WorkflowAction, WorkflowData } from "@/lib/platform/types";
import s from "./AutomationsView.module.css";
import TagPicker from "./TagPicker";
import { TAGS, TAG_STYLE, toTag } from "@/lib/tags";

type Props = {
  isManager: boolean;
  userEmail: string;
  onOpenQuote?: (quoteId: string) => void;
  onAskAI?: (prompt: string) => void;
};

type Listed = WorkflowData & { id: string; name: string; created_at: string; sentence: string };
type Meta = {
  statuses: string[];
  fields: Array<{ key: string; label: string; type: string }>;
  logModules: Array<{ title: string; fields: Array<{ name: string; label: string; type: string; options?: string }> }>;
  members: Array<{ id: string; email: string; full_name: string | null; role: string }>;
  plugins: string[];
  canEdit: boolean;
  clients?: string[];
  datasheets?: string[];
  products?: Array<{ code: string; name: string }>;
};
type Step = { action: ActionType; outcome: string; detail: string };
type Run = { id: string; created_at: string; workflow_id: string; workflow_name: string; qn?: string | null; quote_id?: string | null; outcome: string; steps: Step[] };
type DryResult = { scanned: number; matched: number; samples: Array<{ quote_id: string | null; qn: string | null; client: string | null; amount: number | null; status: string | null; days_quiet: number | null; steps: Step[] }> };
type Draft = { id?: string; name: string; trigger: WorkflowData["trigger"]; conditions: Condition[]; actions: WorkflowAction[]; enabled: boolean };

const ago = (iso?: string | null) => {
  if (!iso) return "never";
  const m = Math.floor((Date.now() - new Date(iso).getTime()) / 60000);
  if (m < 1) return "just now";
  if (m < 60) return `${m} min ago`;
  const h = Math.floor(m / 60);
  if (h < 24) return `${h} h ago`;
  const d = Math.floor(h / 24);
  return d === 1 ? "yesterday" : `${d} days ago`;
};

/** The comparisons that make sense for a kind of field, with words to match. */
function opsFor(def: FieldDef): Array<[Condition["op"], string]> {
  if (def.type === "date") return [["gt", "is after"], ["lt", "is before"], ["gte", "is on or after"], ["lte", "is on or before"], ["eq", "is on"], ["empty", "is not set"], ["not_empty", "is set"]];
  if (def.type === "number") return [["gt", "is over"], ["gte", "is at least"], ["lt", "is under"], ["lte", "is at most"], ["eq", "is exactly"]];
  if (def.type === "select") return [["eq", "is"], ["neq", "is not"], ["in", "is one of"]];
  if (def.source === "products") return [["contains", "includes"], ["not_contains", "does not include"]];
  return [["contains", "contains"], ["eq", "is"], ["neq", "is not"], ["not_contains", "does not contain"], ["empty", "is empty"], ["not_empty", "is not empty"], ["in", "is one of"]];
}

/** Dropdown choices for a field, from this workspace's own data. */
function choicesFor(def: FieldDef, meta: Meta): Array<[string, string]> | null {
  switch (def.source) {
    case "stages": return meta.statuses.map((x) => [x, x]);
    case "members": return meta.members.map((m) => [m.email, m.full_name ? `${m.full_name} (${m.email})` : m.email]);
    case "tags": return TAGS.map((t) => [t, TAG_STYLE[t].label]);
    case "sources": return [["website", "The website (Inbound API)"], ["email", "An email"], ["manual", "Made in the app"], ["lead", "A lead"]];
    case "weekdays": return WEEKDAYS.map((d) => [d, d]);
    case "clients": return (meta.clients || []).map((c) => [c, c]);
    case "products": return (meta.products || []).flatMap((p) => [[p.code, `${p.code} · ${p.name}`]]);
    default: return null;
  }
}

const blankAction = (type: ActionType): WorkflowAction => {
  switch (type) {
    case "change_status": return { type, params: { status: "", comment: "" } };
    case "add_log_entry": return { type, params: { module: "", values: {} }, approval: false };
    case "create_task": return { type, params: { title: "", assign_to: "owner", due_in_days: 1, note: "" } };
    case "notify": return { type, params: { to: "managers", title: "", body: "" } };
    case "send_email": return { type, params: { to: "client", subject: "", body: "" }, approval: false };
    case "ai_follow_up": return { type, params: { to: "client", instructions: "" }, approval: false };
    case "assign": return { type, params: { to: "" } };
    case "add_note": return { type, params: { body: "" } };
    case "set_tag": return { type, params: { color: "blue" } };
    case "send_quote_link": return { type, params: { subject: "Your quotation {{qn}}", message: "" }, approval: false };
    case "http_request": return { type, params: { url: "", method: "POST", body: '{"qn":"{{qn}}","client":"{{client}}","amount":"{{amount}}"}' } };
    case "ai_reply": return { type, params: { datasheet: "", instructions: "" }, approval: false };
    case "ai_summary": return { type, params: { to: "note", instructions: "" } };
    case "ai_tag": return { type, params: { rules: "" } };
    case "stats_report": return { type, params: { to: "managers", title: "Your numbers today" } };
    case "ai_check": return { type, params: { question: "" } };
    case "ai_task": return { type, params: { instructions: "" }, approval: false };
    case "slack": case "webhook": return { type, params: { text: "" } };
    default: return { type, params: {} };
  }
};

/** Triggers that run at a time of day (India time). */
const TIMED = new Set<TriggerType>(["schedule.daily", "schedule.weekly", "schedule.monthly", "quote.quiet", "quote.due", "stats.threshold"]);
/** An hour from now, India time, as "YYYY-MM-DDTHH:MM" for a one-off run. */
const soon = () => new Date(Date.now() + 5.5 * 3600e3 + 3600e3).toISOString().slice(0, 14) + "00";

const newDraft = (): Draft => ({ name: "", trigger: { type: "quote.quiet", days: 5 }, conditions: [], actions: [blankAction("ai_follow_up")], enabled: true });

export default function AutomationsView({ isManager, onOpenQuote, onAskAI }: Props) {
  const [list, setList] = useState<Listed[] | null>(null);
  const [meta, setMeta] = useState<Meta | null>(null);
  const [runs, setRuns] = useState<Run[]>([]);
  const [error, setError] = useState("");
  const [busy, setBusy] = useState<string | null>(null);
  const [draft, setDraft] = useState<Draft | null>(null);
  const [dry, setDry] = useState<DryResult | null>(null);
  const [notice, setNotice] = useState("");
  const [aiText, setAiText] = useState("");
  const [versionsOf, setVersionsOf] = useState<string | null>(null);
  const canEdit = isManager && (meta?.canEdit ?? true);

  const load = useCallback(async () => {
    try {
      const [l, m, r] = await Promise.all([
        api<{ workflows: Listed[] }>("/api/workflows"),
        api<Meta>("/api/workflows?meta=1"),
        api<{ runs: Run[] }>("/api/workflows/runs?limit=20"),
      ]);
      setList(l.workflows); setMeta(m); setRuns(r.runs); setError("");
    } catch (e: any) { setError(e.message); }
  }, []);
  useEffect(() => { load(); }, [load]);

  const fieldLabel = useCallback((key: string) => meta?.fields.find((f) => f.key === key)?.label || key.split(".").pop() || key, [meta]);
  const draftSentence = useMemo(() => (draft ? describeWorkflow(draft, fieldLabel) : ""), [draft, fieldLabel]);

  const run = async (key: string, fn: () => Promise<void>) => {
    setBusy(key); setError(""); setNotice("");
    try { await fn(); } catch (e: any) { setError(e.message); } finally { setBusy(null); }
  };

  const toggle = (w: Listed) => run(`toggle-${w.id}`, async () => {
    await api(`/api/workflows/${w.id}`, { method: "PATCH", json: { enabled: !w.enabled } });
    setList((all) => all?.map((x) => (x.id === w.id ? { ...x, enabled: !w.enabled } : x)) || null);
  });

  const remove = (w: Listed) => {
    if (!confirm(`Delete "${w.name}"? It stops running straight away. Its run history is kept.`)) return;
    run(`del-${w.id}`, async () => { await api(`/api/workflows/${w.id}`, { method: "DELETE" }); await load(); });
  };

  // put an earlier version back; the current one is kept too, so a restore can itself be undone
  const restore = (w: Listed, which: number | "original", label: string) => {
    if (!confirm(`Put "${w.name}" back to ${label}? What it has now is kept under Past versions.`)) return;
    run(`restore-${w.id}`, async () => {
      await api(`/api/workflows/${w.id}`, { method: "PATCH", json: { restore: which } });
      setNotice(`"${w.name}" is back to ${label}.`);
      await load();
    });
  };

  const runNow = (w: Listed) => {
    if (!confirm(`Run "${w.name}" now on every quote it matches today (at most 25)? Emails still only go to Permissions.`)) return;
    run(`run-${w.id}`, async () => {
      const out = await api<{ runs: number }>(`/api/workflows/${w.id}/run`, { json: {} });
      setNotice(out.runs ? `Ran on ${out.runs} quote${out.runs === 1 ? "" : "s"}. See Recent runs below.` : "Nothing matched today.");
      await load();
    });
  };

  const edit = (w: Listed) => { setDry(null); setDraft({ id: w.id, name: w.name, trigger: { ...w.trigger }, conditions: JSON.parse(JSON.stringify(w.conditions || [])), actions: JSON.parse(JSON.stringify(w.actions || [])), enabled: w.enabled }); };
  const fromTemplate = (id: string) => {
    const t = WORKFLOW_TEMPLATES.find((x) => x.id === id);
    if (!t) return;
    setDry(null);
    setDraft({ name: t.name, trigger: { ...t.workflow.trigger }, conditions: JSON.parse(JSON.stringify(t.workflow.conditions)), actions: JSON.parse(JSON.stringify(t.workflow.actions)), enabled: true });
  };

  const body = (d: Draft) => ({ name: d.name, workflow: { trigger: d.trigger, conditions: d.conditions, actions: d.actions, enabled: d.enabled } });

  const save = () => draft && run("save", async () => {
    if (!draft.name.trim()) throw new Error("Give the automation a name.");
    if (draft.id) await api(`/api/workflows/${draft.id}`, { method: "PATCH", json: body(draft) });
    else await api("/api/workflows", { json: body(draft) });
    setNotice(`Saved "${draft.name}".${draft.enabled ? " It is on." : ""}`);
    setDraft(null); setDry(null);
    await load();
  });

  const dryRun = () => draft && run("dry", async () => {
    setDry(await api<DryResult>("/api/workflows/draft/dry-run", { json: { workflow: body(draft).workflow, name: draft.name || "This automation" } }));
  });

  const patch = (p: Partial<Draft>) => setDraft((d) => (d ? { ...d, ...p } : d));
  const patchAction = (i: number, a: WorkflowAction) => setDraft((d) => (d ? { ...d, actions: d.actions.map((x, j) => (j === i ? a : x)) } : d));
  const moveAction = (i: number, dir: -1 | 1) => setDraft((d) => {
    if (!d) return d;
    const next = [...d.actions];
    const j = i + dir;
    if (j < 0 || j >= next.length) return d;
    [next[i], next[j]] = [next[j], next[i]];
    return { ...d, actions: next };
  });

  if (error && !list) return <div className={s.empty} role="alert">{error}</div>;
  if (!list || !meta) return <div className={s.empty}>Loading automations…</div>;

  return (
    <div className={s.wrap}>
      <p className={s.intro}>
        Rules that run on their own: when something happens (a quote, an email, a date, an order from your website, a number crossing a line), check conditions, then act.
        Once on, they act without asking; a step set to wait for an OK goes to Permissions first.
      </p>

      {notice && <p className={s.notice} role="status">{notice}</p>}
      {error && <p className={s.error} role="alert">{error}</p>}

      {onAskAI && canEdit && !draft && (
        <form className={s.ask} onSubmit={(e) => { e.preventDefault(); if (aiText.trim()) { onAskAI(`Build an automation: ${aiText.trim()}`); setAiText(""); } }}>
          <Sparkles aria-hidden />
          <label htmlFor="wf-ask" className="sr-only">Describe an automation for Bloomgard AI</label>
          <input id="wf-ask" value={aiText} onChange={(e) => setAiText(e.target.value)} placeholder="Describe one, e.g. “when a quote over ₹2 lakh goes quiet for a week, tell the manager”" />
          <button type="submit" disabled={!aiText.trim()}>Ask Bloomgard AI</button>
        </form>
      )}

      {draft ? (
        <Builder
          draft={draft} meta={meta} sentence={draftSentence} busy={busy} dry={dry}
          onPatch={patch} onPatchAction={patchAction} onMoveAction={moveAction}
          onSave={save} onDryRun={dryRun} onCancel={() => { setDraft(null); setDry(null); }}
          onOpenQuote={onOpenQuote}
        />
      ) : (
        <>
          <div className={s.head}>
            <h3>Your automations <b>{list.length}</b></h3>
            {canEdit && <button className={s.primary} onClick={() => { setDry(null); setDraft(newDraft()); }}><Plus aria-hidden /> New automation</button>}
          </div>
          {list.length === 0 ? (
            <div className={s.empty}>No automations yet.{canEdit ? " Start from one below, or build your own." : " A manager can set them up."}</div>
          ) : (
            <ul className={s.list}>
              {list.map((w) => (
                <li key={w.id} className={`${s.row} ${w.enabled ? "" : s.off}`}>
                  <Switch on={w.enabled} disabled={!canEdit || busy === `toggle-${w.id}`} label={`${w.enabled ? "Turn off" : "Turn on"} ${w.name}`} onChange={() => toggle(w)} />
                  <div className={s.rowText}>
                    <span className={s.rowName}>{w.name}{w.source === "ai" && <em className={s.tag}>Built by AI</em>}</span>
                    <span className={s.rowSentence}>{describeWorkflow(w, fieldLabel)}</span>
                    <span className={s.rowMeta}>{w.runs ? `Ran ${w.runs} time${w.runs === 1 ? "" : "s"} · last ${ago(w.last_run_at)}` : "Has not run yet"}{w.created_by ? ` · by ${w.created_by}` : ""}</span>
                    {versionsOf === w.id && (
                      <div className={s.versions} role="region" aria-label={`Past versions of ${w.name}`}>
                        {!w.history?.length && !w.original ? <p className={s.emptySmall}>No earlier versions yet. Each change from now on keeps the version it replaced.</p> : (
                          <ul>
                            {(w.history || []).map((v, i) => (
                              <li key={i}>
                                <div>
                                  <b>Before the change on {when(v.replaced_at)}</b> <span>by {v.replaced_by}</span>
                                  <p>{v.name !== w.name ? `${v.name}: ` : ""}{describeWorkflow(v, fieldLabel)}</p>
                                </div>
                                {canEdit && <button className={s.secondary} disabled={busy === `restore-${w.id}`} onClick={() => restore(w, i, `the version from before ${when(v.replaced_at)}`)}>Restore</button>}
                              </li>
                            ))}
                            {w.original && (
                              <li>
                                <div>
                                  <b>Original</b> <span>as it was first set up</span>
                                  <p>{w.original.name !== w.name ? `${w.original.name}: ` : ""}{describeWorkflow(w.original, fieldLabel)}</p>
                                </div>
                                {canEdit && <button className={s.secondary} disabled={busy === `restore-${w.id}`} onClick={() => restore(w, "original", "its original steps")}>Restore</button>}
                              </li>
                            )}
                          </ul>
                        )}
                      </div>
                    )}
                  </div>
                  {canEdit && (
                    <div className={s.rowActions}>
                      <button className={s.icon} onClick={() => runNow(w)} disabled={busy === `run-${w.id}`} title="Run now" aria-label={`Run ${w.name} now`}><Play aria-hidden /></button>
                      <button className={s.icon} onClick={() => edit(w)} title="Edit" aria-label={`Edit ${w.name}`}><Pencil aria-hidden /></button>
                      <button className={s.icon} onClick={() => setVersionsOf(versionsOf === w.id ? null : w.id)} title="Past versions" aria-label={`Past versions of ${w.name}`} aria-expanded={versionsOf === w.id}><History aria-hidden /></button>
                      <button className={`${s.icon} ${s.danger}`} onClick={() => remove(w)} title="Delete" aria-label={`Delete ${w.name}`}><Trash2 aria-hidden /></button>
                    </div>
                  )}
                </li>
              ))}
            </ul>
          )}

          {canEdit && (
            <section className={s.section} aria-label="Ready-made automations">
              <h3>Start from a ready-made one</h3>
              <div className={s.templates}>
                {WORKFLOW_TEMPLATES.map((t) => (
                  <button key={t.id} className={s.template} onClick={() => fromTemplate(t.id)}>
                    <b>{t.name}</b>
                    <span>{t.blurb}</span>
                  </button>
                ))}
              </div>
            </section>
          )}

          <section className={s.section} aria-label="Recent runs">
            <h3>Recent runs</h3>
            {runs.length === 0 ? <div className={s.emptySmall}>Nothing has run yet.</div> : (
              <ul className={s.runs}>
                {runs.map((r) => (
                  <li key={r.id} className={s.run}>
                    <div className={s.runHead}>
                      <span className={`${s.outcome} ${s[`o_${r.outcome}`] || ""}`}>{r.outcome === "queued" ? "Waiting for OK" : r.outcome}</span>
                      <b>{r.workflow_name}</b>
                      {r.qn && (r.quote_id && onOpenQuote
                        ? <button className={s.qn} onClick={() => onOpenQuote(r.quote_id!)}>{r.qn}</button>
                        : <span className={s.qnText}>{r.qn}</span>)}
                      <span className={s.when}>{ago(r.created_at)}</span>
                    </div>
                    <ul className={s.steps}>{r.steps.map((st, i) => <li key={i}><i className={s[`d_${st.outcome}`] || ""} aria-hidden />{st.detail}</li>)}</ul>
                  </li>
                ))}
              </ul>
            )}
          </section>
        </>
      )}
    </div>
  );
}

const when = (iso: string) => new Date(iso).toLocaleString("en-IN", { day: "numeric", month: "short", hour: "2-digit", minute: "2-digit" });

/* ------------------------------------------------------------------ builder */

function Builder(p: {
  draft: Draft; meta: Meta; sentence: string; busy: string | null; dry: DryResult | null;
  onPatch: (d: Partial<Draft>) => void; onPatchAction: (i: number, a: WorkflowAction) => void; onMoveAction: (i: number, dir: -1 | 1) => void;
  onSave: () => void; onDryRun: () => void; onCancel: () => void; onOpenQuote?: (id: string) => void;
}) {
  const { draft, meta } = p;
  const t = draft.trigger;
  const fieldDefs: FieldDef[] = [...BASE_FIELDS, ...meta.fields.map((f) => ({ key: f.key, label: f.label, type: (f.type === "number" ? "number" : f.type === "date" ? "date" : "text") as FieldDef["type"], group: "Quote form" }))];
  const defOf = (key: string) => fieldDefs.find((f) => f.key === key) || { key, label: key, type: "text" as const, group: "Quote form" };
  const groups = [...new Set(fieldDefs.map((f) => f.group))];
  const setTrigger = (type: TriggerType) => p.onPatch({
    trigger: type === "quote.quiet" ? { type, days: t.days || 5, time: t.time || "09:00" } : type === "schedule.weekly" ? { type, weekday: 1, time: t.time || "09:00" }
      : type === "schedule.monthly" ? { type, day: 1, time: t.time || "09:00" } : type === "schedule.daily" || type === "quote.due" ? { type, time: t.time || "09:00" }
      : type === "schedule.hourly" ? { type, hours: 2 } : type === "schedule.once" ? { type, at: soon() }
      : type === "stats.threshold" ? { type, metric: "quiet_quotes", op: "gt", value: 5, time: t.time || "09:00" } : { type },
  });
  const setCond = (i: number, patch: Partial<Condition>) => p.onPatch({ conditions: draft.conditions.map((x, j) => (j === i ? { ...x, ...patch } : x)) });
  const [describe, setDescribe] = useState("");
  const [drafting, setDrafting] = useState(false);
  const [aiNote, setAiNote] = useState("");
  const buildFromWords = async () => {
    if (describe.trim().length < 8) return;
    setDrafting(true); setAiNote("");
    try {
      const r = await api<{ name: string; workflow: WorkflowData; notes: string }>("/api/workflows/from-text", { json: { text: describe } });
      p.onPatch({ name: draft.name && draft.id ? draft.name : r.name, trigger: r.workflow.trigger, conditions: r.workflow.conditions || [], actions: r.workflow.actions || [] });
      setAiNote(r.notes ? `Built from your description. ${r.notes} Check it, then save.` : "Built from your description. Check it, then save.");
    } catch (e: any) { setAiNote(e.message); }
    finally { setDrafting(false); }
  };
  const origin = typeof window !== "undefined" ? window.location.origin : "";

  return (
    <section className={s.builder} aria-label={draft.id ? `Edit ${draft.name}` : "New automation"}>
      <div className={s.builderHead}>
        <label className={s.nameField}>
          <span>Name</span>
          <input value={draft.name} onChange={(e) => p.onPatch({ name: e.target.value })} placeholder="e.g. Chase quiet quotes" />
        </label>
        <Switch on={draft.enabled} label={draft.enabled ? "On once saved" : "Off once saved"} showLabel onChange={() => p.onPatch({ enabled: !draft.enabled })} />
      </div>
      <p className={s.sentence} aria-live="polite">{p.sentence}</p>

      <div className={s.describe}>
        <label htmlFor="wf-describe"><Sparkles aria-hidden /> Describe it, and Bloomgard AI fills in the form</label>
        <div className={s.describeRow}>
          <textarea id="wf-describe" rows={2} value={describe} onChange={(e) => setDescribe(e.target.value)}
            placeholder="e.g. When an order comes in from the website for more than ₹1,00,000, tag it red, give the owner a task to call the customer, and post it to Slack"
            onKeyDown={(e) => { if (e.key === "Enter" && (e.metaKey || e.ctrlKey)) buildFromWords(); }} />
          <button type="button" className={s.primary} onClick={buildFromWords} disabled={drafting || describe.trim().length < 8}>{drafting ? "Building…" : "Build it"}</button>
        </div>
        {aiNote && <p className={s.hint} role="status">{aiNote}</p>}
      </div>

      <div className={s.block}>
        <h4><span>When</span></h4>
        <div className={s.line}>
          <label className={s.field}>
            <span className="sr-only">Trigger</span>
            <select value={t.type} onChange={(e) => setTrigger(e.target.value as TriggerType)}>
              {TRIGGER_GROUPS.map((g) => (
                <optgroup key={g} label={g}>
                  {TRIGGER_OPTIONS.filter((o) => o.group === g).map((o) => <option key={o.type} value={o.type}>{o.label}</option>)}
                </optgroup>
              ))}
            </select>
          </label>
          {t.type === "quote.quiet" && (
            <label className={s.field}>
              <span>for</span>
              <input type="number" min={1} max={365} value={t.days ?? 5} onChange={(e) => p.onPatch({ trigger: { ...t, days: Number(e.target.value) } })} aria-label="Days quiet" className={s.short} />
              <span>days</span>
            </label>
          )}
          {t.type === "quote.status_changed" && (
            <>
              <label className={s.field}>
                <span>from</span>
                <select value={t.from || ""} onChange={(e) => p.onPatch({ trigger: { ...t, from: e.target.value || undefined } })} aria-label="From stage">
                  <option value="">any stage</option>
                  {meta.statuses.map((x) => <option key={x} value={x}>{x}</option>)}
                </select>
              </label>
              <label className={s.field}>
                <span>to</span>
                <select value={t.to || ""} onChange={(e) => p.onPatch({ trigger: { ...t, to: e.target.value || undefined } })} aria-label="To stage">
                  <option value="">any stage</option>
                  {meta.statuses.map((x) => <option key={x} value={x}>{x}</option>)}
                </select>
              </label>
            </>
          )}
          {t.type === "schedule.weekly" && (
            <label className={s.field}>
              <span>on</span>
              <select value={t.weekday ?? 1} onChange={(e) => p.onPatch({ trigger: { ...t, weekday: Number(e.target.value) } })} aria-label="Day of the week">
                {WEEKDAYS.map((d, i) => <option key={d} value={i}>{d}</option>)}
              </select>
            </label>
          )}
          {t.type === "schedule.monthly" && (
            <label className={s.field}>
              <span>on day</span>
              <select value={t.day ?? 1} onChange={(e) => p.onPatch({ trigger: { ...t, day: Number(e.target.value) } })} aria-label="Day of the month">
                {Array.from({ length: 28 }, (_, i) => i + 1).map((d) => <option key={d} value={d}>{d}</option>)}
              </select>
            </label>
          )}
          {t.type === "schedule.hourly" && (
            <label className={s.field}>
              <span>every</span>
              <select value={t.hours ?? 1} onChange={(e) => p.onPatch({ trigger: { ...t, hours: Number(e.target.value) } })} aria-label="Every how many hours">
                {[1, 2, 3, 4, 6, 8, 12].map((h) => <option key={h} value={h}>{h}</option>)}
              </select>
              <span>{(t.hours ?? 1) === 1 ? "hour" : "hours"}</span>
            </label>
          )}
          {t.type === "schedule.once" && (
            <label className={s.field}>
              <span>on</span>
              <input type="datetime-local" value={t.at || ""} onChange={(e) => p.onPatch({ trigger: { ...t, at: e.target.value } })} aria-label="Date and time" />
            </label>
          )}
          {TIMED.has(t.type) && (
            <label className={s.field}>
              <span>{t.type.startsWith("schedule.") ? "at" : "checked daily at"}</span>
              <input type="time" value={t.time || "09:00"} onChange={(e) => p.onPatch({ trigger: { ...t, time: e.target.value || "09:00" } })} aria-label="Time of day" className={s.time} />
            </label>
          )}
          {t.type === "stats.threshold" && (
            <>
              <label className={s.field}>
                <span className="sr-only">Number</span>
                <select value={t.metric || "quiet_quotes"} onChange={(e) => p.onPatch({ trigger: { ...t, metric: e.target.value as any } })} aria-label="Which number">
                  {STAT_METRICS.map((m) => <option key={m.key} value={m.key}>{m.label}</option>)}
                </select>
              </label>
              <label className={s.field}>
                <span className="sr-only">Comparison</span>
                <select value={t.op || "gt"} onChange={(e) => p.onPatch({ trigger: { ...t, op: e.target.value as any } })} aria-label="Comparison">
                  <option value="gt">goes over</option><option value="gte">reaches</option><option value="lt">drops below</option><option value="lte">is at most</option>
                </select>
              </label>
              <label className={s.field}>
                <span className="sr-only">Line</span>
                <input type="number" value={t.value ?? 0} onChange={(e) => p.onPatch({ trigger: { ...t, value: Number(e.target.value) } })} aria-label="Line" className={s.short} />
                {STAT_METRICS.find((m) => m.key === t.metric)?.money && <small className={s.hint}>{inr(t.value || 0)}</small>}
              </label>
            </>
          )}
          {t.type === "webhook.in" && (
            <p className={s.hint}>
              {draft.id
                ? <>Other systems start it with <code>POST {origin}/api/public/automations/{draft.id}</code> and your Inbound API token (Settings → Plugins). Fields in the JSON they send can be used as {"{{field}}"}; a <code>qn</code> makes it about that quote.</>
                : "Save it first to get the address other systems call."}
            </p>
          )}
          {t.type === "api.received" && <p className={s.hint}>Orders and enquiries your website or another system sends through the Inbound API (Settings → Plugins).</p>}
          {t.type === "log.added" && (
            <label className={s.field}>
              <span>in</span>
              <select value={t.module || ""} onChange={(e) => p.onPatch({ trigger: { ...t, module: e.target.value || undefined } })} aria-label="Log module">
                <option value="">any log</option>
                {meta.logModules.map((m) => <option key={m.title} value={m.title}>{m.title}</option>)}
              </select>
            </label>
          )}
        </div>
      </div>

      <div className={s.block}>
        <h4><span>Only if</span><small>optional</small></h4>
        {draft.conditions.map((c, i) => {
          const def = defOf(c.field);
          const ops = opsFor(def);
          const op = OP_OPTIONS.find((o) => o.op === c.op);
          const setValue = (v: any) => setCond(i, { value: v });
          const choices = choicesFor(def, meta);
          const listId = `wf-c${i}-list`;
          return (
            <div className={s.line} key={i}>
              <label className={s.field}>
                <span className="sr-only">Condition {i + 1} field</span>
                <select value={c.field} onChange={(e) => { const d = defOf(e.target.value); setCond(i, { field: e.target.value, op: opsFor(d)[0][0], value: "" }); }}>
                  {groups.map((g) => (
                    <optgroup key={g} label={g}>
                      {fieldDefs.filter((f) => f.group === g).map((f) => <option key={f.key} value={f.key}>{f.label}</option>)}
                    </optgroup>
                  ))}
                </select>
              </label>
              <label className={s.field}>
                <span className="sr-only">Condition {i + 1} comparison</span>
                <select value={c.op} onChange={(e) => setCond(i, { op: e.target.value as any })}>
                  {ops.map(([o, label]) => <option key={o} value={o}>{label}</option>)}
                  {!ops.some(([o]) => o === c.op) && <option value={c.op}>{OP_OPTIONS.find((o) => o.op === c.op)?.label || c.op}</option>}
                </select>
              </label>
              {op?.needsValue && (
                <label className={s.field}>
                  <span className="sr-only">Condition {i + 1} value</span>
                  {def.type === "select" && choices ? (
                    <select value={String(c.value ?? "")} onChange={(e) => setValue(e.target.value)}>
                      <option value="">Choose…</option>
                      {choices.map(([v, l]) => <option key={v} value={v}>{l}</option>)}
                    </select>
                  ) : def.type === "date" ? (
                    <input type="date" value={String(c.value ?? "")} onChange={(e) => setValue(e.target.value)} />
                  ) : def.type === "number" ? (
                    <>
                      <input inputMode="decimal" value={String(c.value ?? "")} placeholder={c.field === "amount" ? "e.g. 100000" : "a number"} onChange={(e) => setValue(e.target.value)} />
                      {c.field === "amount" && c.value ? <small className={s.hint}>{inr(c.value)}</small> : null}
                    </>
                  ) : (
                    <>
                      <input list={choices ? listId : undefined} value={String(c.value ?? "")} placeholder={c.op === "in" ? "comma, separated" : def.source === "products" ? "item code or name" : "value"} onChange={(e) => setValue(e.target.value)} />
                      {choices && <datalist id={listId}>{choices.map(([v, l]) => <option key={v} value={v}>{l !== v ? l : undefined}</option>)}</datalist>}
                    </>
                  )}
                </label>
              )}
              <button className={s.icon} onClick={() => p.onPatch({ conditions: draft.conditions.filter((_, j) => j !== i) })} aria-label={`Remove condition ${i + 1}`}><X aria-hidden /></button>
            </div>
          );
        })}
        <button className={s.add} onClick={() => p.onPatch({ conditions: [...draft.conditions, { field: "amount", op: "gt", value: "" }] })}><Plus aria-hidden /> Add a condition</button>
      </div>

      <div className={s.block}>
        <h4><span>Then</span></h4>
        <ol className={s.actions}>
          {draft.actions.map((a, i) => (
            <li key={i} className={s.action}>
              <div className={s.line}>
                <span className={s.num}>{String(i + 1).padStart(2, "0")}</span>
                <label className={s.field}>
                  <span className="sr-only">Step {i + 1}</span>
                  <select value={a.type} onChange={(e) => p.onPatchAction(i, blankAction(e.target.value as ActionType))}>
                    {ACTION_GROUPS.map((g) => (
                      <optgroup key={g} label={g}>
                        {ACTION_OPTIONS.filter((o) => o.group === g).map((o) => <option key={o.type} value={o.type} disabled={(o.type === "slack" || o.type === "webhook") && !meta.plugins.includes(o.type)}>{o.label}{(o.type === "slack" || o.type === "webhook") && !meta.plugins.includes(o.type) ? " (turn on in Plugins)" : ""}</option>)}
                      </optgroup>
                    ))}
                  </select>
                </label>
                <div className={s.stepTools}>
                  <button className={s.icon} onClick={() => p.onMoveAction(i, -1)} disabled={i === 0} aria-label={`Move step ${i + 1} up`}><ArrowUp aria-hidden /></button>
                  <button className={s.icon} onClick={() => p.onMoveAction(i, 1)} disabled={i === draft.actions.length - 1} aria-label={`Move step ${i + 1} down`}><ArrowDown aria-hidden /></button>
                  <button className={`${s.icon} ${s.danger}`} onClick={() => p.onPatch({ actions: draft.actions.filter((_, j) => j !== i) })} aria-label={`Remove step ${i + 1}`}><X aria-hidden /></button>
                </div>
              </div>
              <ActionParams a={a} i={i} meta={meta} onChange={(next) => p.onPatchAction(i, next)} />
              {APPROVABLE.has(a.type) && (
                <>
                  <Switch on={!!a.approval} showLabel label="Wait for an OK in Permissions first" onChange={() => p.onPatchAction(i, { ...a, approval: !a.approval })} />
                  {CLIENT_FACING.has(a.type) && !a.approval && <p className={s.lock}>Sends to the client on its own. Turn the switch on to check each email first.</p>}
                </>
              )}
            </li>
          ))}
        </ol>
        <button className={s.add} onClick={() => p.onPatch({ actions: [...draft.actions, blankAction("create_task")] })} disabled={draft.actions.length >= 10}><Plus aria-hidden /> Add a step</button>
        <p className={s.hint}>Text can use {PLACEHOLDERS.slice(0, 7).join(" ")} {"{{tag}} {{reference}}"}. Email triggers add {"{{from}} {{subject}}"}; morning, weekly and monthly triggers add {"{{open_quotes}} {{quiet_quotes}} {{pipeline}}"}; a call from another system adds its own fields by name.</p>
      </div>

      <div className={s.bar}>
        <button className={s.secondary} onClick={p.onDryRun} disabled={p.busy === "dry"}><FlaskConical aria-hidden /> {p.busy === "dry" ? "Testing…" : "Dry run"}</button>
        <span className={s.grow} />
        <button className={s.ghost} onClick={p.onCancel}>Cancel</button>
        <button className={s.primary} onClick={p.onSave} disabled={p.busy === "save"}>{p.busy === "save" ? "Saving…" : "Save automation"}</button>
      </div>

      {p.dry && (
        <div className={s.dry} aria-live="polite">
          <h4>Dry run <small>nothing was sent or changed</small></h4>
          <p className={s.dryHead}>
            {p.dry.scanned ? `${p.dry.matched} of ${p.dry.scanned} quotes match today.` : "This is what one run would do."}
            {p.dry.matched > p.dry.samples.length ? ` Showing ${p.dry.samples.length}.` : ""}
          </p>
          {p.dry.samples.length === 0 ? <div className={s.emptySmall}>No quote matches right now.</div> : (
            <ul className={s.runs}>
              {p.dry.samples.map((x, i) => (
                <li key={x.quote_id || i} className={s.run}>
                  {x.qn && (
                    <div className={s.runHead}>
                      {x.quote_id && p.onOpenQuote ? <button className={s.qn} onClick={() => p.onOpenQuote!(x.quote_id!)}>{x.qn}</button> : <span className={s.qnText}>{x.qn}</span>}
                      <b>{x.client || "—"}</b>
                      <span className={s.when}>{x.status} · {x.amount != null ? inr(x.amount) : ""} · {x.days_quiet} days quiet</span>
                    </div>
                  )}
                  <ul className={s.steps}>{x.steps.map((st, j) => <li key={j}><i className={s[`d_${st.outcome}`] || ""} aria-hidden />{st.detail}</li>)}</ul>
                </li>
              ))}
            </ul>
          )}
        </div>
      )}
    </section>
  );
}

function ActionParams({ a, i, meta, onChange }: { a: WorkflowAction; i: number; meta: Meta; onChange: (a: WorkflowAction) => void }) {
  const pr = a.params || {};
  const set = (k: string, v: any) => onChange({ ...a, params: { ...pr, [k]: v } });
  const id = (k: string) => `wf-a${i}-${k}`;
  const people = (
    <>
      <option value="owner">The quote owner</option>
      <option value="creator">Whoever made this automation</option>
      {meta.members.map((m) => <option key={m.id} value={m.email}>{m.full_name ? `${m.full_name} (${m.email})` : m.email}</option>)}
    </>
  );
  const text = (k: string, label: string, ph = "", area = false) => (
    <label className={s.param} htmlFor={id(k)}>
      <span>{label}</span>
      {area
        ? <textarea id={id(k)} value={pr[k] ?? ""} placeholder={ph} onChange={(e) => set(k, e.target.value)} rows={3} />
        : <input id={id(k)} value={pr[k] ?? ""} placeholder={ph} onChange={(e) => set(k, e.target.value)} />}
    </label>
  );

  switch (a.type) {
    case "change_status":
      return (
        <div className={s.params}>
          <label className={s.param} htmlFor={id("status")}>
            <span>Stage</span>
            <select id={id("status")} value={pr.status || ""} onChange={(e) => set("status", e.target.value)}>
              <option value="">Choose a stage</option>
              {meta.statuses.map((x) => <option key={x} value={x}>{x}</option>)}
            </select>
          </label>
          {text("comment", "Note in the Status Log", "e.g. Moved by automation")}
        </div>
      );
    case "add_log_entry": {
      const mod = meta.logModules.find((m) => m.title === pr.module);
      return (
        <div className={s.params}>
          <label className={s.param} htmlFor={id("module")}>
            <span>Log module</span>
            <select id={id("module")} value={pr.module || ""} onChange={(e) => onChange({ ...a, params: { module: e.target.value, values: {} } })}>
              <option value="">Choose a log</option>
              {meta.logModules.map((m) => <option key={m.title} value={m.title}>{m.title}</option>)}
            </select>
          </label>
          {meta.logModules.length === 0 && <p className={s.hint}>No log modules yet. Turn on “Log?” for a module in the Field Configurator.</p>}
          {mod?.fields.filter((f) => f.type !== "logged_in" && f.type !== "file" && f.type !== "attachment").map((f) => {
            const vid = id(`v-${f.name}`);
            const v = pr.values?.[f.name] ?? "";
            const setV = (val: string) => set("values", { ...(pr.values || {}), [f.name]: val });
            const opts = f.type === "master_status" ? meta.statuses : f.type === "dropdown" ? String(f.options || "").split(",").map((o) => o.trim()).filter(Boolean) : null;
            return (
              <label key={f.name} className={s.param} htmlFor={vid}>
                <span>{f.label}</span>
                {opts ? (
                  <select id={vid} value={v} onChange={(e) => setV(e.target.value)}>
                    <option value="">—</option>
                    {opts.map((o) => <option key={o} value={o}>{o}</option>)}
                  </select>
                ) : <input id={vid} value={v} onChange={(e) => setV(e.target.value)} />}
              </label>
            );
          })}
        </div>
      );
    }
    case "create_task":
      return (
        <div className={s.params}>
          {text("title", "Task", "e.g. Raise PO for {{qn}}")}
          <label className={s.param} htmlFor={id("done")}>
            <span>Goes to</span>
            <select id={id("done")} value={pr.done ? "done" : "todo"} onChange={(e) => set("done", e.target.value === "done")}>
              <option value="todo">To-dos: someone has to do it</option>
              <option value="done">Done: a record of what this automation did</option>
            </select>
          </label>
          <label className={s.param} htmlFor={id("assign_to")}>
            <span>For</span>
            <select id={id("assign_to")} value={pr.assign_to || "unassigned"} onChange={(e) => set("assign_to", e.target.value)}>
              <option value="unassigned">Nobody in particular (the team)</option>
              {people}
            </select>
          </label>
          {!pr.done && <label className={s.param} htmlFor={id("due")}>
            <span>Due in (days)</span>
            <input id={id("due")} type="number" min={0} max={365} value={pr.due_in_days ?? ""} onChange={(e) => set("due_in_days", e.target.value === "" ? "" : Number(e.target.value))} className={s.short} />
          </label>}
          {text("note", "Note", "optional", true)}
        </div>
      );
    case "notify":
      return (
        <div className={s.params}>
          <label className={s.param} htmlFor={id("to")}>
            <span>Who</span>
            <select id={id("to")} value={pr.to || "managers"} onChange={(e) => set("to", e.target.value)}>
              <option value="managers">The managers</option>
              {people}
            </select>
          </label>
          {text("title", "Message", "e.g. {{qn}} approved: {{client}}")}
          {text("body", "More detail", "optional")}
        </div>
      );
    case "send_email":
      return (
        <div className={s.params}>
          {text("to", "To", "client — or an email address")}
          {text("subject", "Subject", "e.g. Your quotation {{qn}}")}
          {text("body", "Message", "Dear {{contact}}, …", true)}
        </div>
      );
    case "ai_follow_up":
      return (
        <div className={s.params}>
          <p className={s.hint}>Bloomgard AI writes it from the quote itself, in your AI Settings tone, and never invents prices or dates. It goes to the client email on the quote.</p>
          {text("instructions", "Extra instructions", "optional, e.g. mention that prices hold until month end", true)}
        </div>
      );
    case "assign":
      return (
        <div className={s.params}>
          <label className={s.param} htmlFor={id("to")}>
            <span>Hand it to</span>
            <select id={id("to")} value={pr.to || ""} onChange={(e) => set("to", e.target.value)}>
              <option value="">Choose someone</option>
              {meta.members.map((m) => <option key={m.id} value={m.email}>{m.full_name ? `${m.full_name} (${m.email})` : m.email}</option>)}
            </select>
          </label>
        </div>
      );
    case "add_note":
      return <div className={s.params}>{text("body", "Note", "Visible to the team only", true)}</div>;
    case "set_tag":
      return (
        <div className={s.params}>
          <div className={s.param}><span>Colour</span><TagPicker value={toTag(pr.color) || "orange"} onChange={(t) => set("color", t)} label={`Colour for step ${i + 1}`} /></div>
        </div>
      );
    case "http_request":
      return (
        <div className={s.params}>
          {text("url", "Web address (https)", "https://api.example.com/orders")}
          <label className={s.param} htmlFor={id("method")}>
            <span>Method</span>
            <select id={id("method")} value={pr.method || "POST"} onChange={(e) => set("method", e.target.value)}>
              {["POST", "PUT", "PATCH", "GET"].map((m) => <option key={m}>{m}</option>)}
            </select>
          </label>
          {pr.method !== "GET" && text("body", "What to send (JSON or text)", '{"qn":"{{qn}}","amount":"{{amount}}"}', true)}
          <p className={s.hint}>Public https addresses only. The step shows the answer's status in Recent runs.</p>
        </div>
      );
    case "ai_reply":
      return (
        <div className={s.params}>
          <label className={s.param} htmlFor={id("datasheet")}>
            <span>Use this datasheet</span>
            <select id={id("datasheet")} value={pr.datasheet || ""} onChange={(e) => set("datasheet", e.target.value)}>
              <option value="">Any that applies (by its “use when”)</option>
              {(meta.datasheets || []).map((d) => <option key={d} value={d}>{d}</option>)}
            </select>
          </label>
          {text("instructions", "Instructions for the AI", "e.g. Quote prices from the sheet, offer a call, keep it short", true)}
          <p className={s.hint}>Replies to the email that started it (or, on a quote, to its client), written the way the quote owner writes.</p>
        </div>
      );
    case "ai_summary":
      return (
        <div className={s.params}>
          <label className={s.param} htmlFor={id("to")}>
            <span>Where it goes</span>
            <select id={id("to")} value={pr.to || "note"} onChange={(e) => set("to", e.target.value)}>
              <option value="note">A team note on the quote</option>
              <option value="notify">A notification to the managers</option>
            </select>
          </label>
          {text("instructions", "Anything to focus on", "e.g. say whether the client sounds ready to order")}
        </div>
      );
    case "ai_tag":
      return (
        <div className={s.params}>
          {text("rules", "The rule", "e.g. red if over ₹5,00,000; green if the client has ordered before; blue for website orders; otherwise orange", true)}
        </div>
      );
    case "stats_report":
      return (
        <div className={s.params}>
          <label className={s.param} htmlFor={id("to")}>
            <span>Send to</span>
            <select id={id("to")} value={pr.to || "managers"} onChange={(e) => set("to", e.target.value)}>
              <option value="managers">The managers</option>
              {meta.plugins.includes("slack") && <option value="slack">Slack</option>}
              {meta.members.map((m) => <option key={m.id} value={m.email}>{m.full_name ? `${m.full_name} (${m.email})` : m.email}</option>)}
            </select>
          </label>
          {text("title", "Title", "Your numbers today")}
          <p className={s.hint}>Pipeline value, open and quiet quotes, new this week, won this month, unread emails and new leads.</p>
        </div>
      );
    case "ai_check":
      return (
        <div className={s.params}>
          {text("question", "Go on only if", "e.g. the email asks for a price or a quotation", true)}
          <p className={s.hint}>The AI reads what set this off (the quote, the email or the data) and answers yes or no. On a no, the steps below are skipped.</p>
        </div>
      );
    case "ai_task":
      return (
        <div className={s.params}>
          {text("instructions", "What should the AI do?", "e.g. Find quotes sent this week with no reply, write each client a short follow-up in our usual tone, and give me a task with the list", true)}
          <p className={s.hint}>For anything the other steps don't cover. Bloomgard AI works it out with the same tools as the chat (quotes, emails, company data, tasks, notes, tags), makes at most 6 changes per run, and can't change users, settings, the form or the catalogue. Turn on “Wait for an OK” below to have each change approved first.</p>
        </div>
      );
    case "send_quote_link":
      return (
        <div className={s.params}>
          {text("subject", "Subject", "Your quotation {{qn}}")}
          {text("message", "Message above the link", "Dear {{contact}}, thank you for your order. Your quotation {{qn}} for {{amount}} is ready:", true)}
          <p className={s.hint}>The client gets their own page for the quote: the items and total, with buttons to accept it or ask for changes.</p>
        </div>
      );
    case "slack":
    case "webhook":
      return <div className={s.params}>{text("text", "Message", "e.g. {{qn}} for {{client}} is now {{status}}")}</div>;
    default:
      return null;
  }
}

function Switch({ on, onChange, label, disabled, showLabel }: { on: boolean; onChange: () => void; label: string; disabled?: boolean; showLabel?: boolean }) {
  return (
    <button type="button" role="switch" aria-checked={on} aria-label={showLabel ? undefined : label} disabled={disabled} onClick={onChange} className={`${s.switch} ${on ? s.switchOn : ""}`}>
      <span className={s.track}><span className={s.dot} /></span>
      {showLabel && <span>{label}</span>}
    </button>
  );
}
