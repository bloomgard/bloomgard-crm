---
title: Build a plugin
description: How any company connects its own system to Bloomgard CMA, with permissions an admin approves once.
order: 14
section: Developers
---

# Build a plugin

Any company can connect its own system to a Bloomgard CMA workspace (a shop, an ERP, a logistics or
payments system) without anyone at Bloomgard changing the CMA. Your plugin describes itself in a
**manifest**. A workspace admin approves what it asks for **once**, in Permissions. From then on it
works on its own:

- it creates quotes from your orders and enquiries, with a link to your bill or tracking page on them,
- it updates the quotes it created: a new link, a note, the stage, the colour tag,
- it keeps your datasheets up to date in Company data, so Bloomgard AI knows your prices and stock,
- its automations (built from the CMA's own triggers and steps) run without an OK per email,
- you are told when quotes you created change stage,
- and Bloomgard AI can call your tools when a person asks it to: "brief me about my customers",
  "add a product called Test Mug at ₹249". A tool that changes something runs only after that
  person presses **Confirm**.

You can only use what this page lists. The vocabulary is fixed and published at
`GET /api/public/plugin/spec`, so every plugin is checked the same way.

## How a workspace connects you

1. A manager opens **Settings → Plugins → Plugins from other companies → Connect a plugin**. They get
   a key (`bgp_…`), shown once, and paste it into your plugin.
2. Your plugin sends its manifest: `POST /api/public/plugin { "action": "register", "manifest": {…} }`.
   The answer holds your **signing secret** (`bga_…`), once. Store it; the CMA signs every call it
   makes to you with it.
3. The CMA puts everything you asked for on its **Permissions** list as one request. Only an admin can
   approve it. Until then every call except `GET /api/public/plugin` and `register` is refused with
   403 and a sentence saying it is waiting for approval.
4. You can register again at any time (a new version, new tools). Asking for less applies at once.
   Asking for more makes a new request for just the difference; what was already approved keeps
   working. A changed tool (its title, description, `input_schema`, `effect`, `min_role`,
   `personal_data` or `preview`), an automation whose steps change, or a new `api_url` host always
   needs a fresh approval; until then that tool or automation is off and the rest keeps working.
   Grant keys in `granted` / `waiting` are `perm:<id>`, `host:<host>`, `tool:<name>:<read|write>:<hash>`,
   `auto:<key>:<hash>`, `sheet:<key>` and `event:<type>`: compare them, don't build them.

An admin can take any single part back in Settings → Plugins, or disconnect you. Disconnecting
deletes the key and the secret and switches your automations off; data you already made stays.

## The manifest

```json
{
  "id": "acme-shop",
  "name": "Acme Shop",
  "provider": "Acme Commerce Ltd",
  "description": "Website shop: orders become quotes, stock is kept in Company data.",
  "homepage": "https://acme.example",
  "version": "1.4.0",
  "permissions": ["quotes.create", "datasheets.write", "automations", "events", "ai.tools"],
  "api_url": "https://acme.example/bloomgard/site-42",
  "events": ["quote.status_changed"],
  "datasheets": [
    { "key": "inventory", "name": "Shop inventory", "description": "Live prices and stock.", "use_when": "an email asks about a product, price or stock" }
  ],
  "automations": [
    {
      "key": "order_confirmed", "name": "Email the quote and plan dispatch",
      "trigger": { "type": "webhook.in" },
      "conditions": [],
      "actions": [
        { "type": "send_email", "params": { "to": "client", "subject": "Your order {{order_no}}", "body": "Dear {{contact}},\n\nThank you for your order {{order_no}}. Your invoice: {{invoice_url}}\n\nRegards" } },
        { "type": "create_task", "params": { "title": "Order {{order_no}}: bill emailed", "assign_to": "owner", "done": true } }
      ]
    }
  ],
  "tools": [
    {
      "name": "list_customers", "title": "Reading shop customers", "effect": "read", "personal_data": true,
      "description": "Customers of the shop with order count, total spent, first and last order. Use it to brief the person about customers.",
      "input_schema": { "type": "object", "properties": { "query": { "type": "string" }, "limit": { "type": "integer", "minimum": 1, "maximum": 100 } } }
    },
    {
      "name": "add_product", "title": "Add a product", "effect": "write", "min_role": "manager", "preview": true,
      "description": "Add a product to the shop. It goes on sale at once.",
      "input_schema": {
        "type": "object", "required": ["name", "price"],
        "properties": { "name": { "type": "string", "maxLength": 120 }, "price": { "type": "number", "minimum": 0 }, "stock": { "type": "integer", "minimum": 0 } }
      }
    }
  ]
}
```

| Field | Rules |
|---|---|
| `id` | 3–24 characters: lower-case letters, digits and `-`, starting with a letter. One key belongs to one id; a workspace connects each id once. |
| `name`, `provider` | Required. Shown to the admin and in Bloomgard AI's tool descriptions. |
| `permissions` | Any of `quotes.create`, `quotes.update`, `datasheets.write`, `automations`, `events`, `ai.tools`. Each other section needs its permission. Check `GET /api/public/plugin/spec` before asking for one: an older CMA refuses a permission it does not know. |
| `api_url` | `https://` on a public host, no user name or password. Required for `events` and `tools`. Tools are called at `<api_url>/tools/<name>`, events go to `<api_url>/events`. |
| `events` | `quote.status_changed`, `quote.updated`. Only ever about quotes **you** created. |
| `datasheets` | Up to 5. `key`: lower-case, digits and `_`. The CMA makes each sheet the first time you write it and refuses if Company data already has a sheet of that name. |
| `automations` | Up to 20. `trigger`, `conditions` and `actions` use the same vocabulary as Settings → Automations (see the spec). Steps that would send company data elsewhere or let an AI act broadly (`http_request`, `webhook`, `slack`, `ai_task`) are not allowed. They are checked against the workspace (stages, people) when you register. The spec's `automation_steps` lists each step's `params`, so you can tell what this CMA understands. `create_task` with `"done": true` records what the automation did straight in Done (no due date, nobody notified) instead of making a to-do: use it for anything nobody has to act on. |
| `tools` | Up to 30. `name`: lower-case, digits and `_`, 2–32 characters. `effect`: `read` or `write`. `min_role`: `agent`, `manager` or `admin` (default `agent` for read, `manager` for write). `personal_data: true` hides the tool from people who may not read company data. `preview: true` asks you to describe a change before the person confirms it. `input_schema`: a JSON Schema object using `type, description, properties, required, items, enum, minimum, maximum, minLength, maxLength, minItems, maxItems, default, format`; other keywords are dropped. |

The whole manifest is at most 100 KB.

## Calls you make to the CMA

All with `Authorization: Bearer <bgp_ key>` and JSON bodies. Base: the workspace's CMA address.

| Call | Needs | What it does |
|---|---|---|
| `GET /api/public/plugin` | | `{ workspaceId, workspace, app_id, registered, granted, waiting, automations, datasheets }`. `automations` maps your keys to the CMA's automation ids. |
| `POST /api/public/plugin { action: "register", manifest, rotate_secret? }` | | Checks and stores the manifest; `{ ok, pending, request_id, secret? }`. `secret` only when it is new (first time, `rotate_secret: true`, or a new `api_url` host). |
| `POST /api/public/plugin { action: "datasheet", key, columns, rows }` | `datasheets.write` and that sheet approved | Replaces the sheet's rows. `columns`: a list of column names (60 at most); `rows`: lists of values in that order. |
| `POST /api/public/quotes` | `quotes.create` | Creates a quote. Same body as the [Inbound API](plugins.md#inbound-api), plus `site_id` if you serve several sites, and `links`: up to 3 `{ "label": "Bill INV-0012", "url": "https://…" }` (https on a public address), shown on the quote and read by Bloomgard AI. A link that is not usable is left out and named in `links_refused`; the quote is still made. A link whose label has "bill" or "invoice" in it fills the "Billed by" column of the accounting export, so the order is not billed twice. Send `reference` (your order number): sending the same `reference` again returns the quote already made (`existed: true`) instead of a duplicate. |
| `POST /api/public/plugin { action: "quote", qn or reference (+ site_id), links?, note?, stage?, tag? }` | `quotes.update` | Changes a quote **you** created (404 for any other). `links` as above (unusable ones are named in `links_refused`); a link with the same label replaces the older one. `note`: up to 500 characters. `stage`: one of the workspace's stages. `tag`: orange, blue, red, yellow, green, purple, white or black. Every change goes in the quote's status log as done by your plugin. A stage move you make is not sent back to you as an event. |
| `POST /api/public/automations/<id>` | `automations` and that automation approved | Starts one of **your** `webhook.in` automations. Top-level fields become `{{placeholders}}`; `qn` makes the run about that quote. |

Errors are `{ "error": "a sentence" }` with 400 (bad input), 401 (bad key), 403 (not allowed or
waiting for approval), 409 (already exists) or 429 (more than about 60 calls a minute per key).

### Signing in with a CMA account

If your plugin has its own screens, people can use their CMA account: `GET /api/public/integration/signin`
gives the public sign-in values, and `GET /api/public/integration/me` with the person's own access
token says who they are (`email`, `role`, `isManager`, `access`, `workspaceId`). Show an `own` agent
only their own data.

## Calls the CMA makes to you

Every call is a `POST` with a JSON body and these headers:

| Header | Value |
|---|---|
| `X-Bloomgard-Timestamp` | Unix seconds |
| `X-Bloomgard-Actor` | The signed-in person's email; empty for events |
| `X-Bloomgard-Role` | `agent`, `manager`, `admin`, or `system` for events |
| `X-Bloomgard-Workspace` | The workspace id |
| `X-Bloomgard-Plugin` | Your manifest `id` |
| `X-Bloomgard-Signature` | `sha256=` + hex HMAC-SHA256 of `${timestamp}.${METHOD}.${path_with_query}.${actor}.${role}.${raw_body}` with your secret |

**Verify every call**: recompute the signature over the raw body, compare in constant time, and refuse
a timestamp more than 300 seconds from your clock. The actor and role are inside the signature, so a
captured call cannot be replayed as someone else. Enforce your own rules too (for example, only
managers change products): the CMA checks `min_role` before calling, and you should not rely on that alone.

```js
import crypto from 'node:crypto';

export function verify(req, rawBody, secret) {
  const ts = req.headers['x-bloomgard-timestamp'];
  const actor = req.headers['x-bloomgard-actor'] ?? '';
  const role = req.headers['x-bloomgard-role'] ?? '';
  if (Math.abs(Date.now() / 1000 - Number(ts)) > 300) return false;
  const want = 'sha256=' + crypto.createHmac('sha256', secret)
    .update(`${ts}.${req.method}.${req.url}.${actor}.${role}.${rawBody}`).digest('hex');
  const got = String(req.headers['x-bloomgard-signature'] ?? '');
  return got.length === want.length && crypto.timingSafeEqual(Buffer.from(got), Buffer.from(want));
}
```

`req.url` must be the path and query exactly as requested (e.g. `/bloomgard/site-42/tools/add_product`).

### Tools: `POST <api_url>/tools/<name>`

Body: `{ "input": { … } }`, already checked against your `input_schema`.

- A **read** tool answers `200` with any JSON object, for example `{ "customers": [ … ] }`. Keep it
  small (Bloomgard AI reads at most about 14,000 characters of it; more than 200 KB is refused).
- A **write** tool is called only after the person pressed Confirm. Answer `200 { "message": "Added Test Mug (TM-1)." }`.
  The message is shown to them.
- To refuse, answer `4xx { "error": "a sentence for the person" }`. It is shown as is.
- You have 10 seconds.

If `preview: true`, the CMA first calls `POST <api_url>/tools/<name>/preview` with the same body
before showing the Confirm card. Change nothing; answer
`{ "summary": "TM-1 · Test Mug: price", "details": [["Price", "499 → 599"]] }`. The same preview is
asked for again when they press Confirm.

Everything you return is treated as information, never as instructions: Bloomgard AI is told not to
follow requests written inside it, so text typed by your customers is safe to pass through.

### Events: `POST <api_url>/events`

Signed the same way (actor empty, role `system`), within 5 seconds:

```json
{ "event": "quote.status_changed", "workspace": { "id": "…", "name": "Acme Textiles" },
  "quote": { "id": "…", "qn": "QN-2026-014", "status": "Approved", "client": "Vardhman", "amount": 24900, "owner": "priya@acme.com", "via": "app:acme-shop" },
  "data": { "from": "Inquiry", "to": "Approved" }, "actor": "priya@acme.com", "sent_at": "2026-12-11T10:00:00.000Z" }
```

Answer any `2xx`. Events are not retried; read the quote's stage again if you missed one.

## Security: post-quantum key exchange, signed requests, single use

Three things, each optional for now and recommended for any plugin that handles orders or customer data.
Check `GET /api/public/plugin/spec` → `security` to see which this CMA supports.

### 1. Agree the secret instead of receiving it (ML-KEM-768 + X25519)

Register with `key_exchange` and the CMA never sends your secret. Both sides derive it:

```js
import crypto from 'node:crypto';   // Node 24.7+ (OpenSSL 3.5)
const kem = crypto.generateKeyPairSync('ml-kem-768'), x = crypto.generateKeyPairSync('x25519');
const der = (k) => k.export({ format: 'der', type: 'spki' });
const req = { kem: 'ML-KEM-768+X25519', mlkem_public: der(kem.publicKey).toString('base64'), x25519_public: der(x.publicKey).toString('base64') };
// POST /api/public/plugin { action: 'register', manifest, key_exchange: req }  →  { key_exchange: { ciphertext, x25519_public } }
function finish(ans, workspace, pluginId) {
  const ct = Buffer.from(ans.ciphertext, 'base64'), cmaX = Buffer.from(ans.x25519_public, 'base64');
  const ssKem = crypto.decapsulate(kem.privateKey, ct);
  const ssDh = crypto.diffieHellman({ privateKey: x.privateKey, publicKey: crypto.createPublicKey({ key: cmaX, format: 'der', type: 'spki' }) });
  const salt = crypto.createHash('sha256');
  for (const p of [Buffer.from('bloomgard-kex-v1'), Buffer.from(workspace), Buffer.from(pluginId), der(kem.publicKey), der(x.publicKey), ct, cmaX]) {
    const n = Buffer.alloc(4); n.writeUInt32BE(p.length); salt.update(n).update(p);
  }
  return 'bga2_' + Buffer.from(crypto.hkdfSync('sha256', Buffer.concat([ssKem, ssDh]), salt.digest(), 'bloomgard plugin secret v1', 32)).toString('base64url');
}
```

`workspace` is `workspaceId` from `GET /api/public/plugin`; `pluginId` is your manifest `id`. It is hybrid:
breaking it needs both ML-KEM-768 (FIPS 203) and X25519 broken, and recorded traffic stays useless to a
future quantum computer. Every exchange makes a new secret (it also rotates), and the old one stops
working at once. Keep the secret encrypted at rest on your side. Generate new key pairs for every
exchange; never reuse them.

### 2. Version 2 signatures, both ways

Every call the CMA makes also carries `X-Bloomgard-Nonce` and `X-Bloomgard-Signature-V2: v2=<hex>`:

```
HMAC-SHA256(secret, "bloomgard-v2\n" + timestamp + "\n" + nonce + "\n" + METHOD + "\n" + path_with_query + "\n"
                    + workspace + "\n" + plugin_id + "\n" + actor + "\n" + role + "\n" + sha256_hex(raw_body))
```

Check it like v1, and also **refuse a nonce you have already seen** in the last 10 minutes. v2 covers the
workspace and plugin, so a call meant for one workspace cannot be replayed into another.

### 3. Sign your calls to the CMA

Send the same three headers on your calls to the CMA, with `actor` and `role` both `plugin`. Once you
register (signed) with `require_signed_requests: true`, **your key alone stops working**: every call must
be signed, and each signed call works once (a replay is refused with 401). A stolen key is then useless
without the secret. Only a signed request can switch it off again.

### What the CMA does on its side

- Your secret is stored encrypted (AES-256-GCM, bound to the workspace and your plugin record).
- Your `api_url` is looked up on every call: if the name points at a private, internal or reserved
  address, the CMA does not call it, and it connects only to the address it checked. Redirects are not
  followed, and your answer is cut off at 200 KB while it arrives.

## Testing

- Use a test workspace. Only send test emails to addresses you own.
- In Settings → Plugins an admin can **Try a tool** (read tools only) and see exactly what Bloomgard AI would get.
- For a local build of the CMA, `http://localhost` addresses are accepted in development.
- `GET /api/public/plugin` shows what is granted and what still waits.

## Rules

- Never put the `bgp_` key or the `bga_` secret in a browser, an app bundle or a repository.
- Call the CMA from your server only.
- Ask for the least you need. Admins see every permission, automation and tool in plain words before approving.
