import { test, expect, Page } from '@playwright/test';
import crypto from 'node:crypto';
import { admin, resolveActor, Actor, Cleanup } from '../helpers/db';
import { runTag } from '../helpers/env';
import { totp, nextWindow } from '../helpers/totp';
import { openAppFresh, openSetting, pageErrors } from './_app';

/**
 * Settings → Security in the browser, and two-step sign-in on the sign-in page: a teammate sets it
 * up from Settings, signs out, and signs back in with a code. The workspace's own rules are not
 * changed here (that is covered against a throwaway workspace in e2e/api/security-threats.spec.ts).
 */
test.describe.serial('Security in the browser', () => {
  test.use({ storageState: { cookies: [], origins: [] } });
  let actor: Actor; let tag: string;
  let mate: { id: string; email: string; password: string };
  let secret = '';
  const cleanup = new Cleanup();

  const signIn = async (page: Page, email: string, password: string) => {
    await page.goto('/login');
    await page.locator('input[type="email"]').fill(email);
    await page.locator('input[type="password"]').fill(password);
    await page.getByRole('button', { name: /^log in$/i }).click();
  };

  test.beforeAll(async () => {
    actor = await resolveActor(); tag = runTag();
    const email = `e2e-ui-sec-${tag}@e2e-${tag}.test`;
    const password = `Sec-${tag}-${crypto.randomUUID()}`;
    const { data, error } = await admin().auth.admin.createUser({ email, password, email_confirm: true });
    if (error || !data?.user) throw new Error(error?.message);
    mate = { id: data.user.id, email, password };
    await admin().from('profiles').upsert({ id: mate.id, email, tenant_id: actor.tenantId, role: 'agent', full_name: `E2E Security ${tag}` }, { onConflict: 'id' });
    cleanup.add(async () => {
      await admin().from('master_data').delete().eq('tenant_id', actor.tenantId).in('category', ['auth_guard']).eq('label', mate.id);
      await admin().from('master_data').delete().eq('tenant_id', actor.tenantId).eq('category', 'notification').contains('metadata', { user_id: mate.id });
      await admin().from('profiles').delete().eq('id', mate.id);
      await admin().auth.admin.deleteUser(mate.id).catch(() => {});
    });
  });
  test.afterAll(async () => cleanup.run());

  test('an admin sees two-step sign-in, the workspace rule and a verified security log', async ({ page }) => {
    const errors = pageErrors(page);
    await openAppFresh(page);
    await openSetting(page, 'Security');
    const view = page.getByTestId('security-view');
    await expect(view).toBeVisible();
    await expect(view.getByRole('heading', { name: 'Two-step sign-in' })).toBeVisible();
    await expect(view.getByRole('button', { name: 'Sign out all other devices' })).toBeVisible();
    await expect(page.getByTestId('mfa-policy')).toHaveValue('none');
    await expect(page.getByTestId('audit-integrity')).toHaveText(/Integrity check passed/, { timeout: 30_000 });
    await expect(view.getByText('Signed in').first()).toBeVisible();      // this sign-in is in the log
    expect(errors, errors.join('\n')).toEqual([]);
  });

  test('a teammate turns on two-step sign-in from Settings', async ({ page }) => {
    await signIn(page, mate.email, mate.password);
    await page.waitForURL(/\/dashboard/, { timeout: 40_000 });
    await expect(page.getByText('Initializing Workspace...')).toBeHidden({ timeout: 45_000 });
    await openSetting(page, 'Security');
    const view = page.getByTestId('security-view');
    await expect(view.getByText('Security log')).toHaveCount(0);           // agents do not see the log
    await view.getByRole('button', { name: 'Set up two-step sign-in' }).click();
    const step = page.getByTestId('mfa-enrol-step');
    await expect(step.getByTestId('mfa-secret')).not.toBeEmpty({ timeout: 20_000 });
    secret = (await step.getByTestId('mfa-secret').innerText()).replace(/\s/g, '');
    await step.getByLabel('Six-digit code').fill(totp(secret));
    await step.getByRole('button', { name: 'Turn on two-step sign-in' }).click();
    await expect(view.getByText(/On for your account/)).toBeVisible({ timeout: 20_000 });
    const { data } = await admin().auth.admin.mfa.listFactors({ userId: mate.id });
    expect((data?.factors || []).filter((f: any) => f.status === 'verified').length).toBe(1);
  });

  test('signing in then asks for the code; a wrong one is refused, the right one gets in', async ({ page }) => {
    await signIn(page, mate.email, mate.password);
    const step = page.getByTestId('mfa-code-step');
    await expect(step).toBeVisible({ timeout: 30_000 });
    await expect(page).toHaveURL(/\/login/);
    // the half-signed-in session cannot open the dashboard
    await page.goto('/dashboard');
    await page.waitForURL(/\/login/, { timeout: 30_000 });
    await expect(page.getByTestId('mfa-code-step')).toBeVisible({ timeout: 30_000 });
    const code = totp(secret);
    await page.getByLabel('Six-digit code').fill(code === '000000' ? '111111' : String((Number(code) + 1) % 1_000_000).padStart(6, '0'));
    await page.getByRole('button', { name: 'Continue' }).click();
    await expect(page.getByText(/didn't work/)).toBeVisible({ timeout: 20_000 });
    await nextWindow();
    await page.getByLabel('Six-digit code').fill(totp(secret));
    await page.getByRole('button', { name: 'Continue' }).click();
    await page.waitForURL(/\/dashboard/, { timeout: 40_000 });
    await expect(page.getByText('Initializing Workspace...')).toBeHidden({ timeout: 45_000 });
    await expect(page.locator('nav').getByText('Follow ups', { exact: true })).toBeVisible();
  });
});
