"use client";
import { useEffect, useState } from "react";
import { useRouter } from "next/navigation";
import { supabase } from "@/utils/supabaseClient";
import BrandLockup from "@/components/BrandLockup";
import JaaliLoader from "@/components/JaaliLoader";
import Wall from "@/components/Wall";
import { CodeStep, EnrolStep, deviceId, withSession } from "@/components/security/TwoStep";

/**
 * Log in, and create account (?mode=signup). The one expressive moment in Glasshouse: the form on the left,
 * a wall of panes with a single light on at the right. Labels only, no placeholder text.
 */
export default function Login() {
  const router = useRouter();
  const [checking, setChecking] = useState(true);
  const [submitting, setSubmitting] = useState(false);
  const [isSignUp, setIsSignUp] = useState(false);
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [showPassword, setShowPassword] = useState(false);
  const [companyName, setCompanyName] = useState("");
  const [fullName, setFullName] = useState("");
  const [error, setError] = useState<string | null>(null);
  // after the password: the authenticator code, or setting one up when the workspace requires it
  const [step, setStep] = useState<"password" | "verify" | "enrol">("password");

  /** Where this session stands: straight in, or one more step first. */
  const next = async () => {
    try {
      const st = await withSession("/api/auth/state");
      if (st.next === "verify" || st.next === "enrol") { setStep(st.next); setChecking(false); setSubmitting(false); return; }
    } catch (e: any) {
      // a session the server no longer accepts (signed out elsewhere, password reset): start again
      if (e?.status === 401) { await supabase.auth.signOut({ scope: "local" }).catch(() => {}); setChecking(false); setSubmitting(false); return; }
    }
    router.replace("/dashboard");
  };

  // already signed in on this device: straight to the workspace, unless a step is still owed
  useEffect(() => {
    if (new URLSearchParams(window.location.search).get("mode") === "signup") setIsSignUp(true);
    supabase.auth.getSession().then(({ data: { session } }) => {
      if (session) next();
      else setChecking(false);
    });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [router]);

  const switchMode = (signup: boolean) => {
    setIsSignUp(signup); setError(null);
    window.history.replaceState(null, "", signup ? "/login?mode=signup" : "/login");
  };

  const handleAuth = async (e: React.FormEvent) => {
    e.preventDefault();
    setSubmitting(true); setError(null);
    try {
      if (isSignUp) {
        // a new workspace with the person signing up as its admin, then sign them straight in
        const res = await fetch("/api/signup", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ companyName, fullName, email, password }),
        });
        const out = await res.json().catch(() => ({}));
        if (!res.ok) throw new Error(out.error || "Could not create the account.");
      }
      // through the server, which counts wrong passwords per account and records the sign-in
      const res = await fetch("/api/auth/login", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ email, password, device: deviceId() }),
      });
      const out = await res.json().catch(() => ({}));
      if (out.code === "provider_limited") {
        // the server's own allowance with Supabase is used up: sign in from this browser instead
        const { error: direct } = await supabase.auth.signInWithPassword({ email, password });
        if (direct) throw new Error(/invalid login/i.test(direct.message) ? "That email and password don't match. Check them and try again." : direct.message);
        await next();
        return;
      }
      if (!res.ok || !out.session) throw new Error(out.error || "Could not sign in. Try again.");
      const { error: setErr } = await supabase.auth.setSession({ access_token: out.session.access_token, refresh_token: out.session.refresh_token });
      if (setErr) throw new Error(setErr.message);
      if (out.mfa === "verify" || out.mfa === "enrol") { setStep(out.mfa); setSubmitting(false); return; }
      router.replace("/dashboard");
    } catch (err: any) {
      setError(err.message);
      setSubmitting(false);
    }
  };

  if (checking) {
    return <JaaliLoader label="Checking your session" />;
  }

  return (
    <div className="auth">
      <main className="auth__main">
        <BrandLockup height={22} />
        <div className="auth__form">
          <h1 className="auth__title">{step !== "password" ? "Two-step sign-in" : isSignUp ? "Start your company's workspace" : "Welcome back"}</h1>
          {step === "password" && <p className="auth__lede">{isSignUp ? "Use your company email" : "Log in to continue"}</p>}
          {step === "password" && isSignUp && <p className="auth__lede auth__lede--small">You become the workspace admin. Add your team and shape your quote form later, or ask Bloomgard AI to do it.</p>}

          {step !== "password" ? (
            <>
              <p className="auth__lede auth__lede--small">{step === "verify"
                ? "Two-step sign-in is on for your account. Open your authenticator app and enter the code for Bloomgard."
                : "Your workspace requires two-step sign-in. Set it up once with an authenticator app on your phone."}</p>
              {step === "verify" ? <CodeStep onDone={() => router.replace("/dashboard")} /> : <EnrolStep onDone={() => router.replace("/dashboard")} />}
              <p className="auth__switch"><button type="button" onClick={async () => { await supabase.auth.signOut({ scope: "local" }).catch(() => {}); setStep("password"); setPassword(""); }}>Use a different account</button></p>
            </>
          ) : (<>
          {error && <div className="auth__error" role="alert">{error}</div>}

          <form onSubmit={handleAuth} className="auth__fields">
            {isSignUp && (
              <>
                <label className="auth__field"><span>Company name</span>
                  <input required value={companyName} onChange={(e) => setCompanyName(e.target.value)} autoComplete="organization" />
                </label>
                <label className="auth__field"><span>Your name</span>
                  <input required value={fullName} onChange={(e) => setFullName(e.target.value)} autoComplete="name" />
                </label>
              </>
            )}
            <label className="auth__field"><span>{isSignUp ? "Work email" : "Email"}</span>
              <input type="email" required value={email} onChange={(e) => setEmail(e.target.value)} autoComplete="email" />
              {isSignUp && <small>Your company's address. Personal addresses like Gmail or Outlook can't create a workspace.</small>}
            </label>
            <label className="auth__field"><span>Password</span>
              <span className="auth__pw">
                <input type={showPassword ? "text" : "password"} required value={password} onChange={(e) => setPassword(e.target.value)}
                  minLength={isSignUp ? 8 : undefined} autoComplete={isSignUp ? "new-password" : "current-password"} />
                <button type="button" onClick={() => setShowPassword(!showPassword)} aria-label={showPassword ? "Hide password" : "Show password"}>{showPassword ? "Hide" : "Show"}</button>
              </span>
              {isSignUp && <small>At least 8 characters.</small>}
            </label>
            <button type="submit" disabled={submitting} className="auth__submit">
              {submitting ? (isSignUp ? "Creating your workspace…" : "Logging in…") : isSignUp ? "Create account" : "Log in"}
            </button>
          </form>

          <p className="auth__switch">
            {isSignUp
              ? <>Already have an account? <button type="button" onClick={() => switchMode(false)}>Log in</button></>
              : <>New to Bloomgard? <button type="button" onClick={() => switchMode(true)}>Create an account</button></>}
          </p>
          </>)}
        </div>
        <p className="auth__note">{step !== "password" ? "" : isSignUp ? "Already have a workspace at your company? Ask its admin to add you instead." : "Forgot your password? Ask your workspace admin to reset it."} <a href="https://docs.bloomgard.co/crm/getting-started/" target="_blank" rel="noopener noreferrer">Getting started</a></p>
      </main>
      <Wall />
    </div>
  );
}
