"use client";

import { useEffect, useState } from "react";
import { Loader2, RefreshCw, X } from "lucide-react";
import { api } from "@/lib/platform/client";
import s from "./WritingStyle.module.css";

type Entry = { id: string; at: string; subject: string; kind: "written" | "edited" | "history"; text: string; draft?: string };
type View = { enabled: boolean; summary: string; based_on: number; updated_at: string | null; counts: { written: number; edited: number; history: number }; recent: Entry[] };

const KIND: Record<Entry["kind"], string> = { written: "Written by you", edited: "AI draft you changed", history: "Earlier reply" };

/**
 * Settings → Your Profile: how Bloomgard AI writes for you. It learns from replies you send (and
 * AI drafts you change); you can see what it learned, make it forget a reply, or turn it off.
 */
export default function WritingStyle() {
  const [v, setV] = useState<View | null>(null);
  const [busy, setBusy] = useState("");
  const [err, setErr] = useState("");
  const [open, setOpen] = useState<string>("");

  const run = async (json?: any) => {
    setErr("");
    try { setV(json ? await api<View>("/api/style", { json }) : await api<View>("/api/style")); }
    catch (e: any) { setErr(e.message); }
    finally { setBusy(""); }
  };
  useEffect(() => { run(); }, []);

  if (!v) return <section className={s.box}><h3>How Bloomgard AI writes for you</h3><p className={s.muted}>{err || "Loading…"}</p></section>;
  const total = v.counts.written + v.counts.edited + v.counts.history;
  return (
    <section className={s.box} aria-label="How Bloomgard AI writes for you">
      <div className={s.head}>
        <div>
          <h3>How Bloomgard AI writes for you</h3>
          <p className={s.muted}>It reads the replies you send, and what you change in its drafts, so the emails it drafts for you sound like you. Only your own replies, never your colleagues'.</p>
        </div>
        <label className={s.switch}>
          <input type="checkbox" checked={v.enabled} disabled={!!busy} onChange={(e) => { setBusy("toggle"); run({ action: "toggle", enabled: e.target.checked }); }} />
          <span>{v.enabled ? "Learning on" : "Learning off"}</span>
        </label>
      </div>

      <p className={s.counts}>
        <b>{v.counts.written}</b> written by you · <b>{v.counts.edited}</b> AI drafts you changed{v.counts.history ? <> · <b>{v.counts.history}</b> earlier replies</> : null}
      </p>

      {v.enabled && (
        v.summary ? (
          <div className={s.summary}>
            <div className={s.summaryHead}>
              <span>Your style, as it understands it</span>
              <button type="button" className={s.link} disabled={!!busy} onClick={() => { setBusy("refresh"); run({ action: "refresh" }); }}>
                {busy === "refresh" ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <RefreshCw className="w-3.5 h-3.5" />} Refresh
              </button>
            </div>
            <div className={s.summaryText}>{v.summary}</div>
          </div>
        ) : (
          <p className={s.muted}>{total < 3 ? `It needs a few more replies from you (${total} so far) before it describes your style. Until then it uses the workspace's tone from AI Settings.` : "Your style description is made the next time the AI drafts something for you."}</p>
        )
      )}

      {v.recent.length > 0 && (
        <ul className={s.list} aria-label="Replies it learns from">
          {v.recent.map((e) => (
            <li key={e.id}>
              <button type="button" className={s.row} aria-expanded={open === e.id} onClick={() => setOpen(open === e.id ? "" : e.id)}>
                <span className={`${s.kind} ${s[e.kind]}`}>{KIND[e.kind]}</span>
                <span className={s.subject}>{e.subject || "(no subject)"}</span>
                <time>{new Date(e.at).toLocaleDateString(undefined, { day: "numeric", month: "short" })}</time>
              </button>
              {open === e.id && (
                <div className={s.detail}>
                  {e.draft && <><p className={s.label}>The AI wrote</p><pre className={s.draft}>{e.draft}</pre><p className={s.label}>You sent</p></>}
                  <pre>{e.text}</pre>
                  <button type="button" className={s.forget} onClick={() => { setBusy("forget"); run({ action: "forget", id: e.id }); }}><X className="w-3.5 h-3.5" /> Don't learn from this one</button>
                </div>
              )}
            </li>
          ))}
        </ul>
      )}
      {err && <p className={s.error} role="alert">{err}</p>}
    </section>
  );
}
