// Centralized outbound email module. All mail goes through Resend.
import { createHash } from 'crypto';
import { Resend } from 'resend';

const resend = new Resend(process.env.RESEND_API_KEY);

/** Marks mail a workspace sent, so it is recognised if it comes back to that workspace's own inbox. */
export const SENT_BY_HEADER = 'X-Bloomgard-Sent-By';
export const sentByMark = (tenantId: string) => createHash('sha256').update(`sent-by:${tenantId}`).digest('hex').slice(0, 16);

export const getDynamicSender = (
  companyName?: string, 
  customEmail?: string, 
  tenantDomain?: string
): string => {
  let email = customEmail;
  if (!email && tenantDomain) {
    email = `billing@${tenantDomain}`;
  }
  if (!email) {
    email = 'info@bloomgard.co'; // Master fallback
  }
  const name = companyName || 'Bloomgard erp';
  return `${name} <${email}>`;
};

export const sendEmail = async (mailOptions: {
  from: string;
  to: string | string[];
  replyTo?: string | string[];
  subject: string;
  text: string;
  html?: string;
  attachments?: any[];
  cc?: string | string[];
  bcc?: string | string[];
  headers?: any;
  /** Keep a copy in the workspace's Sent mail and its conversation (lib/mail/store.ts). */
  log?: SendLog;
}) => {
  // Resend takes headers as a plain object; some callers built [{ name, value }] lists
  if (Array.isArray(mailOptions.headers)) {
    mailOptions = { ...mailOptions, headers: Object.fromEntries(mailOptions.headers.filter((h: any) => h?.name).map((h: any) => [h.name, h.value])) };
  }
  if (mailOptions.log?.tenantId) mailOptions = { ...mailOptions, headers: { ...(mailOptions.headers || {}), [SENT_BY_HEADER]: sentByMark(mailOptions.log.tenantId) } };
  // A reply carries the conversation on: In-Reply-To the message it answers, References the chain
  if (mailOptions.log?.inReplyTo) {
    const wrap = (id: string) => `<${String(id).replace(/^<|>$/g, '')}>`;
    const chain = [...(mailOptions.log.references || []), mailOptions.log.inReplyTo].filter(Boolean).map(wrap);
    mailOptions = { ...mailOptions, headers: { ...(mailOptions.headers || {}), 'In-Reply-To': wrap(mailOptions.log.inReplyTo), References: [...new Set(chain)].join(' ') } };
  }
  // Sent by a person with their own forwarding address: replies come back to it, so they stay theirs
  if (mailOptions.log?.sentBy && mailOptions.log.tenantId) {
    try {
      const [{ db }, { likeExact }] = await Promise.all([import('@/lib/agent/core'), import('@/lib/sql')]);
      const { data: me } = await db.from('profiles').select('inbound_email').eq('tenant_id', mailOptions.log.tenantId)
        .ilike('email', likeExact(mailOptions.log.sentBy)).maybeSingle();
      if (me?.inbound_email && /@/.test(me.inbound_email)) mailOptions = { ...mailOptions, replyTo: me.inbound_email };
    } catch { /* keep the Reply-To the caller chose */ }
  }
  const sent = await deliver(mailOptions);
  if (mailOptions.log && sent?.id) await keepCopy(mailOptions, sent.id).catch((e) => console.error('Could not keep a copy of a sent email:', e));
  return sent;
};

export type SendLog = {
  tenantId: string;
  sentBy: string | null;
  source: 'inbox' | 'compose' | 'quote' | 'chat' | 'followup' | 'automation' | 'agent' | 'other';
  inReplyTo?: string | null;
  references?: string[];
  quoteId?: string | null;
  qn?: string | null;
  files?: Array<{ filename: string; content_type: string; size: number; path: string }>;
  aiDrafted?: boolean;
  /** the AI's draft this started from, if any: kept beside what was actually sent */
  draft?: string | null;
};

/** Record what was sent, with the Message-ID the provider gave it, so replies find their conversation. */
async function keepCopy(o: any, resendId: string) {
  const { recordOutbound, threadKeyOf, addressesOf } = await import('@/lib/mail/store');
  let messageId = '';
  try { const { data } = await resend.emails.get(resendId); messageId = String(data?.message_id || '').replace(/^<|>$/g, ''); } catch { /* found later */ }
  const log: SendLog = o.log;
  const refs = (log.references || []).map((r) => String(r).replace(/^<|>$/g, ''));
  await recordOutbound(log.tenantId, {
    to: addressesOf(o.to), cc: addressesOf(o.cc), bcc: addressesOf(o.bcc),
    from: o.from, subject: o.subject || '', text: o.text || String(o.html || '').replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ').trim(), html: o.html,
    sent_by: log.sentBy, source: log.source,
    message_id: messageId || `resend:${resendId}`,
    in_reply_to: log.inReplyTo ? String(log.inReplyTo).replace(/^<|>$/g, '') : null, references: refs,
    thread_key: log.inReplyTo ? threadKeyOf({ inReplyTo: log.inReplyTo, references: refs }) : (messageId || `resend:${resendId}`),
    quote_id: log.quoteId || null, qn: log.qn || null, files: log.files || [], resend_id: resendId,
    ...draftVsFinal(log, o.text || String(o.html || '').replace(/<br\s*\/?>/gi, '\n').replace(/<[^>]+>/g, '')),
  });
}

/** Sent as the AI wrote it, or changed first? A changed draft teaches the AI what this person prefers. */
function draftVsFinal(log: SendLog, finalText: string) {
  const squash = (t: string) => String(t || '').replace(/\s+/g, ' ').trim().toLowerCase();
  if (!log.draft) return { ai_drafted: !!log.aiDrafted, edited: false };
  const same = squash(log.draft) === squash(finalText);
  return { ai_drafted: same, edited: !same, draft_text: String(log.draft).slice(0, 8000) };
}

const deliver = async (mailOptions: any) => {
  // A bad Reply-To (e.g. "@inbound.bloomgard.co" from an empty forwarding address) makes Resend refuse the
  // whole email. Drop invalid ones rather than failing the send; replies then go to the From address.
  const validAddr = (a: string) => /^[^\s@<>"']+@[^\s@<>"']+\.[^\s@<>"']+$/.test(String(a).replace(/^.*<([^>]+)>\s*$/, '$1').trim());
  if (mailOptions.replyTo) {
    const list = (Array.isArray(mailOptions.replyTo) ? mailOptions.replyTo : [mailOptions.replyTo]).filter(validAddr);
    mailOptions = { ...mailOptions, replyTo: list.length ? list : undefined };
  }
  try {
    const response = await resend.emails.send({
      from: mailOptions.from,
      to: typeof mailOptions.to === 'string' ? [mailOptions.to] : mailOptions.to,
      replyTo: mailOptions.replyTo,
      subject: mailOptions.subject,
      text: mailOptions.text,
      html: mailOptions.html,
      cc: mailOptions.cc,
      bcc: mailOptions.bcc,
      attachments: mailOptions.attachments,
      headers: mailOptions.headers
    });

    if (response.error) {
      throw new Error(`Resend Error (${response.error.name}): ${response.error.message}`);
    }
    
    return response.data;
  } catch (error: any) {
    // Fallback for unverified domains (Resend throws 403 or specific validation errors)
    if (
      error.message?.includes('verified') || 
      error.message?.includes('verify') || 
      error.message?.includes('validation_error') ||
      error.message?.includes('own email address') ||
      error.statusCode === 403
    ) {
      console.warn('Sender rejected due to unverified domain, falling back to onboarding@resend.dev');
      const fallbackOptions = { ...mailOptions };
      
      let originalEmail = '';
      if (typeof fallbackOptions.from === 'string') {
        const match = fallbackOptions.from.match(/^(.*?)<(.*?)>$/);
        if (match) {
          originalEmail = match[2].trim();
        } else {
          originalEmail = fallbackOptions.from.trim();
        }
      }
      
      if (!fallbackOptions.replyTo && originalEmail) {
        fallbackOptions.replyTo = originalEmail;
      }
      
      // Resend's shared sandbox sender can only deliver to addresses you own, so this
      // fallback is opt-in: set RESEND_FALLBACK_TO (comma-separated) in the environment.
      // Without it we surface the error instead of silently redirecting client mail.
      const fallbackTo = (process.env.RESEND_FALLBACK_TO || '')
        .split(',').map((a) => a.trim()).filter(Boolean);
      if (fallbackTo.length === 0) {
        throw new Error(
          `Sender domain is not verified in Resend (${originalEmail || mailOptions.from}). ` +
          'Verify the domain in Resend, or set RESEND_FALLBACK_TO for sandbox testing. ' +
          `Original error: ${error.message}`
        );
      }
      fallbackOptions.from = 'onboarding@resend.dev';
      fallbackOptions.to = fallbackTo;

      const response = await resend.emails.send({
        from: fallbackOptions.from,
        to: fallbackOptions.to,
        replyTo: fallbackOptions.replyTo,
        subject: fallbackOptions.subject,
        text: fallbackOptions.text,
        html: fallbackOptions.html,
        attachments: fallbackOptions.attachments,
        headers: fallbackOptions.headers
      });

      if (response.error) throw new Error(`Fallback Resend Error: ${response.error.message}`);
      return response.data;
    }
    throw error;
  }
};
