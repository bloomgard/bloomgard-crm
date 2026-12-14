"use client";
import { useCallback, useEffect, useState } from "react";
import { ShieldCheck, ShieldAlert, LogOut, KeyRound, ScrollText } from "lucide-react";
import { EnrolStep } from "@/components/security/TwoStep";

/**
 * Settings → Security. For everyone: two-step sign-in for their own account, and signing out other
 * devices. For admins: who must use two-step sign-in, and resetting a teammate's (a lost phone).
 * For managers and admins: the workspace's security log and its integrity check.
 */
type Factor = { id: string; name: string; status: string; created_at: string };
type Event = {
  id: string; action: string; outcome: string; severity: string; at: string; ip: string; ua: string; verified: boolean;
  actor: { id: string | null; email: string | null; role: string | null }; target: { type: string; id: string | null; label?: string | null } | null;
  detail: Record<string, any>;
};

const api = async (path: string, init: RequestInit = {}) => {
  const res = await fetch(path, { ...init, headers: { "Content-Type": "application/json", ...(init.headers || {}) } });
  const out = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(out.error || "Something went wrong.");
  return out;
};

const SEV: Record<string, string> = {
  info: "bg-gray-100 text-gray-700", low: "bg-sky-50 text-sky-800", medium: "bg-amber-50 text-amber-800",
  high: "bg-red-50 text-red-800", critical: "bg-red-600 text-white",
};

const LABELS: Record<string, string> = {
  "auth.login.succeeded": "Signed in", "auth.login.failed": "Wrong password", "auth.login.blocked": "Sign-in held back",
  "auth.mfa.enrolled": "Two-step sign-in turned on", "auth.mfa.removed": "Two-step sign-in turned off", "auth.mfa.verified": "Two-step code accepted",
  "auth.mfa.failed": "Wrong two-step code", "auth.mfa.blocked": "Two-step code entry locked", "auth.mfa.reset_by_admin": "Two-step sign-in reset by an admin",
  "auth.sessions.revoked_others": "Signed out other devices", "auth.sessions.revoked_all": "Signed out everywhere",
  "access.denied": "Refused: not allowed", "team.role_changed": "Role changed", "team.access_changed": "Agent access changed",
  "team.member_added": "Teammate added", "team.member_removed": "Teammate removed", "team.password_reset": "Password reset",
  "workspace.security_changed": "Security settings changed", "data.exported": "Quotes exported", "security.log_viewed": "Security log opened",
  "email.sender_refused": "Email from another company's address refused", "email.attachment_blocked": "Program in an email not kept",
  "threat.denial_spike": "Alert: many refused requests", "threat.credential_stuffing": "Alert: sign-ins tried for many accounts",
  "threat.brute_force": "Alert: repeated wrong passwords", "threat.account_locked": "Alert: account locked", "threat.mfa_locked": "Alert: two-step code entry locked",
  "threat.suspicious_payload": "Alert: attack patterns in requests", "threat.rate_limited": "Alert: request limits hit", "threat.new_device": "Sign-in from a new device",
  "threat.audit_tampered": "Alert: security log failed its check",
};

export default function SecurityView({ isManager, isAdmin, myId }: { isManager: boolean; isAdmin: boolean; myId?: string }) {
  const [state, setState] = useState<{ mfa: { aal: string; enrolled: boolean; required: boolean }; policy: string; factors: Factor[] } | null>(null);
  const [enrolling, setEnrolling] = useState(false);
  const [msg, setMsg] = useState<string | null>(null);
  const [err, setErr] = useState<string | null>(null);
  const [events, setEvents] = useState<Event[] | null>(null);
  const [integrity, setIntegrity] = useState<any>(null);
  const [team, setTeam] = useState<Array<{ id: string; email: string; full_name?: string; role: string }>>([]);

  const load = useCallback(async () => {
    try { setState(await api("/api/auth/state")); } catch (e: any) { setErr(e.message); }
    if (isManager) {
      try { const out = await api("/api/security/events?limit=150"); setEvents(out.events); setIntegrity(out.integrity); } catch (e: any) { setErr(e.message); }
    }
    if (isAdmin) {
      try { const out = await api("/api/team?members=1"); setTeam((out.members || out || []).filter((m: any) => m.id !== myId)); } catch { /* the list is optional */ }
    }
  }, [isManager, isAdmin, myId]);
  useEffect(() => { load(); }, [load]);

  const run = async (fn: () => Promise<any>, ok: string) => {
    setErr(null); setMsg(null);
    try { await fn(); setMsg(ok); await load(); } catch (e: any) { setErr(e.message); }
  };

  const verified = (state?.factors || []).filter((f) => f.status === "verified");

  return (
    <div className="grid gap-5 max-w-4xl" data-testid="security-view">
      {err && <div className="border border-red-200 bg-red-50 text-red-800 rounded-xl px-4 py-3 text-sm" role="alert">{err}</div>}
      {msg && <div className="border border-emerald-200 bg-emerald-50 text-emerald-800 rounded-xl px-4 py-3 text-sm" role="status">{msg}</div>}

      <section className="border border-gray-200 rounded-2xl p-6 bg-white">
        <h3 className="text-base font-semibold text-gray-900 flex items-center gap-2"><KeyRound className="w-4 h-4" aria-hidden /> Two-step sign-in</h3>
        <p className="text-sm text-gray-600 mt-1">After your password, a six-digit code from an authenticator app on your phone. Someone who learns your password still cannot get in.</p>
        {!state ? <p className="text-sm text-gray-500 mt-3">Loading…</p> : verified.length ? (
          <div className="mt-4 grid gap-2">
            <p className="text-sm text-emerald-800 flex items-center gap-2"><ShieldCheck className="w-4 h-4" aria-hidden /> On for your account{state.mfa.required ? ", and required by your workspace" : ""}.</p>
            {!state.mfa.required && verified.map((f) => (
              <button key={f.id} type="button" onClick={() => run(() => api("/api/auth/mfa", { method: "POST", body: JSON.stringify({ action: "remove", factor_id: f.id }) }), "Two-step sign-in is off.")}
                className="bg-white border border-gray-200 text-gray-700 hover:bg-gray-50 px-4 py-2 rounded-xl text-xs font-semibold w-fit">Turn off</button>
            ))}
          </div>
        ) : enrolling ? (
          <div className="mt-4"><EnrolStep compact onDone={() => { setEnrolling(false); setMsg("Two-step sign-in is on. You'll be asked for a code when you next sign in."); load(); }} /></div>
        ) : (
          <button type="button" onClick={() => setEnrolling(true)} className="mt-4 bg-gray-900 text-white px-4 py-2 rounded-xl text-xs font-semibold">Set up two-step sign-in</button>
        )}
      </section>

      <section className="border border-gray-200 rounded-2xl p-6 bg-white">
        <h3 className="text-base font-semibold text-gray-900 flex items-center gap-2"><LogOut className="w-4 h-4" aria-hidden /> Other devices</h3>
        <p className="text-sm text-gray-600 mt-1">Signed in on a computer you no longer use, or think someone else is? This ends every other session at once. This device stays signed in.</p>
        <button type="button" onClick={() => run(() => api("/api/auth/sessions", { method: "POST", body: JSON.stringify({ scope: "others" }) }), "Every other device is signed out.")}
          className="mt-4 bg-white border border-gray-200 text-gray-700 hover:bg-gray-50 px-4 py-2 rounded-xl text-xs font-semibold">Sign out all other devices</button>
      </section>

      {isAdmin && state && (
        <section className="border border-gray-200 rounded-2xl p-6 bg-white">
          <h3 className="text-base font-semibold text-gray-900 flex items-center gap-2"><ShieldAlert className="w-4 h-4" aria-hidden /> Workspace rules</h3>
          <label className="grid gap-1 mt-3 text-sm max-w-md">
            <span className="text-gray-700">Who must use two-step sign-in</span>
            <select value={state.policy} onChange={(e) => run(() => api("/api/security/settings", { method: "PATCH", body: JSON.stringify({ require_mfa: e.target.value }) }), "Saved.")}
              className="border border-gray-200 rounded-xl px-3 py-2 bg-white" data-testid="mfa-policy">
              <option value="none">Nobody (each person chooses)</option>
              <option value="managers">Managers and admins</option>
              <option value="everyone">Everyone</option>
            </select>
            <small className="text-gray-500">People it applies to are asked to set it up the next time they open the workspace. Set it up for yourself first.</small>
          </label>
          {team.length > 0 && (
            <div className="mt-5">
              <p className="text-sm text-gray-700">Lost phone? Reset a teammate's two-step sign-in: their sessions end and they set it up again at their next sign-in.</p>
              <div className="flex flex-wrap gap-2 mt-2">
                {team.map((m) => (
                  <button key={m.id} type="button" onClick={() => { if (confirm(`Reset two-step sign-in for ${m.email}? They will be signed out everywhere.`)) run(() => api("/api/auth/mfa", { method: "POST", body: JSON.stringify({ action: "reset_member", user_id: m.id }) }), `Reset for ${m.email}.`); }}
                    className="bg-white border border-gray-200 text-gray-700 hover:bg-gray-50 px-3 py-1.5 rounded-lg text-xs">{m.full_name || m.email}</button>
                ))}
              </div>
            </div>
          )}
        </section>
      )}

      {isManager && (
        <section className="border border-gray-200 rounded-2xl p-6 bg-white">
          <h3 className="text-base font-semibold text-gray-900 flex items-center gap-2"><ScrollText className="w-4 h-4" aria-hidden /> Security log</h3>
          <p className="text-sm text-gray-600 mt-1">Sign-ins, wrong passwords, refused requests, team and permission changes, exports and alerts. Each entry is signed by the server, so a changed or deleted entry shows up here.</p>
          {integrity && (
            <p className={`text-xs mt-3 ${integrity.ok ? "text-emerald-800" : "text-red-700 font-semibold"}`} data-testid="audit-integrity">
              {integrity.ok ? `Integrity check passed: ${integrity.valid} of ${integrity.checked} entries verified${integrity.unknown_key ? ` (${integrity.unknown_key} signed by another environment)` : ""}.`
                : `Integrity check FAILED: ${integrity.tampered.length} changed, ${integrity.missing_before.length} with entries missing before them.`}
            </p>
          )}
          {!events ? <p className="text-sm text-gray-500 mt-3">Loading…</p> : !events.length ? <p className="text-sm text-gray-500 mt-3">Nothing yet.</p> : (
            <div className="mt-3 overflow-x-auto">
              <table className="w-full text-xs">
                <thead><tr className="text-left text-gray-500"><th className="py-2 pr-3">When</th><th className="pr-3">What</th><th className="pr-3">Who</th><th className="pr-3">Address</th><th className="pr-3">Result</th></tr></thead>
                <tbody>
                  {events.map((e) => (
                    <tr key={e.id} className="border-t border-gray-100 align-top">
                      <td className="py-2 pr-3 whitespace-nowrap text-gray-600">{new Date(e.at).toLocaleString()}</td>
                      <td className="pr-3">
                        <span className={`inline-block rounded px-1.5 py-0.5 mr-1.5 ${SEV[e.severity] || SEV.info}`}>{e.severity}</span>
                        {LABELS[e.action] || e.action}{e.target?.label ? `: ${e.target.label}` : ""}
                        {!e.verified && <span className="ml-1.5 text-red-700 font-semibold">(changed)</span>}
                      </td>
                      <td className="pr-3 text-gray-700">{e.actor?.email || "—"}{e.actor?.role ? ` (${e.actor.role})` : ""}</td>
                      <td className="pr-3 text-gray-600">{e.ip}</td>
                      <td className="pr-3 text-gray-600">{e.outcome}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </section>
      )}
    </div>
  );
}
