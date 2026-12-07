"use client";

import { useEffect, useMemo, useRef, useState } from "react";
import { X } from "lucide-react";
import { api } from "@/lib/platform/client";
import { clearOnSessionChange } from "@/lib/platform/sessionCache";

/**
 * Email addresses as chips: Enter, comma, semicolon, space or Tab (or leaving the field) turns
 * what was typed into a chip; Backspace on an empty field removes the last one; pasting a list
 * splits it. The value stays a comma-separated string, so senders need no change.
 *
 * While typing, addresses used before (this person's own mail, their clients, colleagues) are
 * offered in a list: arrows to move, Enter or a click to pick.
 */
const EMAIL = /^[^\s@<>"',;]+@[^\s@<>"',;]+\.[^\s@<>"',;]+$/;
const split = (s: string) => String(s || "").split(/[,;\s]+/).map((x) => x.replace(/^.*<([^>]+)>.*$/, "$1").trim()).filter(Boolean);

type Contact = { email: string; name: string; uses: number; kind: "mail" | "client" | "team" };
let contacts: Promise<Contact[]> | null = null;
const loadContacts = () => (contacts ||= api<{ contacts: Contact[] }>("/api/mail/contacts").then((r) => r.contacts).catch(() => { contacts = null; return []; }));
clearOnSessionChange(() => { contacts = null; });
const KIND = { mail: "", client: "Client", team: "Team" } as const;

export default function RecipientInput({ value, onChange, placeholder, label }: {
  value: string; onChange: (v: string) => void; placeholder?: string; label: string;
}) {
  const chips = split(value);
  const [text, setText] = useState("");
  const [all, setAll] = useState<Contact[]>([]);
  const [focused, setFocused] = useState(false);
  const [active, setActive] = useState(0);
  const input = useRef<HTMLInputElement>(null);
  useEffect(() => { let live = true; loadContacts().then((c) => { if (live) setAll(c); }); return () => { live = false; }; }, []);

  const set = (list: string[]) => onChange(list.join(", "));
  const commit = (raw = text) => {
    const add = split(raw);
    if (add.length) set([...chips, ...add.filter((a) => !chips.some((c) => c.toLowerCase() === a.toLowerCase()))]);
    setText(""); setActive(0);
  };
  const remove = (i: number) => set(chips.filter((_, j) => j !== i));

  const matches = useMemo(() => {
    const t = text.trim().toLowerCase();
    if (!t) return [];
    const taken = new Set(chips.map((c) => c.toLowerCase()));
    return all.filter((c) => !taken.has(c.email) && (c.email.includes(t) || c.name.toLowerCase().includes(t)))
      .sort((a, b) => Number(b.email.startsWith(t) || b.name.toLowerCase().startsWith(t)) - Number(a.email.startsWith(t) || a.name.toLowerCase().startsWith(t)))
      .slice(0, 8);
  }, [text, all, value]); // eslint-disable-line react-hooks/exhaustive-deps
  const showList = focused && matches.length > 0;

  return (
    <div className="rcpt" onClick={() => input.current?.focus()}>
      {chips.map((c, i) => (
        <span key={`${c}-${i}`} className={`rcpt__chip ${EMAIL.test(c) ? "" : "rcpt__chip--bad"}`} title={EMAIL.test(c) ? c : `${c} is not a valid email address`}>
          {c}
          <button type="button" aria-label={`Remove ${c}`} onClick={(e) => { e.stopPropagation(); remove(i); }}><X className="w-3 h-3" /></button>
        </span>
      ))}
      <span className="rcpt__wrap">
        <input
          ref={input}
          type="text"
          inputMode="email"
          autoComplete="off"
          role="combobox"
          aria-expanded={showList}
          aria-autocomplete="list"
          value={text}
          aria-label={label}
          placeholder={chips.length ? "" : placeholder}
          className="rcpt__input"
          onFocus={() => setFocused(true)}
          onChange={(e) => {
            const v = e.target.value;
            if (/[,;\s]$/.test(v)) commit(v); else { setText(v); setActive(0); }
          }}
          onKeyDown={(e) => {
            if (showList && (e.key === "ArrowDown" || e.key === "ArrowUp")) {
              e.preventDefault();
              setActive((a) => (e.key === "ArrowDown" ? (a + 1) % matches.length : (a - 1 + matches.length) % matches.length));
            } else if (showList && (e.key === "Enter" || e.key === "Tab")) { e.preventDefault(); commit(matches[active]?.email || text); }
            else if ((e.key === "Enter" || e.key === "Tab") && text.trim()) { e.preventDefault(); commit(); }
            else if (e.key === "Enter") e.preventDefault();
            else if (e.key === "Escape") setFocused(false);
            else if (e.key === "Backspace" && !text && chips.length) remove(chips.length - 1);
          }}
          onPaste={(e) => {
            const t = e.clipboardData.getData("text");
            if (/[,;\s]/.test(t.trim())) { e.preventDefault(); commit(`${text}${t}`); }
          }}
          onBlur={() => { setFocused(false); if (text.trim()) commit(); }}
        />
        {showList && (
          <ul className="rcpt__list" role="listbox" aria-label="Addresses used before">
            {matches.map((c, i) => (
              <li key={c.email} role="option" aria-selected={i === active} className={i === active ? "rcpt__opt rcpt__opt--on" : "rcpt__opt"}
                onMouseDown={(e) => { e.preventDefault(); commit(c.email); }} onMouseEnter={() => setActive(i)}>
                <b>{c.name || c.email}</b>
                {c.name && <span>{c.email}</span>}
                {KIND[c.kind] && <em>{KIND[c.kind]}</em>}
              </li>
            ))}
          </ul>
        )}
      </span>
    </div>
  );
}
