"use client";

import React, { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  Search, Pen, RefreshCw, Star, Trash, RotateCcw, Paperclip, X, Loader2, ArrowLeft, MailOpen, Mail, FileText, Image as ImageIcon, Download, CornerUpLeft, Film, Music, Eye, ExternalLink,
} from "lucide-react";
import { api } from "@/lib/platform/client";
import { supabase } from "@/utils/supabaseClient";
import InboxLeadPanel from "./InboxLeadPanel";
import s from "./MailView.module.css";

type Folder = "inbox" | "unread" | "enquiries" | "starred" | "sent" | "trash";
type Thread = {
  id: string; ids: string[]; email_ids: string[]; subject: string; party: string; count: number; sent: number; unread: number;
  starred: boolean; files: number; last_at: string; last_dir: "in" | "out"; snippet: string;
};
type FileRef = { filename: string; content_type: string; size: number; path: string; url: string | null; download: string | null; inline?: boolean; content_id?: string | null };
type Message = {
  id: string; email_id?: string; dir: "in" | "out"; at: string; from: string; to: string[]; cc: string[]; subject: string; text: string; html: string;
  message_id?: string; read?: boolean; starred?: boolean; deleted?: boolean; sent_by?: string | null; source?: string; files: FileRef[];
};
type Lead = { id: string; kind: string; status: string; temperature: string; score: number };
type Upload = { key: string; name: string; size: number; path?: string; state: "uploading" | "ready" | "failed"; error?: string };

type Props = {
  onCompose: () => void;
  onOpenLead: (leadId: string) => void;
  onOpenQuote: (quoteId: string) => void;
  focusEmailId?: string;
  onFocusUsed?: () => void;
  docsLink?: React.ReactNode;
};

const FOLDERS: Array<[Folder, string]> = [["inbox", "Inbox"], ["unread", "Unread"], ["enquiries", "Enquiries"], ["starred", "Starred"], ["sent", "Sent"], ["trash", "Trash"]];
const MAX_FILE = 15 * 1024 * 1024;

const nameOf = (from: string) => {
  const m = String(from || "").match(/^\s*"?([^"<]+?)"?\s*<[^>]+>\s*$/);
  return (m?.[1] || String(from || "").replace(/<.*>/, "")).trim() || from;
};
const when = (iso: string) => {
  const d = new Date(iso), now = new Date();
  if (d.toDateString() === now.toDateString()) return d.toLocaleTimeString([], { hour: "numeric", minute: "2-digit" });
  return d.toLocaleDateString(undefined, { day: "numeric", month: "short", ...(d.getFullYear() !== now.getFullYear() ? { year: "numeric" } : {}) });
};
const size = (n: number) => (n < 1024 ? `${n} B` : n < 1024 * 1024 ? `${Math.round(n / 1024)} KB` : `${(n / 1024 / 1024).toFixed(1)} MB`);
const isImage = (f: { content_type: string; filename: string }) => /^image\//.test(f.content_type) || /\.(png|jpe?g|gif|webp)$/i.test(f.filename);
const escapeHtml = (t: string) => t.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");

/**
 * The Inbox: conversations, not single emails. Folders for incoming, unread, enquiries, starred,
 * sent and binned mail; a conversation opens with every message in order, its files, and a reply
 * box that can attach files. Replies stay in the client's thread.
 */
export default function MailView({ onCompose, onOpenLead, onOpenQuote, focusEmailId, onFocusUsed, docsLink }: Props) {
  const [folder, setFolder] = useState<Folder>("inbox");
  const [threads, setThreads] = useState<Thread[]>([]);
  const [counts, setCounts] = useState<Record<string, number>>({});
  const [q, setQ] = useState("");
  const [qInput, setQInput] = useState("");
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState("");
  const [leads, setLeads] = useState<Record<string, Lead>>({});
  const [open, setOpen] = useState<Thread | null>(null);
  const [messages, setMessages] = useState<Message[]>([]);
  const [loadingThread, setLoadingThread] = useState(false);
  const [expanded, setExpanded] = useState<Record<string, boolean>>({});
  const [reply, setReply] = useState("");
  const [aiDraft, setAiDraft] = useState("");
  const [uploads, setUploads] = useState<Upload[]>([]);
  const [sending, setSending] = useState(false);
  const [notice, setNotice] = useState("");
  const fileInput = useRef<HTMLInputElement>(null);
  const searchTimer = useRef<any>(null);

  // Each list request is numbered: when folders are switched quickly, only the newest answer is shown,
  // so Sent never shows the Inbox's conversations (or the other way round).
  const seq = useRef(0);
  const [refreshing, setRefreshing] = useState(false);
  const load = useCallback(async (quiet = false, f: Folder = folder) => {
    const n = ++seq.current;
    if (!quiet) setLoading(true);
    try {
      const r = await api<{ threads: Thread[]; counts: Record<string, number> }>(`/api/mail?folder=${f === "enquiries" ? "inbox" : f}&q=${encodeURIComponent(q)}`);
      if (n !== seq.current) return r.threads;
      setThreads(r.threads); setCounts(r.counts); setError("");
      const ids = r.threads.flatMap((t) => t.email_ids).slice(0, 150);
      if (ids.length) {
        api<{ leads: any[] }>(`/api/leads?status=all&email_ids=${ids.join(",")}`)
          .then((x) => setLeads(Object.fromEntries((x.leads || []).map((l) => [l.email_id, { id: l.id, kind: l.kind, status: l.status, temperature: l.temperature, score: l.score }]))))
          .catch(() => {});
      }
      return r.threads;
    } catch (e: any) { if (n === seq.current) setError(e.message); return []; }
    finally { if (n === seq.current) setLoading(false); }
  }, [folder, q]);
  const switchFolder = (k: Folder) => {
    if (k === folder) { load(); return; }
    setFolder(k); setOpen(null); setThreads([]); setError(""); setLoading(true);
  };

  useEffect(() => { load(); }, [load]);
  // new mail arrives on its own while the Inbox is open
  useEffect(() => { const t = setInterval(() => load(true), 60_000); return () => clearInterval(t); }, [load]);

  const leadOf = (t: Thread) => t.email_ids.map((id) => leads[id]).find((l) => l && l.status !== "discarded");
  const shown = useMemo(() => (folder === "enquiries" ? threads.filter((t) => leadOf(t)) : threads), [threads, folder, leads]); // eslint-disable-line react-hooks/exhaustive-deps
  const enquiries = useMemo(() => threads.filter((t) => { const l = leadOf(t); return l && l.status !== "converted"; }).length, [threads, leads]); // eslint-disable-line react-hooks/exhaustive-deps

  const openThread = useCallback(async (t: Thread) => {
    setOpen(t); setMessages([]); setExpanded({}); setReply(""); setAiDraft(""); setUploads([]); setNotice("");
    setLoadingThread(true);
    try {
      const r = await api<{ messages: Message[] }>(`/api/mail/thread?ids=${encodeURIComponent(t.ids.join(","))}`);
      setMessages(r.messages);
      const unreadIds = r.messages.filter((m) => m.dir === "in" && !m.read).map((m) => m.email_id as string);
      if (unreadIds.length) {
        api("/api/mail", { json: { action: "read", email_ids: unreadIds } }).catch(() => {});
        setThreads((xs) => xs.map((x) => (x.id === t.id ? { ...x, unread: 0 } : x)));
        setCounts((c) => ({ ...c, unread: Math.max(0, (c.unread || 0) - 1) }));
      }
    } catch (e: any) { setNotice(e.message); }
    finally { setLoadingThread(false); }
  }, []);

  // opened from elsewhere (a lead, the bell): find the conversation holding that email
  useEffect(() => {
    if (!focusEmailId) return;
    (async () => {
      setFolder("inbox");
      const list = await load(false, "inbox");
      const t = list.find((x) => x.email_ids.includes(focusEmailId));
      if (t) openThread(t);
      onFocusUsed?.();
    })();
  }, [focusEmailId]); // eslint-disable-line react-hooks/exhaustive-deps

  const act = async (change: "read" | "unread" | "star" | "unstar" | "trash" | "restore", t: Thread) => {
    try {
      await api("/api/mail", { json: { action: change, email_ids: t.email_ids } });
      if (change === "trash" || change === "restore") { setOpen(null); await load(true); return; }
      setThreads((xs) => xs.map((x) => x.id !== t.id ? x : { ...x, ...(change === "star" ? { starred: true } : change === "unstar" ? { starred: false } : change === "unread" ? { unread: 1 } : { unread: 0 }) }));
      if (open?.id === t.id) setOpen({ ...t, starred: change === "star" ? true : change === "unstar" ? false : t.starred });
      if (change === "unread") setOpen(null);
      load(true);
    } catch (e: any) { setNotice(e.message); }
  };

  /* --------------------------------------------------------------------------- files to send */
  const addFiles = async (list: FileList | null) => {
    if (!list?.length) return;
    for (const f of Array.from(list).slice(0, 10)) {
      const key = `${f.name}-${f.size}-${Math.random()}`;
      if (f.size > MAX_FILE) { setUploads((u) => [...u, { key, name: f.name, size: f.size, state: "failed", error: "over 15 MB" }]); continue; }
      setUploads((u) => [...u, { key, name: f.name, size: f.size, state: "uploading" }]);
      try {
        const slot = await api<{ path: string; token: string }>("/api/mail/upload", { json: { filename: f.name, size: f.size } });
        const { error: upErr } = await supabase.storage.from("email-files").uploadToSignedUrl(slot.path, slot.token, f, { contentType: f.type || "application/octet-stream" });
        if (upErr) throw new Error(upErr.message);
        setUploads((u) => u.map((x) => (x.key === key ? { ...x, state: "ready", path: slot.path } : x)));
      } catch (e: any) {
        setUploads((u) => u.map((x) => (x.key === key ? { ...x, state: "failed", error: e.message } : x)));
      }
    }
    if (fileInput.current) fileInput.current.value = "";
  };

  const lastIn = [...messages].reverse().find((m) => m.dir === "in");
  const lastOut = [...messages].reverse().find((m) => m.dir === "out");
  const replyTo = lastIn ? lastIn.from : lastOut?.to?.[0] || open?.party || "";
  const subject = (open?.subject || "").replace(/^(re:\s*)+/i, "");

  const sendReply = async () => {
    if (!open || !reply.trim() || sending) return;
    if (uploads.some((u) => u.state === "uploading")) { setNotice("Wait for the files to finish uploading."); return; }
    setSending(true); setNotice("");
    try {
      const res = await api<{ success: boolean; files: number }>("/api/inbox/reply", {
        json: {
          emailId: lastIn?.email_id || null,
          outboundId: !lastIn && lastOut ? lastOut.id.slice(2) : null,
          to: (String(replyTo).match(/<([^>]+)>/)?.[1] || replyTo).trim(),
          subject: `Re: ${subject}`,
          htmlBody: escapeHtml(reply).replace(/\n/g, "<br/>"),
          files: uploads.filter((u) => u.state === "ready").map((u) => ({ path: u.path, filename: u.name })),
          draft: aiDraft || null,
        },
      });
      setReply(""); setAiDraft(""); setUploads([]);
      setNotice(`Sent${res.files ? ` with ${res.files} file${res.files === 1 ? "" : "s"}` : ""}.`);
      const list = await load(true);
      const again = list.find((x) => x.id === open.id || x.email_ids.some((id) => open.email_ids.includes(id))) || open;
      const r = await api<{ messages: Message[] }>(`/api/mail/thread?ids=${encodeURIComponent(again.ids.join(","))}`);
      setOpen(again); setMessages(r.messages);
    } catch (e: any) { setNotice(e.message); }
    finally { setSending(false); }
  };

  /** Refresh: the list and, when one is open, the conversation too. */
  const refresh = async () => {
    if (refreshing) return;
    setRefreshing(true); setNotice("");
    try {
      const list = await load();
      if (open) {
        const again = list.find((x) => x.id === open.id || x.email_ids.some((id) => open.email_ids.includes(id)));
        if (again) { const r = await api<{ messages: Message[] }>(`/api/mail/thread?ids=${encodeURIComponent(again.ids.join(","))}`); setOpen(again); setMessages(r.messages); }
      }
    } catch (e: any) { setNotice(e.message); }
    finally { setRefreshing(false); }
  };

  const total = (f: Folder) => (f === "enquiries" ? enquiries : f === "inbox" ? 0 : counts[f] || 0);

  return (
    <div className={`${s.wrap} ${open ? s.reading : ""}`} data-testid="inbox-layout">
      <section className={s.listPane} aria-label="Conversations">
        <header className={s.head}>
          <div className={s.titleRow}>
            <div className="flex items-center gap-3 min-w-0"><h2 className="text-3xl font-bold text-gray-900">Inbox</h2>{docsLink}</div>
            <div className={s.headBtns}>
              <button type="button" onClick={onCompose} className="agent-btn agent-btn--primary"><Pen className="w-3.5 h-3.5" />Compose</button>
              <button type="button" onClick={refresh} disabled={refreshing} aria-busy={refreshing} className="agent-btn" aria-label="Refresh" title="Refresh"><RefreshCw className={`w-3.5 h-3.5 ${refreshing ? "animate-spin" : ""}`} />{refreshing ? "Refreshing…" : "Refresh"}</button>
            </div>
          </div>
          <div className={s.search}>
            <Search aria-hidden />
            <input value={qInput} placeholder="Search emails..." aria-label="Search emails"
              onChange={(e) => { const v = e.target.value; setQInput(v); clearTimeout(searchTimer.current); searchTimer.current = setTimeout(() => setQ(v), 300); }} />
          </div>
          <div className="qv-tabs" role="tablist" aria-label="Folders">
            {FOLDERS.map(([k, label]) => (
              <button key={k} role="tab" aria-selected={folder === k} className={`qv-tab ${folder === k ? "qv-tab--on" : ""}`} onClick={() => switchFolder(k)}>
                {label}{total(k) ? ` ${total(k)}` : ""}
              </button>
            ))}
          </div>
        </header>

        <div className={s.list}>
          {error && <p className={s.error} role="alert">{error}</p>}
          {loading && !shown.length ? <p className={s.empty}><Loader2 className="w-4 h-4 animate-spin" /> Loading…</p> : null}
          {!loading && !shown.length && (
            <p className={s.empty}>{q ? "Nothing matches that search." : folder === "sent" ? "Nothing sent yet. Replies and emails you send appear here." : folder === "trash" ? "Trash is empty." : folder === "inbox" ? "No emails yet. Forward client mail to your inbound address to see it here." : "Nothing here."}</p>
          )}
          {shown.map((t) => {
            const lead = leadOf(t);
            const on = open?.id === t.id;
            return (
              <div key={t.id} role="button" tabIndex={0} aria-current={on} onClick={() => openThread(t)} onKeyDown={(e) => { if (e.key === "Enter") openThread(t); }}
                className={`${s.row} ${on ? s.rowOn : ""} ${t.unread ? s.rowUnread : ""}`} data-thread={t.id}>
                <div className={s.rowTop}>
                  <span className={s.party}>
                    {t.unread > 0 && <i className={s.dot} aria-label="unread" />}
                    <span className={s.trunc}>{folder === "sent" && t.last_dir === "out" ? `To: ${t.party}` : nameOf(t.party)}</span>
                    {t.count > 1 && <b className={s.count} aria-label={`${t.count} messages`}>{t.count}</b>}
                  </span>
                  <span className={s.date}>{when(t.last_at)}</span>
                </div>
                <div className={s.subject}>
                  {lead && <span className={`inbox-lead inbox-lead--${lead.temperature}`} title={`Enquiry, scored ${lead.score}`}>{lead.status === "converted" ? "Quoted" : `Lead · ${lead.temperature}`}</span>}
                  <span className={s.trunc}>{t.subject}</span>
                </div>
                <div className={s.snippet}>
                  <span className={s.trunc}>{t.last_dir === "out" ? "You: " : ""}{t.snippet}</span>
                  {t.files > 0 && <Paperclip className={s.clip} aria-label={`${t.files} file${t.files === 1 ? "" : "s"}`} />}
                  {folder !== "sent" && folder !== "trash" && (
                    <button type="button" className={s.star} aria-label={t.starred ? "Unstar" : "Star"} onClick={(e) => { e.stopPropagation(); act(t.starred ? "unstar" : "star", t); }}>
                      <Star className={t.starred ? s.starOn : ""} />
                    </button>
                  )}
                </div>
              </div>
            );
          })}
        </div>
      </section>

      <section className={s.readPane} aria-label="Conversation">
        {!open ? (
          <div className={s.placeholder}><div className="agent-orb opacity-60" aria-hidden /><p>Select an email to read it</p></div>
        ) : (
          <div className={s.reader}>
            <div className={s.readHead}>
              <button type="button" className={s.back} onClick={() => setOpen(null)} aria-label="Back to the list"><ArrowLeft /></button>
              <h2 className="inbox-subject text-gray-900">{open.subject}</h2>
              <div className={s.readBtns}>
                {folder === "trash" ? (
                  <button type="button" className={s.iconBtn} onClick={() => act("restore", open)} title="Move back to the inbox" aria-label="Restore"><RotateCcw /></button>
                ) : open.email_ids.length > 0 && (
                  <>
                    <button type="button" className={s.iconBtn} onClick={() => act(open.starred ? "unstar" : "star", open)} title="Star" aria-label={open.starred ? "Unstar" : "Star"}><Star className={open.starred ? s.starOn : ""} /></button>
                    <button type="button" className={s.iconBtn} onClick={() => act("unread", open)} title="Mark as unread" aria-label="Mark as unread"><Mail /></button>
                    <button type="button" className={`${s.iconBtn} ${s.danger}`} onClick={() => act("trash", open)} title="Delete" aria-label="Delete"><Trash /></button>
                  </>
                )}
              </div>
            </div>

            {loadingThread && <p className={s.empty}><Loader2 className="w-4 h-4 animate-spin" /> Opening…</p>}
            <ol className={s.thread}>
              {messages.map((m, i) => {
                const isOpen = expanded[m.id] ?? i >= messages.length - 2;
                return (
                  <li key={m.id} className={`${s.msg} ${m.dir === "out" ? s.msgOut : ""}`}>
                    <button type="button" className={s.msgHead} onClick={() => setExpanded((x) => ({ ...x, [m.id]: !isOpen }))} aria-expanded={isOpen}>
                      <span className={s.avatar} aria-hidden>{m.dir === "out" ? <CornerUpLeft /> : nameOf(m.from).slice(0, 1).toUpperCase()}</span>
                      <span className={s.who}>
                        <b>{m.dir === "out" ? (m.sent_by ? `You${m.sent_by ? ` (${m.sent_by})` : ""}` : "Sent automatically") : nameOf(m.from)}</b>
                        <small>{m.dir === "out" ? `to ${m.to.join(", ")}${m.cc.length ? `, cc ${m.cc.join(", ")}` : ""}` : (String(m.from).match(/<([^>]+)>/)?.[1] || m.from)}</small>
                      </span>
                      {m.files.length > 0 && <Paperclip className={s.clip} aria-hidden />}
                      <time className={s.date} dateTime={m.at}>{new Date(m.at).toLocaleString([], { dateStyle: "medium", timeStyle: "short" })}</time>
                    </button>
                    {isOpen ? (
                      <>
                        <MessageBody m={m} />
                        {m.files.length > 0 && <Files files={m.files} />}
                      </>
                    ) : (
                      <p className={s.collapsed}>{(m.text || "").replace(/\s+/g, " ").slice(0, 140)}</p>
                    )}
                  </li>
                );
              })}
            </ol>

            {folder !== "trash" && (
              <div className={s.composer}>
                <p className={s.replyTo}>Reply to <b>{nameOf(replyTo)}</b></p>
                <textarea id="inbox-reply" aria-label="Reply" value={reply} onChange={(e) => setReply(e.target.value)} placeholder="Type your reply here..." rows={5} />
                {uploads.length > 0 && (
                  <ul className={s.uploads} aria-label="Files to send">
                    {uploads.map((u) => (
                      <li key={u.key} className={u.state === "failed" ? s.upFail : ""}>
                        {u.state === "uploading" ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <Paperclip className="w-3.5 h-3.5" />}
                        <span className={s.trunc}>{u.name}</span><small>{u.state === "failed" ? u.error : size(u.size)}</small>
                        <button type="button" aria-label={`Remove ${u.name}`} onClick={() => setUploads((x) => x.filter((y) => y.key !== u.key))}><X /></button>
                      </li>
                    ))}
                  </ul>
                )}
                <div className={s.composerBar}>
                  <input ref={fileInput} type="file" multiple className="hidden" onChange={(e) => addFiles(e.target.files)} aria-label="Attach files" />
                  <button type="button" className={s.iconBtn} onClick={() => fileInput.current?.click()} title="Attach files (up to 15 MB each)" aria-label="Attach files"><Paperclip /></button>
                  {notice && <span className={s.notice} role="status">{notice}</span>}
                  <button type="button" onClick={sendReply} disabled={sending || !reply.trim()} className="agent-btn agent-btn--primary">
                    {sending ? "Sending..." : "Send Reply"}
                  </button>
                </div>
              </div>
            )}

            {lastIn?.email_id && (
              <div className="mt-4">
                <InboxLeadPanel
                  key={lastIn.email_id}
                  emailId={lastIn.email_id}
                  onOpenLead={onOpenLead}
                  onOpenQuote={onOpenQuote}
                  onUseReply={(body) => {
                    setReply(body); setAiDraft(body);
                    setTimeout(() => { const el = document.getElementById("inbox-reply"); el?.scrollIntoView({ behavior: "smooth", block: "center" }); (el as any)?.focus(); }, 30);
                  }}
                />
              </div>
            )}
          </div>
        )}
      </section>
    </div>
  );
}

/** The message as plain text; the original formatting (pictures in the email) one click away, sandboxed. */
function MessageBody({ m }: { m: Message }) {
  const [formatted, setFormatted] = useState(!m.text && !!m.html);
  const html = useMemo(() => {
    if (!m.html) return "";
    // pictures placed in the email ("cid:") point at the copies we kept
    let h = m.html;
    for (const f of m.files) if (f.content_id && f.url) h = h.split(`cid:${f.content_id}`).join(f.url);
    return `<base target="_blank"><style>body{font:14px/1.55 -apple-system,Segoe UI,Roboto,sans-serif;color:#1f2430;margin:0;word-wrap:break-word}img{max-width:100%;height:auto}</style>${h}`;
  }, [m.html, m.files]);
  return (
    <div className={s.body}>
      {formatted && html ? (
        <iframe title="Email" sandbox="allow-same-origin allow-popups allow-popups-to-escape-sandbox" srcDoc={html} className={s.frame}
          onLoad={(e) => { const d = (e.target as HTMLIFrameElement).contentDocument; if (d) (e.target as HTMLIFrameElement).style.height = `${Math.min(1600, d.body.scrollHeight + 24)}px`; }} />
      ) : (
        <div className={s.text}>{m.text ? <Linked text={m.text} /> : "No content."}</div>
      )}
      {m.html && m.text && (
        <button type="button" className={s.toggle} onClick={() => setFormatted((v) => !v)}>
          {formatted ? <><FileText className="w-3 h-3" /> Show as text</> : <><MailOpen className="w-3 h-3" /> Show original formatting</>}
        </button>
      )}
    </div>
  );
}

/** Web addresses in plain text become links that open in a new tab. */
const URL_RE = /\b((?:https?:\/\/|www\.)[^\s<>"']+[^\s<>"'.,;:!?)\]])/gi;
function Linked({ text }: { text: string }) {
  const parts = text.split(URL_RE);
  return <>{parts.map((p, i) => (i % 2 ? <a key={i} href={/^www\./i.test(p) ? `https://${p}` : p} target="_blank" rel="noopener noreferrer" className={s.link}>{p}</a> : p))}</>;
}

const kindOf = (f: FileRef) =>
  isImage(f) ? "image"
  : /^video\//.test(f.content_type) || /\.(mp4|webm|mov|m4v|ogv)$/i.test(f.filename) ? "video"
  : /^audio\//.test(f.content_type) || /\.(mp3|wav|m4a|ogg|aac)$/i.test(f.filename) ? "audio"
  : /pdf/.test(f.content_type) || /\.pdf$/i.test(f.filename) ? "pdf" : "other";

/**
 * The message's files, open in the message itself: pictures shown, videos and sound play in place,
 * a PDF opens in a viewer on click. Anything else opens in a new tab or downloads.
 */
function Files({ files }: { files: FileRef[] }) {
  const [pdf, setPdf] = useState<string | null>(null);
  // pictures already placed in the email body are listed last, as small chips
  const list = files.filter((f) => !(f.inline && f.content_id && isImage(f)));
  const media = list.filter((f) => f.url && ["image", "video", "audio"].includes(kindOf(f)));
  const rest = list.filter((f) => !media.includes(f)).concat(files.filter((f) => f.inline && f.content_id && isImage(f)));
  return (
    <div className={s.attach}>
      {media.length > 0 && (
        <div className={s.media}>
          {media.map((f) => {
            const k = kindOf(f);
            return (
              <figure key={f.path} className={s.mediaItem}>
                {k === "image" ? (
                  <a href={f.url!} target="_blank" rel="noopener noreferrer" title={`Open ${f.filename} full size`}>
                    {/* eslint-disable-next-line @next/next/no-img-element */}
                    <img src={f.url!} alt={f.filename} loading="lazy" />
                  </a>
                ) : k === "video" ? (
                  <video src={f.url!} controls preload="metadata" aria-label={f.filename} />
                ) : (
                  <audio src={f.url!} controls preload="none" aria-label={f.filename} />
                )}
                <figcaption>
                  {k === "video" ? <Film aria-hidden /> : k === "audio" ? <Music aria-hidden /> : <ImageIcon aria-hidden />}
                  <span className={s.trunc}>{f.filename}</span><small>{size(f.size)}</small>
                  {f.download && <a href={f.download} download={f.filename} aria-label={`Download ${f.filename}`}><Download /></a>}
                </figcaption>
              </figure>
            );
          })}
        </div>
      )}
      {rest.length > 0 && (
        <ul className={s.files} aria-label="Attachments">
          {rest.map((f) => {
            const k = kindOf(f);
            return (
              <li key={f.path}>
                {isImage(f) && f.url ? (
                  <a href={f.url} target="_blank" rel="noopener noreferrer" className={s.thumb} title={f.filename}>
                    {/* eslint-disable-next-line @next/next/no-img-element */}
                    <img src={f.url} alt={f.filename} loading="lazy" />
                  </a>
                ) : k === "pdf" && f.url ? (
                  <button type="button" className={s.fileIcon} title={`Preview ${f.filename}`} onClick={() => setPdf(pdf === f.url ? null : f.url)}><Eye /></button>
                ) : (
                  <a href={f.url || "#"} target="_blank" rel="noopener noreferrer" className={s.fileIcon} title={`Open ${f.filename}`}><FileText /></a>
                )}
                <span className={s.fileMeta}>
                  <span className={s.trunc}>{f.filename}</span>
                  <small>
                    {size(f.size)}
                    {k === "pdf" && f.url && <> · <button type="button" className={s.inlineBtn} onClick={() => setPdf(pdf === f.url ? null : f.url)}>{pdf === f.url ? "Close" : "Preview"}</button></>}
                    {k !== "pdf" && f.url && <> · <a href={f.url} target="_blank" rel="noopener noreferrer"><ExternalLink className="w-3 h-3 inline" /> Open</a></>}
                    {f.download && <> · <a href={f.download} download={f.filename}><Download className="w-3 h-3 inline" /> Download</a></>}
                  </small>
                </span>
              </li>
            );
          })}
        </ul>
      )}
      {pdf && <iframe src={pdf} title="PDF preview" className={s.pdf} />}
    </div>
  );
}
