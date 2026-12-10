---
title: Plugins
description: Webhook, Slack, an inbound API for your website, and an accounting export.
order: 30
section: Automation & teamwork
---

# Plugins

**Settings → Plugins** connects Bloomgard to the rest of your tools. Managers and admins switch
them on; everyone can see what is connected.

| Plugin | What it does |
|---|---|
| **Webhook** | Sends each chosen event as JSON to your own system: an ERP, a script, Zapier or Make. |
| **Slack** | Posts a one-line note to a channel when a quote is created or changes status. |
| **Inbound API** | Lets your website enquiry form or another system create quotes here. |
| **Accounting export** | Approved quotes, line by line, as CSV for Tally, Zoho Books or a spreadsheet. |

## Webhook

Enter an https address and pick the events. Each request carries `X-Bloomgard-Event` and
`X-Bloomgard-Signature: sha256=…`, an HMAC of the raw body with your signing secret (shown once,
then as its last four characters). **Test** sends a sample and shows the response.

## Inbound API

**Make a token** shows a private token once. Your website, shop or another system then sends each
enquiry or order to `/api/public/quotes`, and it becomes a quote here:

```bash
curl -X POST https://cma.bloomgard.co/api/public/quotes \
  -H "Authorization: Bearer YOUR_TOKEN" -H "Content-Type: application/json" \
  -d '{"client_name":"Acme Exports","client_email":"buyer@acme.com","reference":"ORDER-1042",
       "status":"Approved","tag":"blue",
       "items":[{"item_name":"Cotton Poplin","quantity":500,"rate":120,"uom":"MTR"}]}'
```

| Field | |
|---|---|
| `client_name` | Required. |
| `client_email`, `contact_person`, `phone`, `address` | The customer's details. |
| `items` | `item_code`, `item_name`, `quantity`, `rate`, `uom`. Matched to your catalogue; a `rate` you send (your website price) is kept. |
| `reference` | Your own number for it, such as the website order number. |
| `status` | One of your stages, e.g. `Approved` for a paid order. Inquiry if left out. |
| `tag` | Colour tag: orange (default), blue, red, yellow, green, purple, white, black. |
| `message` | A note, shown on the quote. |

The answer gives the new quote's number. Your [automations](/crm/platform/automations) hear about it
as a new quote that **came from: website**, so you can tag it, email the customer their quote link,
give someone a task, or post to Slack.

**Call it from your website's server**, never from code that runs in the shopper's browser: anyone
could read the token there. **Make a new token** replaces it; the old one stops working at once.

## Bloomgard for eCommerce

Connects your online shop through BeC-P, the Bloomgard e-commerce plugin. Your website talks only to
BeC-P, and BeC-P talks to the CMA with its own key. Choose what the key may do, make it, and paste it
into BeC-P.

Only an **admin** decides what the key may do. When an admin ticks the boxes, that applies at once.
When a manager makes a key or changes the boxes, the key starts with no permissions and the request
waits in **Permissions** until an admin approves it. To change permissions later, tick the boxes and
**Save permissions**: the key stays the same, so BeC-P stays connected.

| Permission | What happens |
|---|---|
| Orders | Website orders and enquiries become quotes. |
| Inventory | A **Shop inventory** datasheet shows live price and stock, and Bloomgard AI replies from it. |
| Automations | Adds five automations: email the quote after an order (with a dispatch task), shipped, cancelled, quote for an enquiry, and an AI reply to client emails. They start switched off and wait in Permissions; once approved they run on their own. |
| Stages | BeC-P hears when the stage of a website order changes. |

The key cannot read your quotes, emails, customers or other company data. The AI reply automation
answers only emails about quotes that came from the website. To check each email before it goes,
switch on **Wait for an OK in Permissions first** on that step in Automations.
People sign in to BeC-P with their CMA account. BeC-P is told each person's role and what an admin
lets them see (User Access → May see). If you already use
**Website orders: tag and confirm**, switch it off, or customers get two emails.

**Ask Bloomgard AI about your shop.** Once BeC-P is connected, ask on Home things like "brief me about
my shop customers", "what sold this month?" or "add a product: Steel mug, ₹249, 20 in stock".
Bloomgard AI reads products, orders and customers live from BeC-P. It adds or changes a product only
after you press **Confirm**, and only for managers and admins. Orders and customers are company
data: an agent sees them only if an admin allows company data for them (User Access → May see).

## Plugins from other companies

Any company can build a plugin for Bloomgard: a shop, an ERP, a delivery or payments system. You
need nothing from Bloomgard to connect one:

1. **Connect a plugin** (managers and admins) shows a key once. Paste it into the plugin.
2. The plugin tells Bloomgard what it needs: create quotes, keep a datasheet, add automations, be told
   about the quotes it made, and tools Bloomgard AI can use.
3. That arrives as **one request in Permissions**, in plain words. Only an admin can approve it.
   Nothing works before that. Once approved it works on its own: its automations run without an OK per
   email, and Bloomgard AI can use its tools. A tool that changes something there (adding a product,
   say) still shows a **Confirm** card to the person who asked.
4. If the plugin later asks for more, only the new part waits in Permissions.

On the plugin's card an admin can untick any single thing to take it back, **Try a tool** to see what
Bloomgard AI would get, make a new key, or **Disconnect** it (its automations are switched off; what it
already made stays). Building one: [Build a plugin](plugin-developers.md).

## Accounting export

Pick a date range and **Download**: one line per item of every approved quote.
