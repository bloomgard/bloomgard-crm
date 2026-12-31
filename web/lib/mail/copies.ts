import { createHash, createHmac, randomInt, timingSafeEqual } from 'crypto';
import { Resend } from 'resend';
import { db } from '@/lib/agent/core';
import { sendEmail } from '@/lib/email';
import { blockedName } from '@/lib/security/files';
import type { DomainState } from '@/lib/emailDomain';

/*
 * Two inboxes at once, when Bloomgard is the company's mailbox: every shared email that arrives is also sent on to
 * one more address (a Gmail someone reads on their phone, say). The domain's MX can name only one mailbox, so the
 * second inbox gets a copy. A company whose mail lives elsewhere does the reverse: that mailbox forwards here.
 *
 * The address is used only once somebody there has read back a code, so a typing mistake cannot send a company's
 * mail to a stranger. State: tenants.features_jsonb.email_copy.
 */
export type CopyState = {
  to?: string; since?: string; by?: string; last_at?: string; last_error?: string | null;
  pending?: { to: string; code: string; until: number; tries: number; sent_at: number } | null;
};

/** On every copy we send. Mail that carries it is never copied again, or two forwarding inboxes would go round for ever. */
export const COPY_HEADER = 'X-Bloomgard-Copy';
export const copyMark = (tenantId: string) => createHash('sha256').update(`copy:${tenantId}`).digest('hex').slice(0, 16);

const MAX_FILES = 25 * 1024 * 1024;
const VALID = /^[^\s@<>"',;]+@[^\s@<>"',;]+\.[^\s@<>"',;]+$/;
const hash = (tenantId: string, to: string, code: string) => createHmac('sha256', process.env.SUPABASE_SERVICE_ROLE_KEY || '').update(`${tenantId}\n${to}\n${code}`).digest('hex');

async function read(tenantId: string) {
  const { data, error } = await db.from('tenants').select('company_name, custom_email_sender, features_jsonb').eq('id', tenantId).single();
  if (error) throw new Error(error.message);
  const f = (data?.features_jsonb || {}) as any;
  return { company: String(data?.company_name || ''), sender: String(data?.custom_email_sender || ''), features: f, domain: f.email_domain as DomainState | undefined, copy: (f.email_copy || {}) as CopyState };
}
async function write(tenantId: string, copy: CopyState | null) {
  const { features } = await read(tenantId);
  const next = { ...features };
  if (copy) next.email_copy = copy; else delete next.email_copy;
  const { error } = await db.from('tenants').update({ features_jsonb: next }).eq('id', tenantId);
  if (error) throw new Error(error.message);
}

/** For the settings screen: never the code. */
export async function copyView(tenantId: string) {
  const { copy } = await read(tenantId);
  return { to: copy.to || null, last_at: copy.last_at || null, last_error: copy.last_error || null, waiting_for: copy.pending && copy.pending.until > Date.now() ? copy.pending.to : null };
}

export async function askForCopies(tenantId: string, address: string) {
  const to = String(address || '').trim().toLowerCase();
  if (!VALID.test(to)) throw new Error('Type the full address of your other inbox, e.g. you@gmail.com.');
  const { domain, copy, company } = await read(tenantId);
  if (!domain?.mailbox?.on) throw new Error('Copies are for mail that arrives in Bloomgard first. Turn on Bloomgard as your inbox, or forward from your other inbox instead.');
  const at = to.split('@')[1];
  if (at === domain.name || at === domain.reply?.name) throw new Error(`Mail to @${at} already arrives in Bloomgard, so a copy would come straight back. Use an address somewhere else.`);
  if (at === 'bloomgard.co' || at.endsWith('.bloomgard.co')) throw new Error('Use an address outside Bloomgard.');
  if (copy.to === to) throw new Error(`Copies already go to ${to}.`);
  if (copy.pending && Date.now() - copy.pending.sent_at < 60_000) throw new Error('A code was just sent. Wait a minute before asking for another.');
  const code = String(randomInt(0, 1_000_000)).padStart(6, '0');
  await write(tenantId, { ...copy, pending: { to, code: hash(tenantId, to, code), until: Date.now() + 15 * 60_000, tries: 0, sent_at: Date.now() } });
  try {
    await sendEmail({
      from: 'Bloomgard <support@bloomgard.co>', to, subject: `${code} is your Bloomgard code`,
      text: `${company || 'A company'} wants to send a copy of its incoming email to this address.\n\nIf that is right, type this code in Bloomgard, under Settings, Email Settings: ${code}\n\nIt works for 15 minutes. If you did not expect this, ignore it and nothing will be sent.`,
    });
  } catch (e) { await write(tenantId, { ...copy, pending: null }); throw e; }
}

export async function confirmCopies(tenantId: string, code: string, by: string) {
  const { copy } = await read(tenantId);
  const p = copy.pending;
  if (!p || p.until < Date.now()) throw new Error('That code has run out. Ask for a new one.');
  if (p.tries >= 5) throw new Error('Too many wrong codes. Ask for a new one.');
  // counted before it is checked, so guesses sent together do not share one try
  await write(tenantId, { ...copy, pending: { ...p, tries: p.tries + 1 } });
  const got = Buffer.from(hash(tenantId, p.to, String(code || '').replace(/\D/g, ''))), want = Buffer.from(p.code);
  if (got.length !== want.length || !timingSafeEqual(got, want)) throw new Error('That is not the code we sent.');
  await write(tenantId, { to: p.to, since: new Date().toISOString(), by, pending: null, last_error: null });
  return p.to;
}

export const stopCopies = (tenantId: string) => write(tenantId, null);

const esc = (s: string) => s.replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]!));
const bareOf = (s: string) => String(s.match(/<([^>]+)>/)?.[1] || s).trim().toLowerCase();

/**
 * Send one email that arrived on to the other inbox. It cannot go out in the writer's name (their domain would refuse
 * it), so it comes from the company's own sender with the writer's name in front, and Reply-To is the writer.
 */
export async function sendCopy(tenantId: string, mail: { emailId?: string | null; from: string; to: string; subject: string; text: string; html: string; header: (name: string) => string }) {
  if (mail.header(COPY_HEADER.toLowerCase())) return false;
  const { domain, copy, company, sender } = await read(tenantId);
  if (!domain?.mailbox?.on || !copy.to || bareOf(mail.from) === copy.to) return false;
  const resend = new Resend(process.env.RESEND_API_KEY);

  let { html, text } = mail; let replyTo = [bareOf(mail.from)]; let writer = mail.header('from') || mail.from;
  const files: any[] = []; const left: string[] = [];
  if (mail.emailId) {
    // inline pictures as attachments: most mail apps do not show pictures written into the HTML itself
    const { data: full } = await resend.emails.receiving.get(mail.emailId, { html_format: 'cid' });
    if (full) {
      html = full.html || ''; text = full.text || text;
      const asked = (full.reply_to || []).map(bareOf).filter((a) => VALID.test(a));
      if (asked.length) replyTo = asked;
      writer = full.headers?.from || writer;
      if (full.attachments?.length) {
        const { data: list } = await resend.emails.receiving.attachments.list({ emailId: mail.emailId });
        let total = 0;
        for (const a of list?.data || []) {
          const filename = a.filename || `attachment-${a.id}`;
          if (blockedName(filename) || total + a.size > MAX_FILES) { left.push(filename); continue; }
          total += a.size;
          files.push({ filename, path: a.download_url, contentType: a.content_type, ...(a.content_id ? { contentId: a.content_id.replace(/^<|>$/g, '') } : {}) });
        }
        if (!list) left.push('its attachments');
      }
    }
  }
  const name = (writer.replace(/<[^>]*>/, '').replace(/["\\\r\n<>,;:@()[\]]/g, ' ').replace(/\s+/g, ' ').trim() || bareOf(mail.from).split('@')[0]).slice(0, 60);
  const own = domain.status === 'verified' && sender.toLowerCase().endsWith(`@${domain.name}`) ? sender : 'support@bloomgard.co';
  const via = company.replace(/["\\\r\n<>,;:@()[\]]/g, ' ').trim().slice(0, 40) || 'Bloomgard';
  const note = (missing: string[]) => `Copy from your Bloomgard inbox. Sent by ${bareOf(mail.from)} to ${mail.to}.${missing.length ? ` Not included: ${missing.join(', ')}. Open the email in Bloomgard to see them.` : ''}`;
  const post = (attachments: any[], missing: string[], key: string) => resend.emails.send({
    from: `"${name} via ${via}" <${own}>`, to: [copy.to!], replyTo, subject: mail.subject || '(no subject)',
    text: `${text || (html ? 'Open this email in Bloomgard to read it.' : '')}\n\n--\n${note(missing)}`,
    ...(html ? { html: `${html}<p style="margin-top:24px;font:12px sans-serif;color:#777">${esc(note(missing))}</p>` } : {}),
    ...(attachments.length ? { attachments } : {}),
    headers: { [COPY_HEADER]: copyMark(tenantId) },
  }, mail.emailId ? { idempotencyKey: `copy-${tenantId}-${mail.emailId}-${key}` } : {});

  let sent = await post(files, left, 'full');
  if (sent.error && files.length) sent = await post([], [...left, ...files.map((f) => f.filename)], 'bare');
  // only the outcome is written, on the state as it is now: the address may have been changed meanwhile
  const { copy: latest } = await read(tenantId);
  if (latest.to === copy.to) await write(tenantId, { ...latest, last_at: new Date().toISOString(), last_error: sent.error ? sent.error.message : null });
  if (sent.error) console.error('Could not send a copy to the other inbox:', sent.error);
  return !sent.error;
}
