---
title: "Home: Bloomgard AI"
description: "The AI command centre you land on: ask, search, act, and chart in plain language."
order: 6
section: AI
---

# "Home: Bloomgard AI"

**Home** is the first screen. It is built around Bloomgard AI, an assistant that can read your whole
workspace and, with your confirmation, change it.

## What is on the screen

- **Stats strip** (top): total quotes (with a trend line and pipeline value), quotes per status (click a status to ask about it), **My contribution**, and a **Pulse** of unread emails, clients waiting for a reply, and hot/warm/cold follow-ups.
- **Bloomgard AI** (the rest of the page, not a box): the conversation sits under your stats and latest quotes, with the command bar docked at the bottom. Type or dictate (microphone button), press **Enter** to send, **Shift+Enter** for a new line, and **⌘K / Ctrl+K** from anywhere to jump to it.
- **Status & logs** (in the stats strip): one box for both, since a status is a log too. The big dropdown starts on *Quote status* (with a small status dropdown) and lists every [log module](/crm/configuration/settings#log-modules); for a log, small dropdowns filter by each of its dropdowns, by who logged it and by period. Click the number to ask about it.
- **Latest quotes** (the three newest) with a **Create quote** button beneath them.
- **Three suggestion chips** above the command bar, generated from your live data, for example "Summarize 3 unread emails". **Click the command bar** to drop up many more questions you can ask; type to filter them, and pick a template (marked *edit*) to fill it in yourself.

## What you can ask

| Do this | Example |
|---|---|
| Find and explain | "Find the Delta Logistics quote and summarise the conversation." |
| Query anything | "Which quotes over ₹50,000 have had no reply for 10 days?" |
| Read email | "Summarize my unread emails." |
| Charts | "Pie chart of quote value by client." |
| Create a quote | "Create a quote for Acme Steel, 40 of ITM-001 and 10 of ITM-014." |
| Send email | "Reply to Priya confirming delivery next week." |
| Change the catalogue | "Change the rate of ITM-001 to 95." |
| Review or change settings | "Explain my email setup." / "Set the AI tone to Friendly." |
| Update a quote | "Mark QN-2026-007 as Approved." |
| Build the form | "Create an Action log with Call, Visit and Meeting, and an Outcome dropdown." |
| Add a teammate | "Add priya@acme.com as a manager." (the password is shown once) |
| Log something | "Log a call on QN-2026-007: positive, sending samples." |

## Changes always need your OK

The assistant reads freely, but **it never changes anything on its own**. When you ask for a change
it prepares an **action card** that shows exactly what will happen (the email text, the old and new
value, the new status). Nothing is applied until you press **Confirm**; **Dismiss** discards it.
Every confirmed action is re-checked on the server against your role and the allowed fields.

Agents can only see and change their own quotes. Catalogue edits and workspace AI settings are for
Managers and Admins.

## Watching it work, and answering its questions

- **Its plan.** For a job with several steps, the assistant first shows a short checklist (for
  example *Find quiet quotes → Pick which to chase → Draft the emails*) and ticks each step off as it
  goes, with a bar showing how far it has got.
- **Each step as it happens.** Every lookup or change it makes appears with a spinner, then a tick
  and how long it took. When the answer is in, they fold into one line ("Worked through 4 steps in
  3.2s") that opens again on a click.
- **Questions, with buttons.** When it needs a decision that is yours (which of two quotes, which
  client, which template) or a value it does not have (an amount, a date), it stops and asks: pick
  an option, or type the value and press **Continue**. It carries on from your answer.

## Your writing style

When Bloomgard AI writes an email for you (a reply, a follow-up, a draft in the Inbox, an automation's
reply), it writes the way **you** write. It keeps a library of your replies:

- emails you wrote and sent yourself;
- AI drafts you **changed** before sending, kept as the pair (what it wrote, what you sent), so it
  learns what you prefer to change;
- your earlier replies from your quotes' conversations, from before sent mail was kept.

Drafts it wrote that you sent unchanged are left out, so it learns your voice, not its own. From the
library it keeps a short description of your style (greeting, length, tone, phrases, sign-off), and
refreshes it as you send more. Each person's library is their own.

**Settings → Your Profile → How Bloomgard AI writes for you** shows that description and the replies
it learns from. Open one to see it (with the AI draft beside your changes), **Don't learn from this
one** removes it, **Refresh** rewrites the description, and **Learning off** stops it; the workspace's
tone from AI Settings is used instead.

## Attaching a spreadsheet

The paper clip in the chat box attaches an Excel or CSV file. Tell the AI what it is ("save this as
Pipe prices and use it when someone asks about pipes") and it prepares a new
[company datasheet](/crm/sales/master-data) for your OK.

## Transparency

Answers are grounded in your data. Charts and quote lists are clickable. Your conversation is
kept in your browser, and **New chat** starts fresh.
