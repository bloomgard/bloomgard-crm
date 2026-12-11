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
| Daily digest | Every day at a time you choose (9 am to start), a summary for managers. |

## Describe it in words

At the top of the builder, write what you want ("when an order over ₹1,00,000 comes in from the
website, tag it red, give the owner a task to call the customer, and post it to Slack") and press
**Build it**. Bloomgard AI fills in the form with your own stages, people, datasheets and colours;
check it, change anything, then save. You can ask for the same in the Home chat.

## When

| Class | Triggers |
|---|---|
| **Quote** | a quote is created · it changes stage (from or to a stage) · it goes quiet for N days · its follow-up date arrives · a log entry is added · a team note is added |
| **Email** | a client email arrives |
| **Date & time** | every day at a time · every week on a day and time · every month on a date and time · every few hours (1 to 12) · once, on a date and time. Times are India time, to the minute. |
| **API** | an order or enquiry arrives through the [Inbound API](/crm/platform/plugins#inbound-api) · another system calls this automation |
| **Stats** | a number crosses a line, checked daily at a time you choose: open pipeline value, open quotes, quiet quotes, quotes created this week, won this month (count or value), unread emails, new leads |
| **Team** | a to-do or approval is done |
| **Manual** | only when run by hand |

**Another system calls this automation:** once saved, the automation has its own address,
`POST /api/public/automations/<its id>`, called with your Inbound API token. Fields in the JSON it
sends become placeholders by name (`{{order_no}}`), and a `qn` makes the run about that quote.

## Only if

Each condition picks a field, a comparison that suits it and a value, from lists of your own data:

| Class | Fields |
|---|---|
| **Quote** | stage · amount · client · owner · quote number · colour tag · came from (website, email, manual, lead) · reference · has the product (from your catalogue) · number of line items · quote date and follow-up date (is after / is before) · days quiet |
| **Email** | who it is from · its subject · its text |
| **Date & time** | today is (a weekday) · day of the month |
| **Quote form** | any field of your [quote form](/crm/configuration/settings), e.g. *Quote Details › Payment Terms* |

## Then

| Class | Steps |
|---|---|
| **Quote** | move it to a stage · add a log entry · set the colour tag · hand it to someone · add a team note |
| **Email** | send an email · email the client a link to the quote (their page to view, accept or ask for changes) |
| **Team** | create a task (in To-dos, or straight in Done as a record of what the automation did) · notify people in the app |
| **AI** | write a follow-up to the client · **reply to the email using company data** (pick a [datasheet](/crm/sales/master-data), or let it use whichever applies) · summarise it for the team · pick the colour tag by your rule ("red if over ₹5 lakh, green for repeat clients") · **check something** and stop if not ("the email asks for a price") · **AI does it**: any instruction in your words |
| **API** | call your webhook · post to Slack · **call any https web address** with what you choose to send |
| **Stats** | send the numbers (pipeline, open and quiet quotes, new this week, won this month, unread emails, new leads) to the managers, a person or Slack |

AI replies and follow-ups are written the way the quote's owner writes (see [How Bloomgard AI writes
for you](/crm/ai/ai-home#your-writing-style)). Text can use `{{client}}`, `{{contact}}`, `{{qn}}`,
`{{amount}}`, `{{status}}`, `{{days_quiet}}`, `{{owner}}`, `{{tag}}` and `{{reference}}`; email triggers
add `{{from}}` and `{{subject}}`.

### When no ready-made step fits: AI does it

**AI does it** takes an instruction in plain words, such as "find this week's quotes with no reply,
write each client a short follow-up in our usual tone, and give me a task with the list". Bloomgard
AI carries it out with the same tools as the Home chat (quotes, emails, company data, tasks, notes,
tags, leads), makes at most 6 changes per run, and cannot change users, settings, the quote form or
the catalogue. Turn on **Wait for an OK** to have each change approved in Permissions first.

**AI checks something** is an "only if" for things the condition fields cannot test, like what an
email is about. On a no, the steps after it are skipped.

When you describe an automation in words, Bloomgard AI uses these two for any part that the
ready-made steps don't cover, so nothing you ask for is dropped.

### Example: orders from your website

The ready-made **Website orders: tag and confirm** does this: *When a quote is created, if it came
from: website, then set the colour tag to blue, email the client a link to the quote, and notify its
owner.* Orders arrive through the [Inbound API](/crm/platform/plugins#inbound-api). You can also ask
Bloomgard AI for it in words: "when an order comes in from the website, tag it blue and send the
customer their quote link".

There is no invoice document yet: the link shows the quote. Tax invoices with their own numbering
are planned.

## Past versions

Every change to an automation's name, trigger, conditions or steps keeps the version it replaced. Click
the clock on an automation to see them, newest first, with who changed it and when, and its
**Original** at the bottom. **Restore** puts one back. What it had until then is kept too, so a restore
can itself be undone. Switching an automation on or off is not a new version. Managers and admins can
restore, as they are the ones who can edit automations. The last 25 versions are kept, and the original
always is.

## The promises

- **Applying it is the permission.** Once a person applies an automation, it acts on its own,
  emails to clients included: that is what an automation is for. To check something by hand, turn
  on **Wait for an OK in Permissions first** for that step (emails, AI follow-ups, status changes
  and log entries have it); the step then waits on the [Permissions](/crm/platform/ok-list) instead.
  Outside automations, Bloomgard AI never changes anything without your OK.
- **Try before you trust it.** **Dry run** shows which quotes match today and what each step
  would do, and changes nothing.
- **No loops.** A rule never runs twice in one chain of events, and a chain stops after three hops.
- **Every run is recorded**, step by step, under **Recent runs**.

Timed rules run at the time you set (India time) while anyone in the workspace has Bloomgard CMA open, and otherwise at the daily 9 am check. Each time slot runs once. Quiet-quote, follow-up-date and stats checks run once a day at their time.

You can also describe one to Bloomgard AI ("when a quote over 5 lakh is created, ask a manager to
check the price"); it drafts it in [Studio](/crm/platform/studio) for you to apply.
