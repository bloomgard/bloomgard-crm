---
title: Inbox
description: Receiving, reading, replying to and composing client email.
order: 5
section: Email
---

# Inbox

The Inbox shows every client email delivered to your workspace's inbound addresses
(see [Email setup](/crm/email/email-setup)). It is where enquiries arrive and where you
reply.

## Conversations and folders

The Inbox shows **conversations**, not single emails: a client's email, your reply and their answer
sit together, oldest first, the way they do in Gmail. The number beside a sender says how many
messages the conversation holds.

| Folder | What is in it |
|---|---|
| **Inbox** | every conversation with mail from a client |
| **Unread** | conversations with a message you have not opened |
| **Enquiries** | conversations Bloomgard AI read as a sales enquiry |
| **Starred** | conversations you starred |
| **Sent** | everything sent from the workspace: replies, emails you composed, quotes, follow-ups, and what automations sent |
| **Trash** | conversations you deleted; **Restore** brings one back |

- **Search** ("Search emails…") across senders, subjects and text.
- **Open** a conversation to read it (this marks it read). Older messages are folded to one line;
  click one to open it. **Show original formatting** shows an email as it was designed, pictures
  included.
- **Star**, **Mark as unread** and **Delete** act on the whole conversation.
- **Reply** at the bottom of the conversation. The reply goes from the workspace address and
  carries the conversation's email headers, so it lands in the same thread in your client's mail
  too, and their answer comes back into this conversation.
- **Compose** a new email.

## Files

- **Incoming:** files and pictures attached to a client's email are kept with it. Pictures show as
  thumbnails; any file opens in a new tab or downloads. Pictures placed inside an email show where
  they were placed with **Show original formatting**.
- **Outgoing:** attach files to a reply with the paper clip (several at once, up to 15 MB each and
  25 MB per email). They upload while you type, and the sent copy keeps them, so they open from Sent
  later.
- Files are stored privately for your workspace and are opened through links that expire after an hour.

## How incoming email is filed

When a message arrives, the app stores it and then tries to attach it to a quote:

1. If the subject contains a quote number (for example `Re: Quote QN-2026-014`) it is filed against that quote.
2. Otherwise, if the sender is a known client (their address is on a client record), it is filed against that client's **most recent quote**.
3. Otherwise it is kept in the Inbox as a new enquiry and attached to nothing. It is **never** attached to an unrelated quote.

When a message is attached to a quote, the client's text is added to that quote's
conversation history, the quote's last-contact date is updated, the conversation's
status becomes **incoming** (so the quote is *Hot* in [Follow-ups](/crm/sales/follow-ups)), and
any older AI draft is cleared so a stale draft is never shown for a new message. If AI is
enabled for the workspace, a fresh [draft reply](/crm/ai/ai-assistant) is prepared for review.

## Bloomgard AI on every email

Every email shows what Bloomgard AI made of it, under the message:

- an **enquiry** shows who it is from, what they asked for (matched to your catalogue or not), its
  score, and buttons to **Create quote**, **Open lead** or **Use reply**, which puts the drafted
  reply in the reply box above for you to edit and send;
- a reply, newsletter or anything else says so in one line, with **It is an enquiry** if the AI
  got it wrong.

New emails are read as they arrive. An older one shows **Read it**. Enquiries carry a *Lead* tag in
the list, and **Enquiries** above the list shows only those. See [Lead generation](/crm/sales/lead-gen).
