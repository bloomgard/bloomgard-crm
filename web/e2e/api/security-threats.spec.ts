import { test, expect, APIRequestContext } from '@playwright/test';
import { createClient, SupabaseClient } from '@supabase/supabase-js';
import crypto from 'node:crypto';
import { admin, resolveActor, Actor, Cleanup } from '../helpers/db';
import { ENV, runTag, need, protectionHeaders, DUMMY_RECIPIENT } from '../helpers/env';
import { userToken } from '../helpers/agent';
import { totp, wrongCode, nextWindow } from '../helpers/totp';

/**
 * Security features probed the way an attacker would, against the running app. Everything that
 * changes data happens to throwaway people made here: a few in the test workspace, and a throwaway
 * second workspace ("B") with its own admin and agent, removed at the end. The test workspace's own
 * security log is append-only and is left as it is (removing entries would break its chain).
 *
 * Covered: wrong-password waits and lock, known devices, new-device alerts, the same answer for
 * unknown accounts, per-address limits, sessions ending on sign-out / password reset / "other devices",
 * two-step sign-in (set up, required, wrong codes, bypass attempts, workspace rule), cross-workspace
 * access (IDOR) and privilege escalation, denial spikes, the From-address rule, uploads, CSRF, CORS,
 * body limits, headers, and the signed log's integrity check.
 */

const url = (p: string) => `${ENV.baseUrl}${p}`;
const local = /^https?:\/\/(localhost|127\.0\.0\.1)(:\d+)?$/.test(ENV.baseUrl);
let ipSeq = Math.floor(Math.random() * 254);
const anIp = () => `198.51.100.${(ipSeq++ % 254) + 1}`;                     // documentation range, a new one each call
const client = () => createClient(need('NEXT_PUBLIC_SUPABASE_URL'), need('NEXT_PUBLIC_SUPABASE_ANON_KEY'), { auth: { persistSession: false, autoRefreshToken: false } });
const H = (token?: string, extra: Record<string, string> = {}) => ({
  ...protectionHeaders(), 'Content-Type': 'application/json', ...(token ? { Authorization: `Bearer ${token}` } : {}), ...extra,
});
const claims = (t: string) => JSON.parse(Buffer.from(t.split('.')[1], 'base64url').toString('utf8'));
const device = () => crypto.randomBytes(24).toString('hex');

type U = { id: string; email: string; password: string };

test.describe.serial('Security threats', () => {
  test.setTimeout(240_000);
  let actor: Actor; let adminToken: string; let tag: string; let started: string;
  let A: string; let B: string;
  let L: U, M: U, G: U, BA: U, BG: U;
  let bQuote: string, bTask: string, bEmail: string;
  const cleanup = new Cleanup();

  const makeUser = async (tenantId: string, role: string, label: string): Promise<U> => {
    const email = `e2e-${label}-${tag}@e2e-${tag}.test`;
    const password = `Sec-${tag}-${crypto.randomUUID()}`;
    const { data, error } = await admin().auth.admin.createUser({ email, password, email_confirm: true });
    if (error || !data?.user) throw new Error(error?.message);
    const id = data.user.id;
    await admin().from('profiles').upsert({ id, email, tenant_id: tenantId, role }, { onConflict: 'id' });
    cleanup.add(async () => {
      await admin().from('master_data').delete().eq('tenant_id', tenantId).eq('category', 'auth_guard').eq('label', id);
      await admin().from('master_data').delete().eq('tenant_id', tenantId).eq('category', 'notification').contains('metadata', { user_id: id });
      await admin().from('profiles').delete().eq('id', id);
      await admin().auth.admin.deleteUser(id).catch(() => {});
    });
    return { id, email, password };
  };
  const signIn = async (u: U) => {
    const sb = client();
    const { data, error } = await sb.auth.signInWithPassword({ email: u.email, password: u.password });
    if (error || !data.session) throw new Error(`sign-in ${u.email}: ${error?.message}`);
    return { sb, token: data.session.access_token, refresh: data.session.refresh_token };
  };
  const login = (request: APIRequestContext, email: string, password: string, o: { device?: string; ip?: string } = {}) =>
    request.post(url('/api/auth/login'), { headers: H(undefined, { 'x-forwarded-for': o.ip || anIp() }), data: { email, password, device: o.device } });
  const events = async (tenantId: string, action: string, o: { actorId?: string } = {}) => {
    let q = admin().from('master_data').select('id, label, metadata, created_at').eq('tenant_id', tenantId).eq('category', 'security_event')
      .eq('label', action).gte('created_at', started).order('created_at', { ascending: false }).limit(50);
    if (o.actorId) q = q.contains('metadata', { actor: { id: o.actorId } });
    const { data } = await q;
    return data || [];
  };
  const notes = async (tenantId: string, userId: string, title: RegExp) => {
    const { data } = await admin().from('master_data').select('label, metadata').eq('tenant_id', tenantId).eq('category', 'notification')
      .contains('metadata', { user_id: userId }).gte('created_at', started);
    return (data || []).filter((n: any) => title.test(n.label));
  };
  const guardOf = async (tenantId: string, userId: string) =>
    (await admin().from('master_data').select('id, metadata').eq('tenant_id', tenantId).eq('category', 'auth_guard').eq('label', userId).maybeSingle()).data;
  const setGuard = async (tenantId: string, userId: string, patch: Record<string, any>) => {
    const g = await guardOf(tenantId, userId);
    await admin().from('master_data').update({ metadata: { ...(g?.metadata || {}), ...patch } }).eq('id', g!.id);
  };
  /** Turn on two-step sign-in for a person and return their stronger session, and the secret. */
  const enrol = async (request: APIRequestContext, u: U) => {
    const s = await signIn(u);
    const { data, error } = await s.sb.auth.mfa.enroll({ factorType: 'totp', friendlyName: `e2e ${tag} ${u.id.slice(0, 6)}` });
    if (error) throw new Error(`enroll: ${error.message}`);
    const secret = (data as any).totp.secret as string;
    const r = await request.post(url('/api/auth/mfa'), { headers: H(s.token), data: { action: 'verify', code: totp(secret), factor_id: data.id } });
    expect(r.status(), await r.text()).toBe(200);
    const out = await r.json();
    return { secret, factorId: data.id as string, token: out.session.access_token as string };
  };

  test.beforeAll(async () => {
    actor = await resolveActor(); tag = runTag(); A = actor.tenantId; adminToken = await userToken();
    started = new Date(Date.now() - 2000).toISOString();
    B = crypto.randomUUID();
    await admin().from('tenants').insert({ id: B, company_name: `E2E threats ${tag}` });
    cleanup.add(async () => {
      for (const t of ['master_data']) await admin().from(t).delete().eq('tenant_id', B);
      await admin().from('inbound_emails').delete().eq('tenant_id', B);
      await admin().from('quotations').delete().eq('tenant_id', B);
      await admin().from('tenants').delete().eq('id', B);
    });
    // alerts raised in the test workspace during the run: not left in teammates' bells
    cleanup.add(async () => { await admin().from('master_data').delete().eq('tenant_id', A).eq('category', 'notification').like('label', 'Security alert:%').gte('created_at', started); });
    L = await makeUser(A, 'agent', 'login');
    M = await makeUser(A, 'agent', 'mfa');
    G = await makeUser(A, 'agent', 'grunt');
    BA = await makeUser(B, 'admin', 'badmin');
    BG = await makeUser(B, 'agent', 'bagent');
    bQuote = crypto.randomUUID();
    await admin().from('quotations').insert({ id: bQuote, tenant_id: B, qn_number: `SEC-${tag}`, status: 'Inquiry', custom_metadata: {} });
    const { data: task } = await admin().from('master_data').insert({ tenant_id: B, category: 'task', label: `B task ${tag}`, metadata: { title: `B task ${tag}`, status: 'open', type: 'todo', source: 'user' } }).select('id').single();
    bTask = task!.id;
    const { data: em } = await admin().from('inbound_emails').insert({ tenant_id: B, sender_email: `b-${tag}@e2e-buyer.test`, subject: `B mail ${tag}`, body_text: 'private', is_read: false, is_starred: false, is_deleted: false }).select('id').single();
    bEmail = em!.id;
  });
  test.afterAll(async () => cleanup.run());

  // ------------------------------------------------------------------------------------------- sign-in

  test('a wrong password and an unknown account get the same answer; both are logged without the password', async ({ request }) => {
    const wrongPw = `nope-${tag}-secret`;
    const a = await login(request, L.email, wrongPw);
    const b = await login(request, `nobody-${tag}@e2e-${tag}.test`, wrongPw);
    expect(a.status()).toBe(401);
    expect(b.status()).toBe(401);
    const [ja, jb] = [await a.json(), await b.json()];
    expect(ja.error).toBe(jb.error);
    expect(ja.error).toMatch(/don't match/);
    const ev = await events(A, 'auth.login.failed', { actorId: L.id });
    expect(ev.length).toBeGreaterThan(0);
    expect(JSON.stringify(ev)).not.toContain(wrongPw);
    const d = ev[0].metadata;
    expect(d).toMatchObject({ outcome: 'failure', ip: expect.any(String), actor: { id: L.id, email: L.email.toLowerCase() } });
    expect(d.mac).toMatch(/^[0-9a-f]{64}$/);
    expect(d.at).toMatch(/^\d{4}-\d\d-\d\dT/);
  });

  test('waits after three wrong passwords, a lock after ten, and a known device still gets in', async ({ request }) => {
    const D1 = device(), D2 = device();
    const ok = await login(request, L.email, L.password, { device: D1 });
    expect(ok.status(), await ok.text()).toBe(200);
    const body = await ok.json();
    expect(body.session.access_token).toBeTruthy();
    expect(body.mfa).toBeNull();
    // three wrong, then the fourth is held back
    for (let i = 0; i < 3; i++) expect((await login(request, L.email, 'wrong-' + i, { device: D2 })).status()).toBe(401);
    expect((await guardOf(A, L.id))!.metadata.fails.length).toBe(3);
    // the waits are short at first (1 s, then 2 s, 4 s ...): recorded as just now, so the next try is inside the wait
    await setGuard(A, L.id, { fails: Array.from({ length: 4 }, () => Date.now()) });
    const held = await login(request, L.email, 'wrong-3', { device: D2 });
    expect(held.status()).toBe(429);
    expect((await held.json()).code).toBe('slow_down');
    expect(Number(held.headers()['retry-after'])).toBeGreaterThan(0);
    // nine earlier mistakes on record (two minutes ago), then one more: locked
    const ago = Date.now() - 120_000;
    await setGuard(A, L.id, { fails: Array.from({ length: 9 }, (_, i) => ago + i), locked_until: null });
    expect((await login(request, L.email, 'wrong-10', { device: D2 })).status()).toBe(401);
    expect((await events(A, 'threat.account_locked', { actorId: L.id })).length).toBe(1);
    expect((await notes(A, L.id, /locked/i)).length).toBeGreaterThan(0);
    // even the right password from an unknown device is refused while locked
    const locked = await login(request, L.email, L.password, { device: D2 });
    expect(locked.status()).toBe(423);
    expect((await locked.json()).code).toBe('locked');
    // the person's own browser is not locked out by someone else's guessing (once the wait has passed)
    const g = await guardOf(A, L.id);
    await setGuard(A, L.id, { fails: (g!.metadata.fails as number[]).map(() => Date.now() - 120_000) });
    const mine = await login(request, L.email, L.password, { device: D1 });
    expect(mine.status(), await mine.text()).toBe(200);
    const after = await guardOf(A, L.id);
    expect(after!.metadata.fails).toEqual([]);
    expect(after!.metadata.locked_until).toBeNull();
  });

  test('a sign-in from a new device is flagged to the person', async ({ request }) => {
    const r = await login(request, L.email, L.password, { device: device() });
    expect(r.status()).toBe(200);
    expect((await events(A, 'threat.new_device', { actorId: L.id })).length).toBeGreaterThan(0);
    expect((await notes(A, L.id, /new device/i)).length).toBeGreaterThan(0);
  });

  test('one address trying many accounts is stopped and flagged', async ({ request }) => {
    test.skip(!local, 'needs to choose its own address, which a deployment does not allow');
    const ip = anIp();
    const codes: number[] = [];
    for (let i = 0; i < 21; i++) codes.push((await login(request, `stuff-${i}-${tag}@e2e-${tag}.test`, 'Password1!', { ip })).status());
    expect(codes.slice(0, 20).every((c) => c === 401), codes.join(',')).toBe(true);
    expect(codes[20]).toBe(429);
    // the per-address request limit on the sign-in route itself (bad requests are cheap)
    const ip2 = anIp();
    let last = 0;
    for (let i = 0; i < 61; i++) last = (await request.post(url('/api/auth/login'), { headers: H(undefined, { 'x-forwarded-for': ip2 }), data: {} })).status();
    expect(last).toBe(429);
  });

  // ------------------------------------------------------------------------------------------- sessions

  test('signing out ends the session on the server too', async ({ request }) => {
    const s = await signIn(L);
    expect((await request.get(url('/api/auth/state'), { headers: H(s.token) })).status()).toBe(200);
    await s.sb.auth.signOut({ scope: 'local' });
    const r = await request.get(url('/api/auth/state'), { headers: H(s.token) });
    expect(r.status()).toBe(401);
  });

  test('a password reset by an admin ends every session the person had', async ({ request }) => {
    const s = await signIn(L);
    expect((await request.get(url('/api/team?members=1'), { headers: H(s.token) })).status()).toBe(200);
    const reset = await request.post(url('/api/reset-password'), { headers: H(adminToken), data: { userId: L.id } });
    expect(reset.status(), await reset.text()).toBe(200);
    const { newPassword } = await reset.json();
    expect(reset.headers()['cache-control']).toContain('no-store');
    const old = await request.get(url('/api/team?members=1'), { headers: H(s.token) });
    expect(old.status()).toBe(401);
    expect(['revoked', 'bad_token']).toContain((await old.json()).code);
    // a refreshed token from the old session does not help either
    const refreshed = await s.sb.auth.refreshSession();
    if (refreshed.data.session) {
      expect((await request.get(url('/api/team?members=1'), { headers: H(refreshed.data.session.access_token) })).status()).toBe(401);
    }
    L.password = newPassword;
    const fresh = await signIn(L);
    expect((await request.get(url('/api/team?members=1'), { headers: H(fresh.token) })).status()).toBe(200);
    const ev = await events(A, 'team.password_reset');
    expect(ev.some((e: any) => e.metadata.target?.id === L.id && e.metadata.actor?.id === actor.userId)).toBe(true);
    expect(JSON.stringify(ev)).not.toContain(newPassword);
  });

  test('"sign out other devices" ends the others and keeps this one', async ({ request }) => {
    const here = await signIn(L);
    const there = await signIn(L);
    const r = await request.post(url('/api/auth/sessions'), { headers: H(here.token), data: { scope: 'others' } });
    expect(r.status(), await r.text()).toBe(200);
    expect((await request.get(url('/api/auth/state'), { headers: H(there.token) })).status()).toBe(401);
    expect((await request.get(url('/api/auth/state'), { headers: H(here.token) })).status()).toBe(200);
    expect((await events(A, 'auth.sessions.revoked_others', { actorId: L.id })).length).toBe(1);
  });

  test('tampered and expired tokens are refused', async ({ request }) => {
    const s = await signIn(L);
    const [h, p, sig] = s.token.split('.');
    const body = claims(s.token);
    const forged = `${h}.${Buffer.from(JSON.stringify({ ...body, role: 'service_role', exp: body.exp + 86400 })).toString('base64url')}.${sig}`;
    for (const t of [forged, `${h}.${p}.${'A'.repeat(sig.length)}`, 'not-a-token', `${h}.${p}`]) {
      expect((await request.get(url('/api/team?members=1'), { headers: H(t) })).status(), t.slice(0, 20)).toBe(401);
    }
  });

  // ------------------------------------------------------------------------------------------- two-step sign-in

  test('two-step sign-in: set up, then required for every session, with wrong codes counted', async ({ request }) => {
    const { secret, token: strong } = await enrol(request, M);
    expect(claims(strong).aal).toBe('aal2');
    expect((await events(A, 'auth.mfa.enrolled', { actorId: M.id })).length).toBe(1);
    // the password alone now gives a session the server refuses
    const r = await login(request, M.email, M.password, { device: device() });
    expect(r.status()).toBe(200);
    const out = await r.json();
    expect(out.mfa).toBe('verify');
    const weak = out.session.access_token;
    expect(claims(weak).aal).toBe('aal1');
    const refused = await request.get(url('/api/team?members=1'), { headers: H(weak) });
    expect(refused.status()).toBe(401);
    expect((await refused.json()).code).toBe('mfa_required');
    expect((await request.get(url('/api/inbox'), { headers: H(weak) })).status()).toBe(401);       // the older guard() path too
    const st = await (await request.get(url('/api/auth/state'), { headers: H(weak) })).json();
    expect(st.next).toBe('verify');
    // the strong session works
    expect((await request.get(url('/api/team?members=1'), { headers: H(strong) })).status()).toBe(200);
    // a wrong code is refused and counted; the right one (next window) upgrades the session
    const bad = await request.post(url('/api/auth/mfa'), { headers: H(weak), data: { action: 'verify', code: wrongCode(secret) } });
    expect(bad.status()).toBe(400);
    await nextWindow();
    const good = await request.post(url('/api/auth/mfa'), { headers: H(weak), data: { action: 'verify', code: totp(secret) } });
    expect(good.status(), await good.text()).toBe(200);
    const upgraded = (await good.json()).session.access_token;
    expect(claims(upgraded).aal).toBe('aal2');
    expect((await request.get(url('/api/team?members=1'), { headers: H(upgraded) })).status()).toBe(200);
    // a stolen aal1 token cannot be turned into aal2 by editing it
    const [h, , sig] = weak.split('.');
    const edited = `${h}.${Buffer.from(JSON.stringify({ ...claims(weak), aal: 'aal2' })).toString('base64url')}.${sig}`;
    expect((await request.get(url('/api/team?members=1'), { headers: H(edited) })).status()).toBe(401);
    // five wrong codes in a row (a right code clears the count) lock code entry, even for the right code
    const fresh = (await (await login(request, M.email, M.password, { device: device() })).json()).session.access_token;
    for (let i = 0; i < 5; i++) expect((await request.post(url('/api/auth/mfa'), { headers: H(fresh), data: { action: 'verify', code: wrongCode(secret) } })).status()).toBe(400);
    const locked = await request.post(url('/api/auth/mfa'), { headers: H(fresh), data: { action: 'verify', code: totp(secret) } });
    expect(locked.status()).toBe(423);
    expect((await events(A, 'threat.mfa_locked', { actorId: M.id })).length).toBe(1);
    // turning it off needs the strong session
    const factor = (await (await request.get(url('/api/auth/state'), { headers: H(upgraded) })).json()).factors.find((f: any) => f.status === 'verified');
    expect((await request.post(url('/api/auth/mfa'), { headers: H(fresh), data: { action: 'remove', factor_id: factor.id } })).status()).not.toBe(200);
    const off = await request.post(url('/api/auth/mfa'), { headers: H(upgraded), data: { action: 'remove', factor_id: factor.id } });
    expect(off.status(), await off.text()).toBe(200);
    expect((await events(A, 'auth.mfa.removed', { actorId: M.id })).length).toBe(1);
  });

  test('a workspace can require two-step sign-in; an admin cannot lock themselves out turning it on', async ({ request }) => {
    const ba = await signIn(BA);
    const early = await request.patch(url('/api/security/settings'), { headers: H(ba.token), data: { require_mfa: 'everyone' } });
    expect(early.status()).toBe(400);
    expect((await early.json()).error).toMatch(/for yourself first/);
    const { token: baStrong } = await enrol(request, BA);
    const on = await request.patch(url('/api/security/settings'), { headers: H(baStrong), data: { require_mfa: 'everyone' } });
    expect(on.status(), await on.text()).toBe(200);
    expect((await events(B, 'workspace.security_changed', { actorId: BA.id })).length).toBe(1);
    // an agent without it is held at the door
    const bg = await signIn(BG);
    const r = await request.get(url('/api/team?members=1'), { headers: H(bg.token) });
    expect(r.status()).toBe(401);
    expect((await r.json()).code).toBe('mfa_enrol_required');
    expect((await (await login(request, BG.email, BG.password)).json()).mfa).toBe('enrol');
    // and while it is required, the admin cannot switch their own off
    const st = await (await request.get(url('/api/auth/state'), { headers: H(baStrong) })).json();
    const off = await request.post(url('/api/auth/mfa'), { headers: H(baStrong), data: { action: 'remove', factor_id: st.factors[0].id } });
    expect(off.status()).toBe(403);
    // only admins change the rule, and only to known values
    expect((await request.patch(url('/api/security/settings'), { headers: H(baStrong), data: { require_mfa: 'sometimes' } })).status()).toBe(400);
    // a lost phone: the admin resets a teammate's two-step sign-in
    const reset = await request.post(url('/api/auth/mfa'), { headers: H(baStrong), data: { action: 'reset_member', user_id: BG.id } });
    expect(reset.status(), await reset.text()).toBe(200);
    // the log of workspace B passes its integrity check, then catches an edit and a removal
    const log = await (await request.get(url('/api/security/events?limit=200'), { headers: H(baStrong) })).json();
    expect(log.integrity.ok, JSON.stringify(log.integrity)).toBe(true);
    expect(log.events.length).toBeGreaterThan(3);
    expect(log.events.every((e: any) => !('mac' in e))).toBe(true);
    const victim = log.events.find((e: any) => e.action === 'workspace.security_changed');
    const { data: row } = await admin().from('master_data').select('metadata').eq('id', victim.id).single();
    await admin().from('master_data').update({ metadata: { ...row!.metadata, detail: { require_mfa: { from: 'none', to: 'none' } } } }).eq('id', victim.id);
    const after = await (await request.get(url('/api/security/events?limit=200'), { headers: H(baStrong) })).json();
    expect(after.integrity.ok).toBe(false);
    expect(after.integrity.tampered).toContain(victim.id);
    expect(after.events.find((e: any) => e.id === victim.id).verified).toBe(false);
    expect((await events(B, 'threat.audit_tampered')).length).toBeGreaterThan(0);
  });

  // ------------------------------------------------------------------------------------------- access control

  test('nothing in another workspace can be read or changed by id (IDOR)', async ({ request }) => {
    const h = H(adminToken);
    expect((await request.patch(url(`/api/tasks/${bTask}`), { headers: h, data: { title: 'hijacked' } })).status()).toBe(400);
    expect((await request.post(url(`/api/tasks/${bTask}`), { headers: h, data: { decision: 'done' } })).status()).toBe(400);
    expect((await request.post(url(`/api/quotes/${bQuote}/share`), { headers: h, data: {} })).ok()).toBe(false);
    await request.post(url('/api/inbox/update'), { headers: h, data: { emailId: bEmail, updates: { is_read: true, is_deleted: true } } });
    const { data: mail } = await admin().from('inbound_emails').select('is_read, is_deleted').eq('id', bEmail).single();
    expect(mail).toEqual({ is_read: false, is_deleted: false });
    const { data: task } = await admin().from('master_data').select('label, metadata').eq('id', bTask).single();
    expect(task!.label).toBe(`B task ${tag}`);
    // people in another workspace
    expect((await request.patch(url('/api/team/members'), { headers: h, data: { user_id: BA.id, role: 'agent' } })).ok()).toBe(false);
    expect((await request.post(url('/api/reset-password'), { headers: h, data: { userId: BA.id } })).status()).toBe(404);
    expect((await request.post(url('/api/auth/mfa'), { headers: h, data: { action: 'reset_member', user_id: BG.id } })).ok()).toBe(false);
    expect((await admin().from('profiles').select('role').eq('id', BA.id).single()).data!.role).toBe('admin');
    // the security log shows only this workspace
    const log = await (await request.get(url('/api/security/events?limit=500'), { headers: h })).json();
    const bIds = new Set(((await admin().from('master_data').select('id').eq('tenant_id', B).eq('category', 'security_event')).data || []).map((r: any) => r.id));
    expect(bIds.size).toBeGreaterThan(0);
    expect(log.events.some((e: any) => bIds.has(e.id))).toBe(false);
    // naming the other workspace in the request is refused
    expect((await request.get(url(`/api/inbox?tenantId=${B}`), { headers: h })).status()).toBe(403);
  });

  test('an agent cannot raise their own rights, and every refusal is logged', async ({ request }) => {
    const g = await signIn(G);
    const h = H(g.token);
    expect((await request.patch(url('/api/team/members'), { headers: h, data: { user_id: G.id, role: 'admin' } })).status()).toBe(403);
    expect((await request.patch(url('/api/team/members'), { headers: h, data: { user_id: G.id, access: { quotes: 'edit_all', company: 'write' } } })).status()).toBe(403);
    expect((await request.post(url('/api/create-user'), { headers: h, data: { email: `x-${tag}@e2e-${tag}.test`, role: 'admin' } })).status()).toBe(403);
    expect((await request.post(url('/api/reset-password'), { headers: h, data: { userId: actor.userId } })).status()).toBe(403);
    expect((await request.patch(url('/api/security/settings'), { headers: h, data: { require_mfa: 'none' } })).status()).toBe(403);
    expect((await request.get(url('/api/security/events'), { headers: h })).status()).toBe(403);
    expect((await request.post(url('/api/auth/mfa'), { headers: h, data: { action: 'reset_member', user_id: actor.userId } })).status()).toBe(403);
    // the browser may record only its own exports, nothing else
    expect((await request.post(url('/api/security/events'), { headers: h, data: { action: 'auth.login.succeeded' } })).status()).toBe(400);
    const { data: me } = await admin().from('profiles').select('role, access').eq('id', G.id).single();
    expect(me!.role).toBe('agent');
    const denied = await events(A, 'access.denied', { actorId: G.id });
    expect(denied.length).toBeGreaterThanOrEqual(3);
    expect(denied[0].metadata).toMatchObject({ outcome: 'denied', actor: { role: 'agent' }, target: { type: 'route' } });
  });

  test('a run of refused requests raises a denial-spike alert to the managers', async ({ request }) => {
    test.skip(!local, 'needs to choose its own address');
    const g = await signIn(G);
    const ip = anIp();
    for (let i = 0; i < 21; i++) await request.get(url('/api/security/events'), { headers: H(g.token, { 'x-forwarded-for': ip }) });
    const spike = (await events(A, 'threat.denial_spike', { actorId: G.id })).filter((e: any) => e.metadata.ip === ip);
    expect(spike.length).toBe(1);
    expect(spike[0].metadata.detail).toMatchObject({ count: 20, last_status: 403 });
    expect((await notes(A, actor.userId, /refused requests/i)).length).toBeGreaterThan(0);
  });

  test('role changes are logged with before and after', async ({ request }) => {
    const h = H(adminToken);
    expect((await request.patch(url('/api/team/members'), { headers: h, data: { user_id: G.id, role: 'manager' } })).status()).toBe(200);
    expect((await request.patch(url('/api/team/members'), { headers: h, data: { user_id: G.id, role: 'agent' } })).status()).toBe(200);
    const ev = await events(A, 'team.role_changed');
    const mine = ev.filter((e: any) => e.metadata.target?.id === G.id).map((e: any) => e.metadata.detail);
    expect(mine).toEqual(expect.arrayContaining([{ from: 'agent', to: 'manager' }, { from: 'manager', to: 'agent' }]));
  });

  // ------------------------------------------------------------------------------------------- email and files

  test('mail cannot go out from another company\'s address', async ({ request }) => {
    const r = await request.post(url('/api/send-email'), {
      headers: H(adminToken),
      data: { to: DUMMY_RECIPIENT, subject: `E2E sender check ${tag}`, html: '<p>sender check</p>', customSender: 'sales@jeevanecotex.com', companyName: 'Evil <x@y.z>' },
    });
    expect(r.status()).toBe(400);
    expect((await r.json()).error).toMatch(/not a verified sender.*nothing was sent/);
    const ev = await events(A, 'email.sender_refused', { actorId: actor.userId });
    expect(ev.length).toBeGreaterThan(0);
    expect(ev[0].metadata.detail.requested).toBe('sales@jeevanecotex.com');
    expect(ev[0].metadata.severity).toBe('high');
    // the same through the quote sender
    const q = await request.post(url('/api/send-quote'), {
      headers: H(adminToken),
      data: { to: DUMMY_RECIPIENT, subject: `E2E sender check q ${tag}`, message: 'x', senderPreference: 'common', customSender: 'Billing <billing@jeevanecotex.com>' },
    });
    expect(q.status()).toBe(400);
    const { data: sent } = await admin().from('master_data').select('metadata').eq('tenant_id', A).eq('category', 'outbound_email')
      .gte('created_at', started).order('created_at', { ascending: false }).limit(10);
    expect(JSON.stringify(sent || [])).not.toContain('jeevanecotex.com');
  });

  test('programs cannot be uploaded or sent, even renamed', async ({ request }) => {
    const h = H(adminToken);
    for (const filename of ['setup.exe', 'invoice.pdf.exe', 'page.html', 'macro.xlsm']) {
      const r = await request.post(url('/api/mail/upload'), { headers: h, data: { filename, size: 1000 } });
      expect(r.status(), filename).toBe(400);
      expect((await r.json()).error, filename).toMatch(/program or script/);
    }
    const chat = await request.post(url('/api/agent/attachments'), { headers: h, data: { action: 'slots', files: [{ key: 'a', filename: 'tool.exe', size: 10 }, { key: 'b', filename: 'notes.txt', size: 10 }] } });
    if (chat.ok()) {
      const slots = (await chat.json()).slots || (await chat.json());
      expect(JSON.stringify(slots)).toMatch(/program or script/);
    }
    // a Windows program named report.pdf: the upload is allowed by name, but it cannot be sent
    const slot = await request.post(url('/api/mail/upload'), { headers: h, data: { filename: 'report.pdf', size: 64 } });
    expect(slot.status(), await slot.text()).toBe(200);
    const { path, token } = await slot.json();
    cleanup.add(async () => { await admin().storage.from('email-files').remove([path]).catch(() => {}); });
    const mz = Buffer.concat([Buffer.from('MZ'), Buffer.alloc(62)]);
    const { error: upErr } = await client().storage.from('email-files').uploadToSignedUrl(path, token, mz, { contentType: 'application/pdf' });
    test.skip(!!upErr, `storage upload not available here: ${upErr?.message}`);
    const send = await request.post(url('/api/send-email'), { headers: h, data: { to: DUMMY_RECIPIENT, subject: `E2E program ${tag}`, html: 'x', attachments: [{ path, filename: 'report.pdf' }] } });
    expect(send.ok()).toBe(false);
    expect((await send.json()).error).toMatch(/Windows program/);
  });

  // ------------------------------------------------------------------------------------------- requests

  test('other websites cannot make changes (CSRF), and CORS names its origins', async ({ request }) => {
    const evil = await request.patch(url('/api/team/members'), { headers: H(adminToken, { Origin: 'https://evil.example' }), data: { user_id: G.id, role: 'manager' } });
    expect(evil.status()).toBe(403);
    expect((await evil.json()).error).toMatch(/other websites/);
    expect((await admin().from('profiles').select('role').eq('id', G.id).single()).data!.role).toBe('agent');
    // the same request from the app's own origin reaches the route
    const own = new URL(ENV.baseUrl).origin;
    expect((await request.patch(url('/api/team/members'), { headers: H(undefined, { Origin: own }), data: {} })).status()).toBe(401);
    // reading is not blocked, but a foreign origin gets no CORS permission
    const pre = await request.fetch(url('/api/send-email'), { method: 'OPTIONS', headers: { ...protectionHeaders(), Origin: 'https://evil.example', 'Access-Control-Request-Method': 'POST' } });
    expect(pre.headers()['access-control-allow-origin']).toBeUndefined();
    const app = await request.fetch(url('/api/send-email'), { method: 'OPTIONS', headers: { ...protectionHeaders(), Origin: 'capacitor://localhost', 'Access-Control-Request-Method': 'POST' } });
    expect(app.headers()['access-control-allow-origin']).toBe('capacitor://localhost');
    const get = await request.get(url('/api/inbox'), { headers: H(adminToken, { Origin: 'https://evil.example' }) });
    expect(get.headers()['access-control-allow-origin']).toBeUndefined();
  });

  test('oversized bodies are refused before they are read', async ({ request }) => {
    const big = 'x'.repeat(20 * 1024);
    const r = await request.post(url('/api/auth/login'), { headers: H(), data: { email: 'a@b.c', password: big } });
    expect(r.status()).toBe(413);
    const r2 = await request.patch(url('/api/security/settings'), { headers: H(adminToken), data: { require_mfa: 'none', pad: big } });
    expect(r2.status()).toBe(413);
  });

  test('pages carry a script policy and the browser protections', async ({ request }) => {
    const h = (await request.get(url('/login'), { headers: protectionHeaders() })).headers();
    const csp = h['content-security-policy'];
    for (const part of ["default-src 'self'", "script-src 'self'", "object-src 'none'", "base-uri 'self'", "frame-ancestors 'self'", "form-action 'self'", 'connect-src']) {
      expect(csp, part).toContain(part);
    }
    expect(csp).not.toMatch(/connect-src[^;]*\*(?!\.supabase\.co)/);
    expect(h['strict-transport-security']).toContain('max-age=');
    expect(h['x-content-type-options']).toBe('nosniff');
    expect(h['x-frame-options']).toBe('SAMEORIGIN');
    expect(h['referrer-policy']).toBe('strict-origin-when-cross-origin');
  });

  test('injection probes change nothing and leak nothing', async ({ request }) => {
    const h = H(adminToken);
    for (const q of ["' OR 1=1 --", "%' OR '1'='1", '*,id.neq.0', '"); drop table quotations; --', '<script>alert(1)</script>', '../../etc/passwd']) {
      const r = await request.get(url(`/api/datasheets?sheet=Products&q=${encodeURIComponent(q)}&limit=5000`), { headers: h });
      expect(r.status(), q).toBeLessThan(500);
      const txt = await r.text();
      expect(txt, q).not.toMatch(/syntax error|PGRST|postgres|stack/i);
    }
    for (const email of ["' OR 1=1 --@x.y", `${L.email}' --`, `${L.email}\u0000`]) {
      const r = await request.post(url('/api/auth/login'), { headers: H(), data: { email, password: "' OR '1'='1" } });
      expect([400, 401], email).toContain(r.status());
      expect((await r.json()).session, email).toBeUndefined();
    }
    expect((await request.post(url('/api/auth/login'), { headers: H(), data: { email: { $ne: null }, password: { $ne: null } } })).status()).toBe(400);
  });
});
