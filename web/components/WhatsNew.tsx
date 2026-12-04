"use client";

import { useEffect, useRef, useState } from "react";
import { LayoutDashboard, Sparkles, Workflow, ExternalLink, X } from "lucide-react";

import { WHATS_NEW_KEY } from "@/lib/whatsNew";

/** "What's new" after a release: on every visit until "Don't show again" is ticked (lib/whatsNew.ts). */

const TOPICS = [
  {
    icon: LayoutDashboard,
    title: "A new feel",
    points: [
      "More room to work: click the Bloomgard logo to fold the sidebar away, and point at the left edge to peek at it.",
      "Home is your assistant, with live numbers and your latest quotes.",
      "The inbox reads as conversations, with Sent mail and files, and quotes carry colour tags.",
    ],
  },
  {
    icon: Sparkles,
    title: "AI capabilities",
    points: [
      "Bloomgard AI writes the way you do, learning from the replies you send.",
      "Follow ups come with three drafts written for each quote, with the best fit picked for you.",
      "Replies use your company datasheets, you can attach a spreadsheet in chat, and you see every step it takes. Changes still wait for your OK.",
    ],
  },
  {
    icon: Workflow,
    title: "Automation and team features",
    points: [
      "Automations run at any time of day, every few hours, or once on a date. Describe one in your own words and the AI builds it.",
      "New AI steps: “AI checks something” and “AI does it”, for anything the ready-made steps don’t cover.",
      "Approvals on the OK list, a Team page with chat, and website orders that start automations.",
    ],
  },
];

export default function WhatsNew({ docsUrl }: { docsUrl: string }) {
  const [open, setOpen] = useState(false);
  const [dontShow, setDontShow] = useState(false);
  const continueRef = useRef<HTMLButtonElement>(null);

  useEffect(() => {
    try { if (localStorage.getItem(WHATS_NEW_KEY) !== "1") setOpen(true); } catch { setOpen(true); }
  }, []);

  useEffect(() => {
    if (!open) return;
    continueRef.current?.focus();
    const onKey = (e: KeyboardEvent) => { if (e.key === "Escape") close(); };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open, dontShow]);

  const close = () => {
    try {
      if (dontShow) localStorage.setItem(WHATS_NEW_KEY, "1");
      else localStorage.removeItem(WHATS_NEW_KEY);
    } catch { /* private mode: it simply shows again */ }
    setOpen(false);
  };

  if (!open) return null;
  return (
    <div className="wn" role="presentation" onMouseDown={(e) => { if (e.target === e.currentTarget) close(); }}>
      <div className="wn__card" role="dialog" aria-modal="true" aria-labelledby="wn-title">
        <button type="button" className="wn__x" onClick={close} aria-label="Close"><X className="w-4 h-4" aria-hidden /></button>
        <p className="wn__kicker">Bloomgard CMA</p>
        <h2 id="wn-title" className="wn__title">What&rsquo;s new</h2>
        <div className="wn__topics">
          {TOPICS.map(({ icon: Icon, title, points }) => (
            <section key={title} className="wn__topic" aria-label={title}>
              <span className="wn__icon" aria-hidden><Icon className="w-4 h-4" /></span>
              <div>
                <h3>{title}</h3>
                <ul>{points.map((p) => <li key={p}>{p}</li>)}</ul>
              </div>
            </section>
          ))}
        </div>
        <p className="wn__more">Explore more on the docs.</p>
        <div className="wn__foot">
          <label className="wn__check">
            <input type="checkbox" checked={dontShow} onChange={(e) => setDontShow(e.target.checked)} />
            Don&rsquo;t show again
          </label>
          <div className="wn__actions">
            <a className="wn__btn wn__btn--ghost" href={docsUrl} target="_blank" rel="noopener noreferrer" onClick={close}>
              Open docs <ExternalLink className="w-3.5 h-3.5" aria-hidden />
            </a>
            <button ref={continueRef} type="button" className="wn__btn wn__btn--primary" onClick={close}>Continue</button>
          </div>
        </div>
      </div>
    </div>
  );
}
