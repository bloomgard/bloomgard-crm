"use client";

import { useCallback, useEffect, useMemo, useState } from "react";
import { api } from "@/lib/platform/client";
import { supabase } from "@/utils/supabaseClient";
import s from "./PluginsView.module.css";

type Field = { key: string; label: string; type: "url" | "text" | "secret"; placeholder?: string; help?: string; required?: boolean };
type State = {
  id: string; type: string; enabled: boolean; config: Record<string, any>; events?: string[];
  last_delivery?: { at: string; ok: boolean; status?: number; error?: string } | null;
} | null;
type Plugin = {
  type: string; name: string; blurb: string; category: string; needsAccount: boolean; needs?: string;
  fields: Field[]; hasEvents: boolean; state: State;
};
type AppItem = { key: string; kind: string; text: string; granted: boolean };
type App = {
  id: string; connected: boolean; registered: boolean; key_last4: string | null; issued_at: string | null; issued_by: string | null;
  name: string | null; provider: string | null; description: string | null; homepage: string | null; version: string | null;
  app_id: string | null; host: string | null; registered_at: string | null; items: AppItem[];
  read_tools: Array<{ name: string; title: string }>; request_id: string | null;
  last_call: { at: string; ok: boolean; error?: string } | null;
  security?: { key_exchange: string | null; signed_only: boolean } | null;
};
type Payload = { apps?: App[]; can_manage: boolean; is_admin?: boolean; ecommerce_pending?: Array<{ id: string; scopes: string[]; by: string | null }>; ecommerce_automations_pending?: { id: string; names: string[] } | null; scopes: Array<{ id: string; label: string }>; events: Array<{ type: string; label: string }>; plugins: Plugin[] };

const GROUPS = ["Automation", "Data in", "Accounting", "Channels"];
const when = (iso?: string) => (iso ? new Date(iso).toLocaleString() : "");

/**
 * Settings → Plugins. Connect the workspace to other systems: a signed webhook, Slack, an inbound
 * API for website enquiry forms, and an accounting export. WhatsApp and Calls are listed with what
 * they need, since they run on the owner's own accounts. Agents can look; managers change things.
 */
export default function PluginsView({ isManager }: { isManager: boolean }) {
  const [data, setData] = useState<Payload | null>(null);
  const [error, setError] = useState("");

  const load = useCallback(async () => {
    try { setData(await api<Payload>("/api/plugins")); setError(""); }
    catch (e: any) { setError(e.message); }
  }, []);
  useEffect(() => { load(); }, [load]);

  const canManage = isManager && !!data?.can_manage;

  if (error && !data) return <p className={s.error} role="alert">{error}</p>;
  if (!data) return <p className={s.muted}>Loading plugins…</p>;

  return (
    <div className={s.wrap} data-testid="plugins-view">
      <p className={s.intro}>
        Plugins connect Bloomgard to the rest of your tools. Workflows can use them too, for example
        &ldquo;post to Slack when a quote is approved&rdquo;.{!canManage && " Only managers and admins can change them."}
      </p>
      {GROUPS.map((g) => {
        const items = data.plugins.filter((p) => p.category === g);
        if (!items.length) return null;
        return (
          <section key={g} className={s.group} aria-labelledby={`pg-${g}`}>
            <h3 id={`pg-${g}`} className={s.groupTitle}>{g}</h3>
            <div className={s.list}>
              {items.map((p) => (
                <PluginCard key={p.type} p={p} events={data.events} scopes={data.scopes} canManage={canManage} onChanged={load} isAdmin={!!data.is_admin} pending={data.ecommerce_pending || []} autoPending={data.ecommerce_automations_pending || null} />
              ))}
            </div>
          </section>
        );
      })}
      <Apps apps={data.apps || []} canManage={canManage} isAdmin={!!data.is_admin} onChanged={load} />
    </div>
  );
}

/**
 * Plugins made by any company. A manager makes a key; the plugin sends the CMA its manifest (what it
 * needs); an admin approves that once in Permissions. Admins can take any single part back here.
 */
function Apps({ apps, canManage, isAdmin, onChanged }: { apps: App[]; canManage: boolean; isAdmin: boolean; onChanged: () => void }) {
  const [token, setToken] = useState("");
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState("");
  const connect = async () => {
    setBusy(true); setErr("");
    try { const out = await api<{ token: string }>("/api/plugins", { json: { type: "app", action: "key" } }); setToken(out.token); onChanged(); }
    catch (e: any) { setErr(e.message); } finally { setBusy(false); }
  };
  return (
    <section className={s.group} aria-labelledby="pg-apps" data-testid="apps">
      <h3 id="pg-apps" className={s.groupTitle}>Plugins from other companies</h3>
      <p className={s.muted}>
        Any company can build a plugin for Bloomgard. It says what it needs (create quotes, keep a datasheet, add
        automations, give Bloomgard AI tools) and an admin approves that once, in Permissions. Nothing works before that.
      </p>
      <div className={s.list}>
        {apps.map((a) => <AppCard key={a.id} a={a} canManage={canManage} isAdmin={isAdmin} onChanged={onChanged} />)}
      </div>
      {canManage && (
        <div className={s.actions}>
          <button type="button" className={s.btn} disabled={busy} onClick={connect}>{busy ? "Working…" : "Connect a plugin"}</button>
        </div>
      )}
      {token && (
        <div className={s.tokenBox} role="status">
          <p><b>Copy this key now and paste it into the plugin.</b> It is shown only once. The plugin then tells Bloomgard what it needs, and an admin approves that in Permissions.</p>
          <code className={s.token}>{token}</code>
        </div>
      )}
      {err && <p className={s.error} role="alert">{err}</p>}
    </section>
  );
}

const KIND_ORDER = ["Permission", "Talks to", "Datasheet", "Automation", "AI tool that reads", "AI tool that changes things", "Is told"];

function AppCard({ a, canManage, isAdmin, onChanged }: { a: App; canManage: boolean; isAdmin: boolean; onChanged: () => void }) {
  const [busy, setBusy] = useState("");
  const [msg, setMsg] = useState<{ ok: boolean; text: string } | null>(null);
  const [token, setToken] = useState("");
  const [tool, setTool] = useState(a.read_tools[0]?.name || "");
  const [input, setInput] = useState("{}");
  const [answer, setAnswer] = useState("");
  const waiting = a.items.filter((i) => !i.granted).length;
  const status = !a.registered ? "Not set up yet" : waiting ? "Waiting for approval" : "On";

  const act = async (label: string, body: Record<string, unknown>, question?: string) => {
    if (question && !window.confirm(question)) return;
    setBusy(label); setMsg(null);
    try {
      const out = await api<any>("/api/plugins", { json: { type: "app", id: a.id, ...body } });
      if (out?.token) setToken(out.token);
      onChanged();
    } catch (e: any) { setMsg({ ok: false, text: e.message }); } finally { setBusy(""); }
  };
  const tryIt = async () => {
    let parsed: unknown;
    try { parsed = JSON.parse(input || "{}"); } catch { setMsg({ ok: false, text: "The input is not valid JSON." }); return; }
    setBusy("try"); setMsg(null); setAnswer("");
    try { const out = await api<any>("/api/plugins", { json: { type: "app", id: a.id, action: "try", tool, input: parsed } }); setAnswer(JSON.stringify(out.result, null, 2)); }
    catch (e: any) { setMsg({ ok: false, text: e.message }); } finally { setBusy(""); }
  };

  const groups = KIND_ORDER.map((k) => [k, a.items.filter((i) => i.kind === k)] as const).filter(([, l]) => l.length);

  return (
    <article className={s.card} data-plugin="app" data-app={a.app_id || ""}>
      <header className={s.head}>
        <div className={s.titleCol}>
          <h4 className={s.name}>{a.name || "New plugin"}</h4>
          <p className={s.blurb}>
            {a.registered
              ? <>{a.provider}{a.version ? ` · version ${a.version}` : ""}{a.host ? ` · ${a.host}` : ""}{a.description ? <><br />{a.description}</> : null}</>
              : <>Key ending <code>••••{a.key_last4}</code> made {when(a.issued_at || undefined)}{a.issued_by ? ` by ${a.issued_by}` : ""}. Paste it into the plugin; it will say here what it needs.</>}
          </p>
        </div>
        <span className={`${s.pill} ${status === "On" ? s.pillOn : s.pillWait}`}>{status}</span>
      </header>

      {groups.length > 0 && (
        <fieldset className={s.appItems} disabled={!isAdmin || !!busy} data-testid="app-items">
          <legend className={s.label}>{isAdmin ? "What it may do (untick to take it back)" : "What it asks for"}</legend>
          {groups.map(([k, l]) => (
            <div key={k} className={s.appGroup}>
              <p className={s.help}>{k}</p>
              {l.map((i) => (
                <label key={i.key} className={s.check}>
                  <input type="checkbox" checked={i.granted} onChange={(e) => act(`grant:${i.key}`, { action: "grant", key: i.key, on: e.target.checked })} />
                  <span>{i.text}{!i.granted && <em className={s.waiting}> · waiting for approval</em>}</span>
                </label>
              ))}
            </div>
          ))}
        </fieldset>
      )}
      {waiting > 0 && <p className={s.muted}>{isAdmin ? "Approve it in Permissions, or tick what you allow here." : "Waiting for an admin to approve it in Permissions."}</p>}

      {isAdmin && a.read_tools.length > 0 && (
        <details className={s.fields}>
          <summary>Try a tool</summary>
          <label className={s.field}>
            <span className={s.label}>Tool</span>
            <select className={s.input} value={tool} onChange={(e) => setTool(e.target.value)}>
              {a.read_tools.map((t) => <option key={t.name} value={t.name}>{t.title}</option>)}
            </select>
          </label>
          <label className={s.field}>
            <span className={s.label}>Input (JSON)</span>
            <textarea className={s.input} rows={3} value={input} onChange={(e) => setInput(e.target.value)} spellCheck={false} />
          </label>
          <div className={s.actions}><button type="button" className={s.btnGhost} disabled={!!busy || !tool} onClick={tryIt}>{busy === "try" ? "Asking…" : "Run"}</button></div>
          {answer && <pre className={s.curl}>{answer}</pre>}
        </details>
      )}

      {canManage && (
        <div className={s.actions}>
          <button type="button" className={s.btnGhost} disabled={!!busy} onClick={() => act("key", { action: "key" }, "Make a new key? The current one stops working straight away.")}>{busy === "key" ? "Working…" : "Make a new key"}</button>
          <button type="button" className={s.btnGhost} disabled={!!busy} onClick={() => act("off", { action: "disconnect" }, `Disconnect ${a.name || "this plugin"}? Its key stops working and its automations are switched off. What it already made stays.`)}>Disconnect</button>
        </div>
      )}
      {token && (
        <div className={s.tokenBox} role="status">
          <p><b>Copy this key now.</b> It is shown only once.</p>
          <code className={s.token}>{token}</code>
        </div>
      )}
      {a.security && (
        <p className={s.last} data-testid="app-security">
          {a.security.key_exchange ? "Secret agreed with post-quantum encryption (ML-KEM-768 + X25519), never sent" : "Secret sent once over HTTPS"}
          {" · "}{a.security.signed_only ? "every request it makes is signed and works once" : "it may call with its key alone"}
        </p>
      )}
      {a.last_call && (
        <p className={`${s.last} ${a.last_call.ok ? "" : s.lastBad}`}>Last call {when(a.last_call.at)}: {a.last_call.ok ? "answered" : a.last_call.error}</p>
      )}
      {msg && <p className={msg.ok ? s.ok : s.error} role="status">{msg.text}</p>}
    </article>
  );
}

function PluginCard({ p, events, scopes, canManage, onChanged, isAdmin, pending, autoPending }: { p: Plugin; events: Payload["events"]; scopes: Payload["scopes"]; canManage: boolean; onChanged: () => void; isAdmin: boolean; pending: NonNullable<Payload["ecommerce_pending"]>; autoPending: Payload["ecommerce_automations_pending"] }) {
  const on = !!p.state?.enabled;
  const [config, setConfig] = useState<Record<string, string>>(() => Object.fromEntries(p.fields.map((f) => [f.key, String(p.state?.config?.[f.key] ?? "")])));
  const [picked, setPicked] = useState<string[]>(p.state?.events || ["quote.created", "quote.status_changed"]);
  const [busy, setBusy] = useState("");
  const [msg, setMsg] = useState<{ ok: boolean; text: string } | null>(null);

  useEffect(() => {
    setConfig(Object.fromEntries(p.fields.map((f) => [f.key, String(p.state?.config?.[f.key] ?? "")])));
    setPicked(p.state?.events || ["quote.created", "quote.status_changed"]);
  }, [p]);

  const dirty = useMemo(() =>
    p.fields.some((f) => f.type !== "secret" && String(p.state?.config?.[f.key] ?? "") !== config[f.key])
    || (p.hasEvents && JSON.stringify([...(p.state?.events || ["quote.created", "quote.status_changed"])].sort()) !== JSON.stringify([...picked].sort())),
  [p, config, picked]);

  const run = async (label: string, fn: () => Promise<any>) => {
    setBusy(label); setMsg(null);
    try { await fn(); } catch (e: any) { setMsg({ ok: false, text: e.message }); }
    finally { setBusy(""); }
  };

  const save = (enabled?: boolean) => run("save", async () => {
    const body: any = { type: p.type, config, events: p.hasEvents ? picked : undefined };
    if (typeof enabled === "boolean") body.enabled = enabled;
    await api("/api/plugins", { json: body });
    setMsg({ ok: true, text: typeof enabled === "boolean" ? (enabled ? `${p.name} is on.` : `${p.name} is off.`) : "Saved." });
    onChanged();
  });

  const test = () => run("test", async () => {
    const out = await api<{ ok: boolean; detail: string }>("/api/plugins", { json: { type: p.type, action: "test" } });
    setMsg({ ok: out.ok, text: out.ok ? `Test sent. ${out.detail}` : `Test failed. ${out.detail}` });
    onChanged();
  });

  const status = p.needsAccount ? "Needs your account" : on ? "On" : "Off";

  return (
    <article className={s.card} data-plugin={p.type}>
      <header className={s.head}>
        <div className={s.titleCol}>
          <h4 className={s.name}>{p.name}</h4>
          <p className={s.blurb}>{p.blurb}</p>
        </div>
        <span className={`${s.pill} ${p.needsAccount ? s.pillWait : on ? s.pillOn : ""}`}>{status}</span>
        {(p.fields.length > 0 || p.hasEvents) && (
          <button
            type="button" role="switch" aria-checked={on} aria-label={`${p.name} on or off`}
            disabled={!canManage || !!busy}
            className={`${s.switch} ${on ? s.switchOn : ""}`}
            onClick={() => save(!on)}
          ><span className={s.track}><span className={s.dot} /></span></button>
        )}
      </header>

      {p.needsAccount && <p className={s.needs}>{p.needs}</p>}

      {p.fields.length > 0 && (
        <div className={s.fields}>
          {p.fields.map((f) => (
            <label key={f.key} className={s.field}>
              <span className={s.label}>{f.label}{f.required ? "" : " (optional)"}</span>
              <input
                className={s.input}
                type={f.type === "url" ? "url" : "text"}
                value={config[f.key] ?? ""}
                placeholder={f.placeholder}
                readOnly={!canManage || f.type === "secret"}
                onChange={(e) => setConfig((c) => ({ ...c, [f.key]: e.target.value }))}
                autoComplete="off" spellCheck={false}
              />
              {f.help && <span className={s.help}>{f.help}</span>}
            </label>
          ))}
        </div>
      )}

      {p.hasEvents && (
        <fieldset className={s.events} disabled={!canManage}>
          <legend className={s.label}>Send when</legend>
          {events.map((e) => (
            <label key={e.type} className={s.check}>
              <input type="checkbox" checked={picked.includes(e.type)}
                onChange={(ev) => setPicked((cur) => ev.target.checked ? [...cur, e.type] : cur.filter((x) => x !== e.type))} />
              {e.label}
            </label>
          ))}
        </fieldset>
      )}

      {(p.type === "webhook" || p.type === "slack") && canManage && (
        <div className={s.actions}>
          <button type="button" className={s.btn} disabled={!dirty || !!busy} onClick={() => save()}>{busy === "save" ? "Saving…" : "Save"}</button>
          <button type="button" className={s.btnGhost} disabled={!!busy || !p.state?.config?.url} onClick={test}>{busy === "test" ? "Sending…" : "Send a test"}</button>
        </div>
      )}

      {p.type === "inbound_api" && <InboundApi p={p} canManage={canManage} onChanged={onChanged} />}
      {p.type === "ecommerce" && <Ecommerce p={p} scopes={scopes} canManage={canManage} onChanged={onChanged} isAdmin={isAdmin} pending={pending} autoPending={autoPending} />}
      {p.type === "accounting_export" && <Export canManage={canManage} />}

      {p.state?.last_delivery && (
        <p className={`${s.last} ${p.state.last_delivery.ok ? "" : s.lastBad}`}>
          Last delivery {when(p.state.last_delivery.at)}: {p.state.last_delivery.ok ? `delivered (HTTP ${p.state.last_delivery.status})` : p.state.last_delivery.error}
        </p>
      )}
      {msg && <p className={msg.ok ? s.ok : s.error} role="status">{msg.text}</p>}
    </article>
  );
}

function InboundApi({ p, canManage, onChanged }: { p: Plugin; canManage: boolean; onChanged: () => void }) {
  const [token, setToken] = useState("");
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState("");
  const [copied, setCopied] = useState(false);
  const on = !!p.state?.enabled && !!p.state?.config?.token_last4;
  const origin = typeof window !== "undefined" ? window.location.origin : "";
  const curl = `curl -X POST ${origin}/api/public/quotes \\
  -H "Authorization: Bearer ${token || "YOUR_TOKEN"}" \\
  -H "Content-Type: application/json" \\
  -d '{"client_name":"Acme Exports","client_email":"buyer@acme.com","phone":"+91 98100 00000",
       "reference":"ORDER-1042","status":"Approved","tag":"blue",
       "message":"Paid online","items":[{"item_name":"Cotton Poplin","quantity":500,"rate":120,"uom":"MTR"}]}'`;

  const rotate = async () => {
    if (on && !window.confirm("Make a new token? The current one stops working straight away.")) return;
    setBusy(true); setErr("");
    try { const out = await api<{ token: string }>("/api/plugins", { json: { type: "inbound_api", action: "rotate" } }); setToken(out.token); onChanged(); }
    catch (e: any) { setErr(e.message); } finally { setBusy(false); }
  };
  const off = async () => {
    if (!window.confirm("Turn the Inbound API off? Anything using the token will be refused.")) return;
    setBusy(true); setErr("");
    try { await api("/api/plugins", { json: { type: "inbound_api", enabled: false } }); setToken(""); onChanged(); }
    catch (e: any) { setErr(e.message); } finally { setBusy(false); }
  };

  return (
    <div className={s.inbound}>
      <p className={s.muted}>
        {on ? <>Token ending <code>••••{p.state?.config?.token_last4}</code>, made {when(p.state?.config?.issued_at)}. New quotes arrive as Inquiry (or the stage you send), matched to your catalogue.</>
          : "Off. Make a token to let another system create quotes here."}
      </p>
      {canManage && (
        <div className={s.actions}>
          <button type="button" className={s.btn} disabled={busy} onClick={rotate}>{busy ? "Working…" : on ? "Make a new token" : "Make a token"}</button>
          {on && <button type="button" className={s.btnGhost} disabled={busy} onClick={off}>Turn off</button>}
        </div>
      )}
      {token && (
        <div className={s.tokenBox} role="status">
          <p><b>Copy this token now.</b> It is shown only once.</p>
          <code className={s.token}>{token}</code>
        </div>
      )}
      {(on || token) && (
        <div className={s.curlWrap}>
          <pre className={s.curl}>{curl}</pre>
          <button type="button" className={s.btnGhost} onClick={() => { navigator.clipboard?.writeText(curl); setCopied(true); setTimeout(() => setCopied(false), 1500); }}>{copied ? "Copied" : "Copy example"}</button>
        </div>
      )}
      {(on || token) && (
        <details className={s.fields}>
          <summary>What you can send</summary>
          <dl>
            <dt>client_name</dt><dd>Required. The customer or company.</dd>
            <dt>client_email, contact_person, phone, address</dt><dd>Their details. The email is where an automation can send their quote link.</dd>
            <dt>items</dt><dd>A list of <code>{"{ item_code, item_name, quantity, rate, uom }"}</code>. Matched to your catalogue; a <code>rate</code> you send (your website price) is kept.</dd>
            <dt>reference</dt><dd>Your own number for it, such as the website order number. Automations can use it as <code>{"{{reference}}"}</code>.</dd>
            <dt>status</dt><dd>One of your stages, e.g. <code>Approved</code> for a paid order. Inquiry if left out.</dd>
            <dt>tag</dt><dd>Colour tag: orange (default), blue, red, yellow, green, purple, white or black.</dd>
            <dt>message</dt><dd>Any note; shown on the quote.</dd>
          </dl>
          <p>Send it from your website's server (its backend code), never from code that runs in the shopper's browser: anyone could read the token there. Automations see these quotes as coming from <b>website</b> (Automations → condition <i>Came from</i> is <i>website</i>).</p>
        </details>
      )}
      {err && <p className={s.error} role="alert">{err}</p>}
    </div>
  );
}

/** The key BeC-P connects with, and what it is allowed to do. */
function Ecommerce({ p, scopes, canManage, onChanged, isAdmin, pending, autoPending }: { p: Plugin; scopes: Payload["scopes"]; canManage: boolean; onChanged: () => void; isAdmin: boolean; pending: NonNullable<Payload["ecommerce_pending"]>; autoPending?: Payload["ecommerce_automations_pending"] }) {
  const on = !!p.state?.enabled;
  const granted: string[] = p.state?.config?.scopes || [];
  const [picked, setPicked] = useState<string[]>(on ? granted : scopes.map((x) => x.id));
  // follow what is saved only when that changes, so a reload never undoes boxes just ticked
  const savedKey = JSON.stringify([...granted].sort());
  useEffect(() => { if (on) setPicked(JSON.parse(savedKey)); }, [savedKey, on]);
  const changed = on && JSON.stringify([...picked].sort()) !== JSON.stringify([...granted].sort());
  const nameOf = (id: string) => scopes.find((x) => x.id === id)?.label || id;
  const [token, setToken] = useState("");
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState("");

  const act = async (body: Record<string, unknown>, question?: string) => {
    if (question && !window.confirm(question)) return;
    setBusy(true); setErr("");
    try { const out = await api<{ token?: string }>("/api/plugins", { json: { type: "ecommerce", ...body } }); if (out.token || body.action === "rotate") setToken(out.token || ""); onChanged(); }
    catch (e: any) { setErr(e.message); } finally { setBusy(false); }
  };

  return (
    <div className={s.inbound}>
      <p className={s.muted}>
        {on ? <>Connected with a key ending <code>••••{p.state?.config?.token_last4}</code>, made {when(p.state?.config?.issued_at)}.</> : "Not connected. Choose what BeC-P may do, then make a key and paste it into BeC-P."}
      </p>
      <fieldset className={s.events} disabled={!canManage} data-testid="ecommerce-scopes">
        <legend className={s.label}>{on ? "BeC-P may" : "BeC-P will be allowed to"}</legend>
        {scopes.map((x) => (
          <label key={x.id} className={s.check}>
            <input type="checkbox" checked={picked.includes(x.id)} onChange={(e) => setPicked((cur) => e.target.checked ? [...cur, x.id] : cur.filter((y) => y !== x.id))} />
            {x.label}
          </label>
        ))}
      </fieldset>
      {on && !granted.length && !pending.length && <p className={s.muted}>It may do nothing yet.</p>}
      {pending.map((r) => (
        <p key={r.id} className={s.muted} data-testid="ecommerce-pending">
          Waiting for an admin in Permissions{r.by ? ` (asked by ${r.by})` : ""}: {r.scopes.map(nameOf).join("; ") || "nothing"}.
        </p>
      ))}
      {autoPending && (
        <p className={s.muted} data-testid="ecommerce-automations-pending">
          Its shop automations are off until someone approves them in Permissions: {autoPending.names.join("; ")}.
        </p>
      )}
      {canManage && !isAdmin && <p className={s.muted}>What you pick waits in Permissions until an admin approves it.</p>}
      {canManage && (
        <div className={s.actions}>
          {changed && (
            <button type="button" className={s.btn} disabled={busy} onClick={() => act({ action: "scopes", scopes: picked })}>
              {isAdmin ? "Save permissions" : "Ask an admin"}
            </button>
          )}
          <button type="button" className={changed ? s.btnGhost : s.btn} disabled={busy || !picked.length}
            onClick={() => act({ action: "rotate", scopes: picked }, on ? "Make a new key with these permissions? The current key stops working straight away." : undefined)}>
            {busy ? "Working…" : on ? "Make a new key" : "Make a key"}
          </button>
          {on && <button type="button" className={s.btnGhost} disabled={busy} onClick={() => act({ enabled: false }, "Disconnect BeC-P? Website orders will stop reaching the CMA.")}>Disconnect</button>}
        </div>
      )}
      {token && (
        <div className={s.tokenBox} role="status">
          <p><b>Copy this key now.</b> It is shown only once.</p>
          <code className={s.token}>{token}</code>
        </div>
      )}
      {err && <p className={s.error} role="alert">{err}</p>}
    </div>
  );
}

function Export({ canManage }: { canManage: boolean }) {
  const [from, setFrom] = useState("");
  const [to, setTo] = useState("");
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState("");

  const download = async () => {
    setBusy(true); setErr("");
    try {
      const { data } = await supabase.auth.getSession();
      const qs = new URLSearchParams({ ...(from ? { from } : {}), ...(to ? { to } : {}) }).toString();
      const res = await fetch(`/api/plugins/export${qs ? `?${qs}` : ""}`, { headers: { Authorization: `Bearer ${data.session?.access_token || ""}` } });
      if (!res.ok) throw new Error((await res.json().catch(() => ({}))).error || `Export failed (${res.status})`);
      const blob = await res.blob();
      const name = /filename="([^"]+)"/.exec(res.headers.get("content-disposition") || "")?.[1] || "bloomgard-approved.csv";
      const url = URL.createObjectURL(blob);
      const a = document.createElement("a"); a.href = url; a.download = name; a.click();
      setTimeout(() => URL.revokeObjectURL(url), 2000);
    } catch (e: any) { setErr(e.message); } finally { setBusy(false); }
  };

  if (!canManage) return <p className={s.muted}>Managers and admins can download the export.</p>;
  return (
    <div className={s.exportRow}>
      <label className={s.field}><span className={s.label}>From (optional)</span><input className={s.input} type="date" value={from} onChange={(e) => setFrom(e.target.value)} /></label>
      <label className={s.field}><span className={s.label}>To (optional)</span><input className={s.input} type="date" value={to} onChange={(e) => setTo(e.target.value)} /></label>
      <button type="button" className={s.btn} disabled={busy} onClick={download}>{busy ? "Preparing…" : "Download CSV"}</button>
      {err && <p className={s.error} role="alert">{err}</p>}
    </div>
  );
}
