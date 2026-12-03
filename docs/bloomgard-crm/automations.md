---
title: Automations
description: Rules that act on quotes by themselves, with every run on record.
order: 20
section: Automation & teamwork
---

# Automations

**Studio → Automations** (also reachable from Settings → Automations) holds rules of the form *when something happens, if these conditions
hold, do these steps*. Managers and admins create and change them; everyone can see them.

## Start from a ready-made one

| Automation | What it does |
|---|---|
| Chase quiet quotes | After 7 quiet days, drafts an AI follow-up for the owner to approve. |
| Approved → raise the PO | Gives the owner a task to raise the PO or invoice, and tells managers. |
| Big quote check | A quote over ₹5,00,000 needs a manager's OK. |
| New enquiry | A client email that matches no quote becomes a task. |
| Lost → ask why | Asks the owner to note why the quote was lost. |
| Follow-up due | Tells the owner when a follow-up date arrives. |
| Daily digest | Every morning, a summary for managers. |

## When

A quote is created · its status moves (optionally from or to a stage) · it has been quiet for N
days · its follow-up date is reached · a log entry is added · a client email arrives · someone adds
a team note · every morning · only when run by hand.

## Only if

Conditions on the status, amount, client, owner, days quiet, quote number, **colour tag**, where it
**came from** (website, email or manual), its **reference** (such as a website order number), or any
field of your [quote form](/crm/configuration/settings) (for example *Quote Details › Payment Terms*).

## Then

Change the status · add a log entry · create a task · notify people · send an email · draft an AI
follow-up · hand the quote to someone · post to Slack · call a webhook · add a team note · **set the
colour tag** · **email the client a link to the quote** (their own page to view the items and total,
accept, or ask for changes).

Text can use `{{client}}`, `{{contact}}`, `{{qn}}`, `{{amount}}`, `{{status}}`, `{{days_quiet}}`,
`{{owner}}`, `{{tag}}` and `{{reference}}`.

### Example: orders from your website

The ready-made **Website orders: tag and confirm** does this: *When a quote is created, if it came
from: website, then set the colour tag to blue, email the client a link to the quote, and notify its
owner.* Orders arrive through the [Inbound API](/crm/platform/plugins#inbound-api). You can also ask
Bloomgard AI for it in words: "when an order comes in from the website, tag it blue and send the
customer their quote link".

There is no invoice document yet: the link shows the quote. Tax invoices with their own numbering
are planned.

## The promises

- **Applying it is the permission.** Once a person applies an automation, it acts on its own,
  emails to clients included: that is what an automation is for. To check something by hand, turn
  on **Wait for an OK on the OK list first** for that step (emails, AI follow-ups, status changes
  and log entries have it); the step then waits on the [OK list](/crm/platform/ok-list) instead.
  Outside automations, Bloomgard AI never changes anything without your OK.
- **Try before you trust it.** **Dry run** shows which quotes match today and what each step
  would do, and changes nothing.
- **No loops.** A rule never runs twice in one chain of events, and a chain stops after three hops.
- **Every run is recorded**, step by step, under **Recent runs**.

Time-based rules (quiet, due, every morning) run once a day at 09:00 IST.

You can also describe one to Bloomgard AI ("when a quote over 5 lakh is created, ask a manager to
check the price"); it drafts it in [Studio](/crm/platform/studio) for you to apply.
