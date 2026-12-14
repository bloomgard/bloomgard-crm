import crypto from 'node:crypto';
import { assertAllowedName, blockedName, dangerousContent } from '@/lib/security/files';
import { Resend } from 'resend';
import { db } from '@/lib/agent/core';
import { createRec, listRecs } from '@/lib/platform/store';

/**
 * Email beyond the inbox table: what we send (so there is a Sent folder, whole conversations, and
 * the AI can learn how each person writes), conversation keys, and files in and out.
 *
 *  - Sent mail is an 'outbound_email' record in the workspace store, one per message.
 *  - Files live in the private Supabase Storage bucket `email-files`, under the workspace's id:
 *      <tenant>/in/<inbound email id>/<file>   attachments that arrived
 *      <tenant>/out/<upload id>/<file>          files someone attached to send
 *    An incoming file's details are an 'email_file' record; a sent file's are kept on its email.
 *  - A conversation's key is the Message-ID of its first message: the first entry of References,
 *    else In-Reply-To, else the message's own id. Replies we send carry the chain on, so the
 *    client's answer lands in the same conversation.
 */

export const BUCKET = 'email-files';
export const MAX_FILE = 15 * 1024 * 1024;      // one file
export const MAX_TOTAL = 25 * 1024 * 1024;     // everything on one email (Resend allows 40 MB)

export type MailFile = { filename: string; content_type: string; size: number; path: string; content_id?: string | null; inline?: boolean };

export type OutboundData = {
  to: string[]; cc?: string[]; bcc?: string[];
  from: string; subject: string; text: string; html?: string;
  sent_by: string | null;               // the person's email, or null for an automation
  source: 'inbox' | 'compose' | 'quote' | 'chat' | 'followup' | 'automation' | 'agent' | 'other';
  message_id: string;                   // without <>
  in_reply_to?: string | null;
  references?: string[];
  thread_key: string;
  quote_id?: string | null; qn?: string | null;
  files?: MailFile[];
  resend_id?: string | null;
  ai_drafted?: boolean;                 // sent as the AI wrote it, unedited
  edited?: boolean;                     // started from an AI draft and changed before sending
  draft_text?: string;                  // that draft, when there was one
  excluded?: boolean;                   // the person asked the AI not to learn from this one
};

export type InboundFileData = MailFile & { email_id: string; direction: 'in' };

const strip = (id?: string | null) => String(id || '').trim().replace(/^<|>$/g, '');
export const idsIn = (header?: string | null) => (String(header || '').match(/<[^>]+>/g) || []).map(strip).filter(Boolean);

/** The conversation a message belongs to: the first message's id. */
export function threadKeyOf(o: { messageId?: string | null; inReplyTo?: string | null; references?: string | string[] | null }) {
  const refs = Array.isArray(o.references) ? o.references.map(strip).filter(Boolean) : idsIn(o.references);
  return refs[0] || strip(o.inReplyTo) || strip(o.messageId) || `msg-${crypto.randomUUID()}`;
}

/** A fresh Message-ID on the sender's own domain, so replies can be matched to what we sent. */
export function newMessageId(from: string) {
  const domain = (String(from).match(/@([^>\s]+)/)?.[1] || 'bloomgard.co').toLowerCase();
  return `${crypto.randomUUID()}@${domain}`;
}

export const addressesOf = (v: string | string[] | undefined | null) =>
  (Array.isArray(v) ? v : String(v || '').split(','))
    .map((a) => String(a).trim()).filter(Boolean)
    .map((a) => (a.match(/<([^>]+)>/)?.[1] || a).trim().toLowerCase());

export async function recordOutbound(tenantId: string, data: OutboundData) {
  try {
    return await createRec<OutboundData>(tenantId, 'outbound_email' as any, data.subject || '(no subject)', {
      ...data,
      text: String(data.text || '').slice(0, 20000),
      html: data.html ? String(data.html).slice(0, 60000) : undefined,
    });
  } catch (e) {
    console.error('Could not record a sent email:', e);   // the email itself has gone; never fail the send
    return null;
  }
}

/* ---------------------------------------------------------------------------------- files */

let bucketReady = false;
export async function ensureBucket() {
  if (bucketReady) return;
  const { data } = await db.storage.getBucket(BUCKET);
  if (!data) {
    const { error } = await db.storage.createBucket(BUCKET, { public: false, fileSizeLimit: MAX_FILE });
    if (error && !/already exists/i.test(error.message)) throw new Error(error.message);
  }
  bucketReady = true;
}

const safeName = (n: string) => String(n || 'file').replace(/[^\w.\- ()]+/g, '_').replace(/\s+/g, ' ').slice(0, 120) || 'file';

/** Somewhere for the browser to upload a file it is about to send; it uploads straight to storage. */
export async function uploadSlot(tenantId: string, filename: string, size: number) {
  if (!filename) throw new Error('The file needs a name.');
  assertAllowedName(filename, { strict: true });
  if (!(size > 0)) throw new Error('That file is empty.');
  if (size > MAX_FILE) throw new Error(`Files can be up to ${MAX_FILE / 1024 / 1024} MB each.`);
  await ensureBucket();
  const path = `${tenantId}/out/${crypto.randomUUID()}/${safeName(filename)}`;
  const { data, error } = await db.storage.from(BUCKET).createSignedUploadUrl(path);
  if (error || !data) throw new Error(error?.message || 'Could not prepare the upload.');
  return { path, token: data.token };
}

/** A file must sit under this workspace's own folder before anyone may use it. */
export const ownsPath = (tenantId: string, path: string) => typeof path === 'string' && path.startsWith(`${tenantId}/`) && !path.includes('..');

export async function signedUrl(path: string, seconds = 3600, download?: string) {
  const { data } = await db.storage.from(BUCKET).createSignedUrl(path, seconds, download ? { download } : undefined);
  return data?.signedUrl || null;
}

/** Files someone uploaded to send, read back and checked, ready for Resend. */
export async function attachmentsFor(tenantId: string, files: Array<{ path: string; filename?: string }>) {
  const out: Array<{ filename: string; content: Buffer; contentType: string }> = [];
  const meta: MailFile[] = [];
  let total = 0;
  for (const f of (files || []).slice(0, 10)) {
    if (!ownsPath(tenantId, f.path)) throw new Error('That file belongs to another workspace.');
    const { data, error } = await db.storage.from(BUCKET).download(f.path);
    if (error || !data) throw new Error(`Could not read ${f.filename || 'a file'}. Attach it again.`);
    const buf = Buffer.from(await data.arrayBuffer());
    total += buf.length;
    if (total > MAX_TOTAL) throw new Error(`Attachments can add up to ${MAX_TOTAL / 1024 / 1024} MB per email.`);
    const filename = safeName(f.filename || f.path.split('/').pop() || 'file');
    assertAllowedName(filename, { strict: true });
    const bad = dangerousContent(buf, filename);
    if (bad) throw new Error(`${filename} is ${bad}, which cannot be sent.`);
    const contentType = data.type || 'application/octet-stream';
    out.push({ filename, content: buf, contentType });
    meta.push({ filename, content_type: contentType, size: buf.length, path: f.path });
  }
  return { attachments: out, files: meta };
}

/**
 * Keep the files that came with an incoming email. Resend gives each a download link that expires,
 * so they are copied into storage as soon as the email arrives.
 */
export async function saveInboundFiles(tenantId: string, emailRowId: string, resendEmailId: string) {
  if (!resendEmailId || !process.env.RESEND_API_KEY) return [];
  const resend = new Resend(process.env.RESEND_API_KEY);
  const { data, error } = await (resend.emails.receiving as any).attachments.list({ emailId: resendEmailId });
  if (error || !data?.data?.length) return [];
  await ensureBucket();
  const saved: InboundFileData[] = [];
  for (const a of data.data.slice(0, 20)) {
    try {
      if (a.size > MAX_FILE * 2) continue;   // very large files stay with the provider
      const res = await fetch(a.download_url);
      if (!res.ok) continue;
      const buf = Buffer.from(await res.arrayBuffer());
      const filename = safeName(a.filename || `attachment-${a.id}`);
      // a program or script sent to the inbox is not kept: it is noted in the security log instead
      const bad = blockedName(filename) ? 'a program or script' : dangerousContent(buf, filename);
      if (bad) {
        const { audit } = await import('@/lib/security/audit');
        await audit({ tenantId, action: 'email.attachment_blocked', outcome: 'blocked', severity: 'medium', detail: { filename, what: bad, size: buf.length, email_id: emailRowId } });
        continue;
      }
      const path = `${tenantId}/in/${emailRowId}/${a.id}-${filename}`;
      const { error: upErr } = await db.storage.from(BUCKET).upload(path, buf, { contentType: a.content_type || 'application/octet-stream', upsert: true });
      if (upErr) continue;
      const rec: InboundFileData = {
        email_id: emailRowId, direction: 'in', filename, content_type: a.content_type || 'application/octet-stream', size: buf.length, path,
        content_id: a.content_id ? strip(a.content_id) : null, inline: a.content_disposition === 'inline',
      };
      await createRec(tenantId, 'email_file' as any, filename, rec);
      saved.push(rec);
    } catch (e) { console.error('Could not keep an attachment:', e); }
  }
  return saved;
}

export async function inboundFiles(tenantId: string, emailIds: string[]) {
  if (!emailIds.length) return [] as InboundFileData[];
  const rows = await listRecs<InboundFileData>(tenantId, 'email_file' as any, { limit: 1000 });
  const want = new Set(emailIds);
  return rows.map((r) => r.data).filter((d) => want.has(d.email_id));
}
