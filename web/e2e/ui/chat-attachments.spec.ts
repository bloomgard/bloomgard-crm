import { test, expect } from '@playwright/test';
import fs from 'fs';
import os from 'os';
import path from 'path';
import { admin, resolveActor, Actor, Cleanup } from '../helpers/db';
import { runTag } from '../helpers/env';
import { openApp, pageErrors } from './_app';

/**
 * Home: files and folders dropped on the page (or picked with the paperclip) come into the chat as
 * cards with what is in them, and no choice chips. The message box never gets the
 * file's path typed into it.
 */
const SHOTS = process.env.E2E_SHOTS || '';
const shot = async (page: any, name: string) => { if (SHOTS) await page.screenshot({ path: path.join(SHOTS, `${name}.png`), fullPage: false }); };

test.describe.serial('Home chat attachments, in the browser', () => {
  let actor: Actor; let tag: string;
  const cleanup = new Cleanup();

  test.beforeAll(async () => {
    actor = await resolveActor(); tag = runTag();
    cleanup.add(async () => {
      const { data } = await admin().from('master_data').select('id, metadata').eq('tenant_id', actor.tenantId).eq('category', 'upload').like('label', `%${tag}%`);
      const paths = (data || []).flatMap((r: any) => (r.metadata?.items || []).map((i: any) => i.path)).filter(Boolean);
      if (paths.length) await admin().storage.from('email-files').remove(paths);
      for (const r of data || []) await admin().from('master_data').delete().eq('id', r.id);
    });
  });
  test.afterAll(async () => { await cleanup.run(); });

  test('a dropped file and a picked folder become cards, without choice chips; nothing is typed into the box', async ({ page }) => {
    test.setTimeout(120_000);
    const errors = pageErrors(page);
    await openApp(page);
    const box = page.getByLabel('Message Bloomgard AI');
    await expect(box).toBeVisible();

    // drop a spreadsheet on the message box
    const csv = `Code,Item,Rate\nDR-1,Valve ${tag},120\nDR-2,Elbow,45\n`;
    const dt = await page.evaluateHandle(({ csv, name }) => {
      const d = new DataTransfer();
      d.items.add(new File([csv], name, { type: 'text/csv' }));
      return d;
    }, { csv, name: `rates ${tag}.csv` });
    await box.dispatchEvent('dragenter', { dataTransfer: dt });
    await expect(page.getByText('Drop to attach')).toBeVisible();
    await shot(page, 'attach-1-dropzone');
    await box.dispatchEvent('drop', { dataTransfer: dt });
    await expect(page.getByText('Drop to attach')).toHaveCount(0);

    const tray = page.getByLabel('Attached', { exact: true });
    await expect(tray.getByText(`rates ${tag}.csv`)).toBeVisible({ timeout: 30_000 });
    await expect(tray.getByText('2 rows · 3 columns')).toBeVisible();
    await expect(box).toHaveValue('');
    // once attached, no choice chips: the cards and the message box only
    await expect(page.getByLabel('Suggestions')).toHaveCount(0);
    await expect(page.getByRole('button', { name: 'Make a datasheet' })).toHaveCount(0);

    // a whole folder through the paperclip
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'bg-attach-'));
    const top = path.join(dir, `Design ${tag}`);
    fs.mkdirSync(path.join(top, 'drawings'), { recursive: true });
    fs.writeFileSync(path.join(top, 'brief.txt'), `Rooftop pump brief ${tag}`);
    fs.writeFileSync(path.join(top, 'prices.csv'), csv);
    fs.writeFileSync(path.join(top, 'drawings', 'notes.md'), '# Notes');
    cleanup.add(async () => fs.rmSync(dir, { recursive: true, force: true }));
    await page.getByLabel('Attach folders').setInputFiles(top);
    const folderCard = tray.locator('.agent-att--folder');
    await expect(folderCard.getByText(`Design ${tag}`)).toBeVisible({ timeout: 30_000 });
    await expect(folderCard.getByText(/3 files · /)).toBeVisible();
    await expect(folderCard.getByRole('button', { name: 'Sort into Company data' })).toBeVisible();
    await shot(page, 'attach-2-tray');

    // the server has both, readable
    const { data } = await admin().from('master_data').select('label, metadata').eq('tenant_id', actor.tenantId).eq('category', 'upload').like('label', `%${tag}%`);
    expect((data || []).map((r: any) => r.label).sort()).toEqual([`Design ${tag}`, `rates ${tag}.csv`]);
    expect((data || []).find((r: any) => r.label === `Design ${tag}`)!.metadata.items.map((i: any) => i.rel).sort())
      .toEqual([`Design ${tag}/brief.txt`, `Design ${tag}/drawings/notes.md`, `Design ${tag}/prices.csv`]);

    // removed from the message before sending
    await tray.getByRole('button', { name: `Remove rates ${tag}.csv` }).click();
    await tray.getByRole('button', { name: `Remove Design ${tag}` }).click();
    await expect(tray).toHaveCount(0);
    await expect(page.getByLabel('Suggestions')).toBeVisible();
    expect(errors, errors.join('\n')).toEqual([]);
  });
});
