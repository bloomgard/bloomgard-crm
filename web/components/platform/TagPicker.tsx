"use client";

import { Check } from "lucide-react";
import { TAGS, TAG_STYLE, type Tag } from "@/lib/tags";
import s from "./TagPicker.module.css";

/** A round colour swatch for a quote's tag. */
export function TagDot({ tag, size = 10, title }: { tag: Tag; size?: number; title?: string }) {
  const st = TAG_STYLE[tag];
  return <span className={s.dot} style={{ width: size, height: size, background: st.fill, boxShadow: `inset 0 0 0 1px ${st.ring}` }} title={title ?? `${st.label} tag`} aria-label={`${st.label} tag`} role="img" />;
}

/**
 * Pick a colour tag. One colour (value) for a quote, or several (values) for a filter; a second
 * click on a picked colour clears it in the several-colours mode.
 */
export default function TagPicker({ value, values, onChange, onToggle, label = "Colour tag", size = 22 }: {
  value?: Tag; values?: Tag[]; onChange?: (t: Tag) => void; onToggle?: (t: Tag) => void; label?: string; size?: number;
}) {
  const multi = !!values;
  return (
    <div className={s.row} role={multi ? "group" : "radiogroup"} aria-label={label}>
      {TAGS.map((t) => {
        const st = TAG_STYLE[t];
        const on = multi ? values!.includes(t) : value === t;
        return (
          <button
            key={t} type="button" className={`${s.swatch} ${on ? s.on : ""}`}
            role={multi ? undefined : "radio"} aria-checked={multi ? undefined : on} aria-pressed={multi ? on : undefined}
            aria-label={st.label} title={st.label}
            style={{ width: size, height: size, background: st.fill, boxShadow: `inset 0 0 0 1px ${st.ring}` }}
            onClick={() => (multi ? onToggle?.(t) : onChange?.(t))}
          >
            {on && <Check className={s.tick} style={{ color: t === "white" || t === "yellow" ? "#16181d" : "#fff" }} aria-hidden />}
          </button>
        );
      })}
    </div>
  );
}
