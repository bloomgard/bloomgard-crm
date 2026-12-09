import { test, expect } from '@playwright/test';
import { admin, resolveActor, Actor, Cleanup, aiSettingsBackup } from '../helpers/db';
import { runTag } from '../helpers/env';
import { snapshotProfile } from '../helpers/fixtures';
import { openApp, openSetting, captureDialogs } from './_app';

test.describe.serial('Settings persist', () => {
  let actor: Actor;
  let tag: string;
  const cleanup = new Cleanup();

  test.beforeAll(async () => {
    actor = await resolveActor(); tag = runTag();
    await snapshotProfile(actor, cleanup);
    const backup = await aiSettingsBackup(actor.tenantId);
    cleanup.add(async () => admin().from('tenant_schemas').update({ schema_config: backup.schema_config }).eq('id', backup.id));
  });
  test.afterAll(async () => cleanup.run());

  test('Your Profile saves the identity the AI signs with', async ({ page }) => {
    const dialogs = captureDialogs(page);
    await openApp(page);
    await openSetting(page, 'Your Profile');
    await page.getByLabel('Full name', { exact: true }).fill(`E2E Name ${tag}`);
    await page.getByLabel('Job title', { exact: true }).fill('E2E Title');
    await page.getByLabel('Phone', { exact: true }).fill('+91 90000 11111');
    await expect(page.getByText(actor.tenant.company_name).first()).toBeVisible();   // company comes from the workspace record
    await page.getByRole('button', { name: 'Save Profile' }).click();
    await expect.poll(() => dialogs.join('|')).toMatch(/Profile updated/);
    const { data } = await admin().from('profiles').select('full_name, job_title, phone').eq('id', actor.userId).single();
    expect(data).toEqual({ full_name: `E2E Name ${tag}`, job_title: 'E2E Title', phone: '+91 90000 11111' });
    await page.reload();
    await openApp(page);
    await openSetting(page, 'Your Profile');
    await expect(page.getByLabel('Full name', { exact: true })).toHaveValue(`E2E Name ${tag}`);
  });

  test('an admin renames the workspace from Your Profile', async ({ page }) => {
    const { data: before } = await admin().from('tenants').select('company_name').eq('id', actor.tenantId).single();
    cleanup.add(async () => {
      await admin().from('tenants').update({ company_name: before!.company_name }).eq('id', actor.tenantId);
      await admin().from('tenant_schemas').update({ company_name: before!.company_name }).eq('tenant_id', actor.tenantId);
    });
    const dialogs = captureDialogs(page);
    await openApp(page);
    await openSetting(page, 'Your Profile');
    const field = page.getByLabel('Company name', { exact: true });
    await expect(field).toBeEditable();                       // the E2E user is an admin
    await field.fill(`${before!.company_name} E2E ${tag}`);
    await page.getByRole('button', { name: 'Save Profile' }).click();
    await expect.poll(() => dialogs.join('|')).toMatch(/Profile updated/);
    expect((await admin().from('tenants').select('company_name').eq('id', actor.tenantId).single()).data!.company_name).toBe(`${before!.company_name} E2E ${tag}`);
    await admin().from('tenants').update({ company_name: before!.company_name }).eq('id', actor.tenantId);
    await admin().from('tenant_schemas').update({ company_name: before!.company_name }).eq('tenant_id', actor.tenantId);
  });

  test('Email Settings makes a unique forwarding address nobody can type, and keeps it', async ({ page, request }) => {
    await admin().from('profiles').update({ inbound_email: null }).eq('id', actor.userId);   // snapshotProfile puts the old one back
    const dialogs = captureDialogs(page);
    await openApp(page);
    await openSetting(page, 'Email Settings');
    await page.getByRole('button', { name: 'Give me my own address' }).click();
    await expect(page.getByTestId('personal-address')).toContainText('@inbound.bloomgard.co');
    await expect(page.getByLabel('Your forwarding address')).toHaveCount(0);                   // no box to type one into

    // email name . profile name . workspace name . 5 digits
    const { data: me } = await admin().from('profiles').select('inbound_email, full_name, email').eq('id', actor.userId).single();
    const part = (s: string, n: number) => s.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, n).replace(/-+$/, '');
    const stem = [part(me!.email.split('@')[0], 16), part(me!.full_name || '', 20), part(actor.tenant.company_name, 16)].filter(Boolean).join('.');
    expect(me!.inbound_email).toMatch(new RegExp(`^${stem.replace(/[.]/g, '\\.')}\\.\\d{5}@inbound\\.bloomgard\\.co$`));
    await expect(page.getByTestId('personal-address')).toHaveText(me!.inbound_email);

    // asking again keeps the one they have
    const token = await page.evaluate(() => { const k = Object.keys(localStorage).find((x) => x.includes('auth-token')); return k ? JSON.parse(localStorage.getItem(k) || '{}').access_token : ''; });
    const again = await request.post(`${new URL(page.url()).origin}/api/forwarding-address`, { headers: { Authorization: `Bearer ${token}` }, data: {} });
    expect(await again.json()).toMatchObject({ address: me!.inbound_email, created: false });

    // Remove brings the button back
    await page.getByRole('button', { name: 'Remove' }).click();
    await expect(page.getByRole('button', { name: 'Give me my own address' })).toBeVisible();
    expect((await admin().from('profiles').select('inbound_email').eq('id', actor.userId).single()).data!.inbound_email).toBeNull();
    expect(dialogs.join('|')).not.toMatch(/Could not|Failed/);
  });

  test('AI Settings saves tone, instructions and routing rules', async ({ page }) => {
    const dialogs = captureDialogs(page);
    await openApp(page);
    await openSetting(page, 'AI Settings');
    await page.locator('select').nth(0).selectOption('Friendly');
    await page.getByLabel('System instructions').fill(`E2E instruction ${tag}`);
    await page.getByRole('button', { name: '+ Add Rule' }).click();
    await page.getByRole('button', { name: /Save AI Settings/ }).click();
    await expect.poll(() => dialogs.join('|'), { timeout: 20_000 }).toMatch(/saved|updated|success/i);
    const { data } = await admin().from('tenant_schemas').select('schema_config').eq('tenant_id', actor.tenantId).single();
    const ai = (data!.schema_config as any[]).find((s) => s.is_ai_settings);
    expect(ai.tone).toBe('Friendly');
    expect(ai.instructions).toBe(`E2E instruction ${tag}`);
    expect(Array.isArray(ai.emailRouting)).toBe(true);
    expect(ai.emailRouting.length).toBeGreaterThan(0);
    // the blueprint sections must survive an AI-settings save untouched
    expect((data!.schema_config as any[]).filter((s) => !s.is_ai_settings).length).toBeGreaterThan(1);
  });
});
