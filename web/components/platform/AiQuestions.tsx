"use client";

import { useCallback, useEffect, useState } from "react";
import { Sparkles, Send, Check } from "lucide-react";
import { api } from "@/lib/platform/client";
import s from "./AiQuestions.module.css";

type Q = { id: string; about: string; subject: string; question: string; options: string[]; free?: boolean; context?: string; status: string; answer?: string | null; answered_by?: string | null; answered_at?: string | null };

/**
 * Bloomgard AI's questions, so it learns the workspace faster: who someone is, how to answer them,
 * what a product is for. A quick answer or a typed one; Skip dismisses. On Home it shows a few;
 * in Company data → Auto-captured all of them, with what was answered before.
 */
export default function AiQuestions({ compact = false, onCount }: { compact?: boolean; onCount?: (n: number) => void }) {
  const [list, setList] = useState<Q[]>([]);
  const [typed, setTyped] = useState<Record<string, string>>({});
  const [busy, setBusy] = useState("");
  const [err, setErr] = useState("");
  const [thanks, setThanks] = useState("");

  const load = useCallback(async () => {
    try {
      const r = await api<{ questions: Q[] }>(`/api/ai-questions${compact ? "" : "?all=1"}`);
      setList(r.questions); onCount?.(r.questions.filter((q) => q.status === "open").length);
    } catch (e: any) { setErr(e.message); }
  }, [compact]); // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => { load(); }, [load]);

  const answer = async (q: Q, a: string | null) => {
    setBusy(q.id); setErr("");
    try {
      await api("/api/ai-questions", { json: { id: q.id, answer: a } });
      setThanks(a ? "Thanks, noted in Auto-captured." : "");
      await load();
    } catch (e: any) { setErr(e.message); }
    finally { setBusy(""); }
  };

  const open = list.filter((q) => q.status === "open");
  const done = list.filter((q) => q.status !== "open");
  if (compact && !open.length) return null;

  return (
    <section className={`${s.wrap} ${compact ? s.compact : ""}`} aria-label="Questions from Bloomgard AI">
      <header className={s.head}>
        <Sparkles aria-hidden />
        <b>{open.length ? `Bloomgard AI has ${open.length} question${open.length === 1 ? "" : "s"}` : "No questions right now"}</b>
        <span>{open.length ? "Your answers help it reply and fill quotes the way your company does." : "It asks when it meets someone or something it cannot place."}</span>
      </header>
      {err && <p className={s.error} role="alert">{err}</p>}
      {thanks && <p className={s.thanks} role="status"><Check aria-hidden />{thanks}</p>}
      <ul className={s.list}>
        {(compact ? open.slice(0, 3) : open).map((q) => (
          <li key={q.id} className={s.q} data-question={q.about}>
            <p className={s.text}>{q.question}{q.context ? <small> · {q.context}</small> : null}</p>
            {q.options?.length > 0 && (
              <div className={s.choices}>
                {q.options.map((o) => <button key={o} type="button" disabled={busy === q.id} onClick={() => answer(q, o)}>{o}</button>)}
              </div>
            )}
            <form className={s.typed} onSubmit={(e) => { e.preventDefault(); if (typed[q.id]?.trim()) answer(q, typed[q.id]); }}>
              <input value={typed[q.id] || ""} onChange={(e) => setTyped({ ...typed, [q.id]: e.target.value })} placeholder={q.free ? "Type the answer…" : "Or type something else…"} aria-label={`Answer: ${q.question}`} />
              <button type="submit" disabled={busy === q.id || !typed[q.id]?.trim()} aria-label="Send answer"><Send aria-hidden /></button>
              <button type="button" className={s.skip} disabled={busy === q.id} onClick={() => answer(q, null)}>Skip</button>
            </form>
          </li>
        ))}
      </ul>
      {!compact && done.length > 0 && (
        <details className={s.done}>
          <summary>Answered before ({done.length})</summary>
          <ul>{done.map((q) => <li key={q.id}><span>{q.question}</span><b>{q.status === "dismissed" ? "Skipped" : q.answer}</b><small>{q.answered_by}</small></li>)}</ul>
        </details>
      )}
    </section>
  );
}
