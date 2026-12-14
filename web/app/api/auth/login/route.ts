import { createClient } from '@supabase/supabase-js';
import { isIP } from 'node:net';
import { mfaRequiredFor } from '@/lib/agent/core';
import { db } from '@/lib/agent/core';
import { audit, requestInfo } from '@/lib/security/audit';
import { raise } from '@/lib/security/alerts';
import { hit } from '@/lib/rateLimit';
import {
  accountTag, afterFailure, afterSuccess, assess, deviceHash, deviceLabel, findAccount, loadGuard, saveGuard, withAccountLock, LOGIN_POLICY,
} from '@/lib/security/loginGuard';

/**
 * Sign in with email and password, through the server so wrong passwords can be counted per account
 * and per address (lib/security/loginGuard.ts) and every outcome lands in the security log. The
 * browser gets the Supabase session back and keeps it as before.
 *
 * The same answer for a wrong password and an unknown address, so the form does not tell anyone
 * which emails have accounts.
 */
const WRONG = "That email and password don't match. Check them and try again.";
const IP_FAILS = { limit: 20, windowMs: 10 * 60_000 };

/**
 * Supabase limits sign-ins per address, and through this server every sign-in comes from the
 * server's address. Supabase counts the person's own address instead when the call carries it in
 * Sb-Forwarded-For, made with a secret API key (sb_secret_..., set as SUPABASE_SECRET_KEY) and
 * "IP address forwarding" on in Authentication → Rate Limits. Without that key the public key is
 * used and the header is left off; if Supabase's limit for the server is reached, the sign-in page
 * signs in from the browser instead (code provider_limited).
 */
const secretKey = () => {
  const k = process.env.SUPABASE_SECRET_KEY || '';
  return k.startsWith('sb_secret_') ? k : '';
};
const authClient = (ip: string) => {
  const secret = secretKey();
  return createClient(process.env.NEXT_PUBLIC_SUPABASE_URL || '', secret || process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY || '', {
    auth: { persistSession: false, autoRefreshToken: false, detectSessionInUrl: false },
    global: { headers: secret && isIP(ip) ? { 'Sb-Forwarded-For': ip } : {} },
  });
};

/**
 * How long Supabase takes to check a password, on average. An address that keeps trying emails with
 * no account here gets the same answer after the same time, without the call: guessing addresses
 * does not use up Supabase's sign-in allowance that real people need.
 */
let typicalMs = 350;
const noteDuration = (ms: number) => { if (ms > 0 && ms < 10_000) typicalMs = Math.round(typicalMs * 0.9 + ms * 0.1); };
const UNKNOWN_SKIP_AFTER = 3;

const failedFromIp = new Map<string, number[]>();
const ipFails = (ip: string, now = Date.now()) => (failedFromIp.get(ip) || []).filter((t) => now - t < IP_FAILS.windowMs);
const noteIpFail = (ip: string) => {
  failedFromIp.set(ip, [...ipFails(ip), Date.now()]);
  if (failedFromIp.size > 10_000) for (const k of [...failedFromIp.keys()].slice(0, 5000)) failedFromIp.delete(k);
};

const wait = (ms: number) => new Promise((r) => setTimeout(r, ms));
const tooSoon = (retryAfterMs: number, message: string, code: string) =>
  Response.json({ error: message, code, retry_after: Math.ceil(retryAfterMs / 1000) }, { status: code === 'locked' ? 423 : 429, headers: { 'Retry-After': String(Math.ceil(retryAfterMs / 1000)) } });

export async function POST(request: Request) {
  let body: any;
  try { body = await request.json(); } catch { return Response.json({ error: 'Bad request' }, { status: 400 }); }
  const email = String(body?.email || '').trim().toLowerCase();
  const password = String(body?.password || '');
  if (!/^[^\s@]{1,64}@[^\s@]{1,255}$/.test(email) || !password || password.length > 256) {
    return Response.json({ error: 'Enter your email and password.' }, { status: 400 });
  }
  const { ip, ua } = requestInfo(request);
  const device = deviceHash(body?.device);

  // one address trying many passwords (for any accounts)
  if (ipFails(ip).length >= IP_FAILS.limit) {
    await audit({ action: 'auth.login.blocked', outcome: 'blocked', severity: 'medium', request, detail: { reason: 'too many wrong passwords from this address', account: accountTag(email) } });
    return tooSoon(IP_FAILS.windowMs, 'Too many wrong passwords from this network. Wait a few minutes and try again.', 'ip_limited');
  }
  if (!hit(`login:${accountTag(email)}`, 30, 60_000)) return tooSoon(60_000, 'Too many sign-in attempts. Wait a minute and try again.', 'slow_down');

  const account = await findAccount(email);
  const tenantId = account?.tenant_id || null;

  const run = async () => {
    const guard = account && tenantId ? await loadGuard(tenantId, account.id) : null;
    const now = Date.now();
    if (guard) {
      const ok = assess(guard.state, now, device);
      if (!ok.ok) {
        await audit({
          tenantId, action: 'auth.login.blocked', outcome: 'blocked', severity: ok.reason === 'locked' ? 'medium' : 'low', request,
          actor: { id: account!.id, email, role: account!.role }, detail: { reason: ok.reason, retry_after_s: Math.ceil(ok.retryAfterMs / 1000) },
        });
        return ok.reason === 'locked'
          ? tooSoon(ok.retryAfterMs, `This account is locked for ${Math.ceil(ok.retryAfterMs / 60_000)} more minutes after too many wrong passwords. Try again later, or ask your admin to reset your password.`, 'locked')
          : tooSoon(ok.retryAfterMs, `Wait ${Math.ceil(ok.retryAfterMs / 1000)} seconds before trying again.`, 'slow_down');
      }
    }

    let data: any = null; let error: any = null;
    if (!account && ipFails(ip).length >= UNKNOWN_SKIP_AFTER) {
      await wait(Math.round(typicalMs * (0.8 + Math.random() * 0.4)));
      error = { message: 'Invalid login credentials' };
    } else {
      const t0 = Date.now();
      ({ data, error } = await authClient(ip).auth.signInWithPassword({ email, password }));
      if (!error || /invalid login|invalid credentials/i.test(error.message)) noteDuration(Date.now() - t0);
    }
    // Supabase's own limit for this server was reached: nothing was learnt about the password. The page
    // then signs in from the browser (the person's own address); the account checks above still ran.
    if (error && ((error as any).status === 429 || /rate limit|too many/i.test(error.message))) {
      await audit({ tenantId, action: 'auth.provider_rate_limited', outcome: 'blocked', severity: 'high', request, actor: account ? { id: account.id, email, role: account.role } : { email }, detail: { reason: error.message } });
      return Response.json({ error: 'Sign-in is busy. Trying again from your browser.', code: 'provider_limited' }, { status: 503 });
    }
    if (error || !data?.session) {
      const wrong = !error || /invalid login|invalid credentials|invalid grant/i.test(error.message);
      noteIpFail(ip);
      let fails = 0;
      if (guard && account && tenantId) {
        const f = afterFailure(guard.state, now);
        fails = f.fails;
        await saveGuard(tenantId, guard.id, f.state);
        if (f.lockedNow) {
          await raise('account_locked', {
            tenantId, severity: 'high', request, actor: { id: account.id, email, role: account.role }, notifyUserIds: [account.id],
            detail: { count: fails, window_ms: LOGIN_POLICY.windowMs, locked_minutes: LOGIN_POLICY.lockMs / 60_000 },
          });
        } else if (fails === 5) {
          await raise('brute_force', { tenantId, severity: 'medium', request, actor: { id: account.id, email, role: account.role }, detail: { count: fails, window_ms: LOGIN_POLICY.windowMs } });
        }
      }
      await audit({
        tenantId, action: 'auth.login.failed', outcome: 'failure', severity: fails >= 5 ? 'medium' : 'low', request,
        actor: account ? { id: account.id, email, role: account.role } : { email },
        detail: { account: accountTag(email), reason: wrong ? 'wrong password or unknown account' : error!.message, fails_in_window: fails || undefined, known_account: !!account },
      });
      // the same slow answer whether or not the account exists
      await wait(250 + Math.floor(Math.random() * 150));
      return Response.json({ error: wrong ? WRONG : error!.message, code: wrong ? 'invalid' : 'refused' }, { status: 401 });
    }

    // signed in
    const user = data.session.user;
    let newDevice = false;
    if (guard && account && tenantId) {
      const s = afterSuccess(guard.state, now, device ? { h: device, ua: ua.slice(0, 200), ip } : null);
      newDevice = s.newDevice;
      await saveGuard(tenantId, guard.id, s.state);
    }
    const enrolled = (user.factors || []).some((f: any) => f?.status === 'verified');
    let tenant: any = null;
    if (tenantId) ({ data: tenant } = await db.from('tenants').select('features_jsonb').eq('id', tenantId).maybeSingle());
    const mfa = enrolled ? 'verify' : account && mfaRequiredFor(tenant, account.role) ? 'enrol' : null;
    await audit({
      tenantId, action: 'auth.login.succeeded', outcome: 'success', severity: 'info', request,
      actor: { id: user.id, email, role: account?.role || null },
      detail: { device: deviceLabel(ua), new_device: newDevice || undefined, next_step: mfa || undefined },
    });
    if (newDevice && tenantId) {
      await raise('new_device', {
        tenantId, severity: 'low', request, actor: { id: user.id, email, role: account?.role || null }, notifyUserIds: [user.id],
        detail: { device: deviceLabel(ua) },
      });
    }
    return Response.json({
      session: { access_token: data.session.access_token, refresh_token: data.session.refresh_token, expires_at: data.session.expires_at },
      mfa,
      factor_id: enrolled ? (user.factors || []).find((f: any) => f?.status === 'verified')?.id : undefined,
    }, { headers: { 'Cache-Control': 'no-store' } });
  };

  return account ? withAccountLock(account.id, run) : run();
}
