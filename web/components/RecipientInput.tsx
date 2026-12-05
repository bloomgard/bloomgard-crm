"use client";

import { useRef, useState } from "react";
import { X } from "lucide-react";

/**
 * Email addresses as chips: Enter, comma, semicolon, space or Tab (or leaving the field) turns
 * what was typed into a chip; Backspace on an empty field removes the last one; pasting a list
 * splits it. The value stays a comma-separated string, so senders need no change.
 */
const EMAIL = /^[^\s@<>"',;]+@[^\s@<>"',;]+\.[^\s@<>"',;]+$/;
const split = (s: string) => String(s || "").split(/[,;\s]+/).map((x) => x.replace(/^.*<([^>]+)>.*$/, "$1").trim()).filter(Boolean);

export default function RecipientInput({ value, onChange, placeholder, label }: {
  value: string; onChange: (v: string) => void; placeholder?: string; label: string;
}) {
  const chips = split(value);
  const [text, setText] = useState("");
  const input = useRef<HTMLInputElement>(null);

  const set = (list: string[]) => onChange(list.join(", "));
  const commit = (raw = text) => {
    const add = split(raw);
    if (add.length) set([...chips, ...add.filter((a) => !chips.some((c) => c.toLowerCase() === a.toLowerCase()))]);
    setText("");
  };
  const remove = (i: number) => set(chips.filter((_, j) => j !== i));

  return (
    <div className="rcpt" onClick={() => input.current?.focus()}>
      {chips.map((c, i) => (
        <span key={`${c}-${i}`} className={`rcpt__chip ${EMAIL.test(c) ? "" : "rcpt__chip--bad"}`} title={EMAIL.test(c) ? c : `${c} is not a valid email address`}>
          {c}
          <button type="button" aria-label={`Remove ${c}`} onClick={(e) => { e.stopPropagation(); remove(i); }}><X className="w-3 h-3" /></button>
        </span>
      ))}
      <input
        ref={input}
        type="text"
        inputMode="email"
        autoComplete="email"
        value={text}
        aria-label={label}
        placeholder={chips.length ? "" : placeholder}
        className="rcpt__input"
        onChange={(e) => {
          const v = e.target.value;
          if (/[,;\s]$/.test(v)) commit(v); else setText(v);
        }}
        onKeyDown={(e) => {
          if ((e.key === "Enter" || e.key === "Tab") && text.trim()) { e.preventDefault(); commit(); }
          else if (e.key === "Enter") e.preventDefault();
          else if (e.key === "Backspace" && !text && chips.length) remove(chips.length - 1);
        }}
        onPaste={(e) => {
          const t = e.clipboardData.getData("text");
          if (/[,;\s]/.test(t.trim())) { e.preventDefault(); commit(`${text}${t}`); }
        }}
        onBlur={() => { if (text.trim()) commit(); }}
      />
    </div>
  );
}
