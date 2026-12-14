"use client";
import { useEffect, useState } from "react";
import { supabase } from "@/utils/supabaseClient";

/**
 * Two-step sign-in in the browser: asking for the six-digit code, and setting up an authenticator
 * app. Codes are checked by the server (/api/auth/mfa), which counts wrong ones; the stronger session
 * it returns replaces the current one.
 */

/** A random id this browser keeps, so the server can tell a known device from a new one. */
export function deviceId(): string {
  try {
    let id = localStorage.getItem("bg_device");
    if (!id || !/^[A-Za-z0-9_-]{16,128}$/.test(id)) {
      const bytes = crypto.getRandomValues(new Uint8Array(24));
      id = Array.from(bytes, (b) => b.toString(16).padStart(2, "0")).join("");
      localStorage.setItem("bg_device", id);
    }
    return id;
  } catch { return ""; }
}

/** fetch with the current session (the login page runs before the workspace installs its own). */
export async function withSession(path: string, init: RequestInit = {}) {
  const { data } = await supabase.auth.getSession();
  const headers = new Headers(init.headers);
  if (data.session?.access_token) headers.set("Authorization", `Bearer ${data.session.access_token}`);
  if (init.body && !headers.has("Content-Type")) headers.set("Content-Type", "application/json");
  const res = await fetch(path, { ...init, headers });
  const out = await res.json().catch(() => ({}));
  if (!res.ok) throw Object.assign(new Error(out.error || "Something went wrong."), { status: res.status, code: out.code });
  return out;
}

async function verify(code: string, factorId?: string) {
  const out = await withSession("/api/auth/mfa", { method: "POST", body: JSON.stringify({ action: "verify", code, factor_id: factorId }) });
  if (out.session?.access_token) {
    const { error } = await supabase.auth.setSession({ access_token: out.session.access_token, refresh_token: out.session.refresh_token });
    if (error) throw new Error(error.message);
  }
}

function CodeInput({ value, onChange, autoFocus }: { value: string; onChange: (v: string) => void; autoFocus?: boolean }) {
  return (
    <input inputMode="numeric" autoComplete="one-time-code" pattern="[0-9 ]*" maxLength={7} required autoFocus={autoFocus}
      value={value} onChange={(e) => onChange(e.target.value.replace(/[^\d]/g, "").slice(0, 6))} aria-label="Six-digit code" />
  );
}

/** Ask for the code of an app already set up. */
export function CodeStep({ onDone, factorId }: { onDone: () => void; factorId?: string }) {
  const [code, setCode] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const submit = async (e: React.FormEvent) => {
    e.preventDefault(); setBusy(true); setError(null);
    try { await verify(code, factorId); onDone(); } catch (err: any) { setError(err.message); setCode(""); } finally { setBusy(false); }
  };
  return (
    <form onSubmit={submit} className="auth__fields" data-testid="mfa-code-step">
      {error && <div className="auth__error" role="alert">{error}</div>}
      <label className="auth__field"><span>Code from your authenticator app</span>
        <CodeInput value={code} onChange={setCode} autoFocus />
      </label>
      <button type="submit" disabled={busy || code.length !== 6} className="auth__submit">{busy ? "Checking…" : "Continue"}</button>
    </form>
  );
}

/** Set up an authenticator app: show its QR code and secret, then check one code. */
export function EnrolStep({ onDone, compact }: { onDone: () => void; compact?: boolean }) {
  const [factor, setFactor] = useState<{ id: string; qr: string; secret: string } | null>(null);
  const [code, setCode] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    let gone = false;
    (async () => {
      try {
        // an earlier setup that was never finished is cleared first
        const { data: list } = await supabase.auth.mfa.listFactors();
        for (const f of (list?.all || []).filter((f: any) => f.status !== "verified")) await supabase.auth.mfa.unenroll({ factorId: f.id });
        const { data, error } = await supabase.auth.mfa.enroll({ factorType: "totp", friendlyName: `Authenticator ${new Date().toISOString().slice(0, 16)}` });
        if (error) throw new Error(error.message);
        if (!gone) setFactor({ id: data.id, qr: (data as any).totp.qr_code, secret: (data as any).totp.secret });
      } catch (err: any) { if (!gone) setError(err.message || "Could not start the setup."); }
    })();
    return () => { gone = true; };
  }, []);

  const submit = async (e: React.FormEvent) => {
    e.preventDefault(); if (!factor) return;
    setBusy(true); setError(null);
    try { await verify(code, factor.id); onDone(); } catch (err: any) { setError(err.message); setCode(""); } finally { setBusy(false); }
  };

  return (
    <form onSubmit={submit} className={compact ? "grid gap-3" : "auth__fields"} data-testid="mfa-enrol-step">
      {error && <div className="auth__error" role="alert">{error}</div>}
      <p className={compact ? "text-sm text-gray-600" : "auth__lede"}>Scan this with an authenticator app (Google Authenticator, Microsoft Authenticator, 1Password), then enter the six-digit code it shows.</p>
      {factor ? (
        <div style={{ display: "flex", gap: 16, alignItems: "center", flexWrap: "wrap" }}>
          <img src={factor.qr} alt="QR code for your authenticator app" width={168} height={168} style={{ background: "#fff", borderRadius: 8 }} />
          <div style={{ fontSize: 12, maxWidth: 260 }}>
            <div>Can't scan? Enter this key:</div>
            <code data-testid="mfa-secret" style={{ wordBreak: "break-all", userSelect: "all" }}>{factor.secret}</code>
          </div>
        </div>
      ) : !error && <p>Preparing…</p>}
      <label className={compact ? "grid gap-1 text-sm" : "auth__field"}><span>Six-digit code</span>
        <CodeInput value={code} onChange={setCode} />
      </label>
      <button type="submit" disabled={busy || !factor || code.length !== 6} className={compact ? "bg-gray-900 text-white px-4 py-2 rounded-xl text-xs font-semibold w-fit" : "auth__submit"}>{busy ? "Checking…" : "Turn on two-step sign-in"}</button>
    </form>
  );
}
