"use client";

import { useRef, useState } from "react";
import { X } from "lucide-react";

/**
 * A dropdown's options as chips: type one and press Enter (or a comma) to add it, × removes it,
 * Backspace in the empty box removes the last, and pasting a list (commas or lines) adds them all.
 * The value stays the comma-separated text the form has always saved.
 */
const split = (s: string) => String(s || "").split(/[,\n]+/).map((x) => x.trim()).filter(Boolean);

export default function OptionChips({ value, onChange, placeholder, label, disabled }: {
  value: string; onChange: (v: string) => void; placeholder?: string; label: string; disabled?: boolean;
}) {
  const chips = split(value);
  const [text, setText] = useState("");
  const input = useRef<HTMLInputElement>(null);
  const set = (list: string[]) => onChange(list.join(", "));
  const commit = (raw = text) => {
    const add = split(raw).filter((a) => !chips.some((c) => c.toLowerCase() === a.toLowerCase()));
    if (add.length) set([...chips, ...add]);
    setText("");
  };

  return (
    <div className={`optc ${disabled ? "optc--off" : ""}`} onClick={() => input.current?.focus()}>
      {chips.map((c, i) => (
        <span key={`${c}-${i}`} className="optc__chip">
          {c}
          {!disabled && <button type="button" aria-label={`Remove option ${c}`} onClick={(e) => { e.stopPropagation(); set(chips.filter((_, j) => j !== i)); }}><X className="w-3 h-3" /></button>}
        </span>
      ))}
      {!disabled && (
        <input
          ref={input} value={text} aria-label={label} placeholder={chips.length ? "Add…" : placeholder} className="optc__input"
          onChange={(e) => { const v = e.target.value; if (/,$/.test(v)) commit(v); else setText(v); }}
          onKeyDown={(e) => {
            if (e.key === "Enter") { e.preventDefault(); if (text.trim()) commit(); }
            else if (e.key === "Backspace" && !text && chips.length) set(chips.slice(0, -1));
          }}
          onPaste={(e) => { const t = e.clipboardData.getData("text"); if (/[,\n]/.test(t)) { e.preventDefault(); commit(`${text},${t}`); } }}
          onBlur={() => { if (text.trim()) commit(); }}
        />
      )}
    </div>
  );
}
