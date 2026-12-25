import { test, expect, Page } from '@playwright/test';
import { admin, resolveActor, Actor, Cleanup, waitFor } from '../helpers/db';
import { runTag } from '../helpers/env';
import { makeQuote } from '../helpers/fixtures';
import { openApp, go, captureDialogs } from './_app';
import { quoteValue } from '../../lib/quoteValue';

/**
 * "Whenever a quote is edited the old value is taken." The browser keeps the quotes it loaded when the
 * page opened. Exporting a PDF or moving the status used to write that whole copy back, undoing any edit
 * made since (by a colleague, or in another tab). Here the page is open, the quote is then edited
 * elsewhere, and everything the page does next must read and keep the edit.
 */
const field = (page: Page, label: string) =>
  page.locator(`div:has(> label:text-is("${label}"))`).locator('input, select').first();

test.describe('A page opened before a quote was edited', () => {
  let actor: Actor;
  const cleanup = new Cleanup();
  test.beforeAll(async () => { actor = await resolveActor(); });
  test.afterAll(async () => cleanup.run());

  const write = async (id: string, tag: string, rate: number, contact: string, extra: any = {}) => {
    const row = { item_code: `E2E-${tag}`, item_name: `E2E Stale item ${tag}`, uom: 'PCS', quantity: 10, item_rate: rate, item_br: rate * 10 };
    const { error } = await admin().from('quotations').update({
      custom_metadata: {
        'Client Information': { client_name: `E2E Stale Co ${tag}`, contact_person: contact, email_id: `stale-${tag}@e2e-buyer.test` },
        'Quote Details': { status: 'Inquiry', payment_terms: '30 days', subtotal: rate * 10 },
        Products: [row], ...extra,
      },
    }).eq('id', id);
    if (error) throw error;
    await admin().from('quotation_items').delete().eq('quotation_id', id);
    await admin().from('quotation_items').insert([{ quotation_id: id, display_order: 0, ...row, custom_metadata: row }]);
  };
  const read = async (id: string) =>
    (await admin().from('quotations').select('qn_number, status, custom_metadata, quotation_items(*)').eq('id', id).single()).data!;

  /** A quote the page has loaded at 111 a piece, then edited elsewhere to 222. */
  async function staleQuote(page: Page, name: string) {
    const tag = `${runTag()}-${name}`;
    const q = await makeQuote(actor, cleanup, tag, {});
    await write(q.id, tag, 111, `Old Contact ${tag}`);
    await openApp(page);
    await go(page, 'Quotes');
    await expect(page.getByText(q.qn, { exact: true }).first()).toBeVisible();
    await write(q.id, tag, 222, `New Contact ${tag}`, { agent_summary: `kept ${tag}` });
    return { ...q, tag };
  }

  test('the PDF shows the edit, and exporting it does not undo the edit', async ({ page }) => {
    const q = await staleQuote(page, 'pdf');
    await page.getByText(q.qn, { exact: true }).first().click();
    const popup = page.waitForEvent('popup');
    await page.getByRole('button', { name: 'Download PDF' }).click();
    await popup;
    await waitFor(async () => ((await read(q.id)).custom_metadata.has_pdf_generated ? true : null), 15_000, 500, 'PDF mark');
    const saved = await read(q.id);
    expect(saved.custom_metadata['Quote Details'].subtotal).toBe(2220);
    expect(saved.custom_metadata['Client Information'].contact_person).toBe(`New Contact ${q.tag}`);
    expect(quoteValue(saved)).toBe(2220);

    await page.getByRole('button', { name: 'Preview PDF' }).click();
    const doc = page.frameLocator('iframe').first().locator('body');
    await expect(doc).toContainText(/2,?220/);
    await expect(doc).toContainText(`New Contact ${q.tag}`);
  });

  test('editing starts from the latest version and keeps what the form does not show', async ({ page }) => {
    const dialogs = captureDialogs(page);
    const q = await staleQuote(page, 'edit');
    await page.getByText(q.qn, { exact: true }).first().click();
    await page.getByTitle('Edit').click();
    await expect.poll(() => field(page, 'Rate').inputValue(), { timeout: 10_000 }).toBe('222');
    await expect(page.getByLabel('Contact Person')).toHaveValue(`New Contact ${q.tag}`);

    // while the form is open an email reply is recorded on the quote: saving must not drop it
    const cur = await read(q.id);
    await admin().from('quotations').update({ custom_metadata: { ...cur.custom_metadata, agent_conversations: [{ role: 'client', content: `hello ${q.tag}` }] } }).eq('id', q.id);

    await field(page, 'Rate').fill('333');
    await page.getByLabel('Payment Terms').fill('');
    await page.getByRole('button', { name: 'Save', exact: true }).click();
    await expect.poll(() => dialogs.join('|'), { timeout: 20_000 }).toContain(`Successfully saved ${q.qn}-Rev-1!`);
    // the list already shows the new amount when the message appears
    await expect(page.getByTestId('quotes-table').locator('tr', { hasText: `${q.qn}-Rev-1` })).toContainText('3,330', { timeout: 1500 });

    const saved = await read(q.id);
    expect(saved.quotation_items).toHaveLength(1);
    expect(Number(saved.quotation_items[0].item_rate)).toBe(333);
    expect(quoteValue(saved)).toBe(3330);
    expect(saved.custom_metadata.agent_summary).toBe(`kept ${q.tag}`);
    expect(saved.custom_metadata.agent_conversations?.[0]?.content).toBe(`hello ${q.tag}`);
    expect(saved.custom_metadata['Quote Details'].payment_terms || '').toBe('');

    // Home counts the new amount
    const overview = page.waitForResponse((r) => r.url().includes('/api/agent/overview') && r.ok());
    await go(page, 'Home');
    const latest = (await (await overview).json()).latest as any[];
    const mine = latest.find((x) => x.qn === `${q.qn}-Rev-1`);
    if (mine) expect(mine.value).toBe(3330);
  });

  test('a save that cannot store the line items says so and keeps the old ones', async ({ page }) => {
    const dialogs = captureDialogs(page);
    const q = await staleQuote(page, 'fail');
    await page.getByText(q.qn, { exact: true }).first().click();
    await page.getByTitle('Edit').click();
    await expect.poll(() => field(page, 'Rate').inputValue(), { timeout: 10_000 }).toBe('222');
    await page.route(/rest\/v1\/quotation_items/, (r) => (r.request().method() === 'POST' ? r.fulfill({ status: 500, contentType: 'application/json', body: '{"message":"blocked by the test"}' }) : r.continue()));
    await field(page, 'Rate').fill('444');
    await page.getByRole('button', { name: 'Save', exact: true }).click();
    await expect.poll(() => dialogs.join('|'), { timeout: 20_000 }).toContain('Save Failed');
    const saved = await read(q.id);
    expect(saved.qn_number).toBe(q.qn);                          // nothing half saved
    expect(saved.quotation_items).toHaveLength(1);
    expect(quoteValue(saved)).toBe(2220);
  });
});
