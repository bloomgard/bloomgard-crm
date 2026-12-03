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
| **WhatsApp**, **Calls** | Listed, but need your own WhatsApp Business (Meta-verified, via Gupshup or WATI) and Bland AI accounts before they can be switched on. |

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

## Accounting export

Pick a date range and **Download**: one line per item of every approved quote.
