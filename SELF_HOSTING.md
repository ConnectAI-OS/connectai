# Self-hosting ConnectAI

> **Nothing phones home for your data; your brain stays in your vault.** Self-host
> ConnectAI on infrastructure you control: connect your tools with credentials that
> live in your own cloud tenant or your own vault, query on your own inference, and
> keep every byte of raw data inside your perimeter.

The complete guide to standing up ConnectAI on infrastructure you control. From a
clean checkout to a healthy, queryable instance through the operator console: one
command to boot, with no external accounts required to log in. Connecting your data
sources is sovereign by default (paste a read-scoped token, or point at a service
account / tenant app in your own cloud, with no OAuth app to register); changing
pinned config later does involve editing `deploy/selfhost/.env` and restarting. See
[Connecting data sources](#connecting-data-sources),
[Environment reference](#environment-reference), and
[Upgrades and day-2 operations](#upgrades-and-day-2-operations).

> Production use requires a commercial license (see [Licensing](./README.md#licensing)).
> This guide is the operator runbook; the strategy and data model live in
> [`planning/`](./planning/).

> **New: the in-app docs front door.** The fastest setup path is the one-command
> installer (`npx @connectai/selfhost run`), and the in-product `/docs` surface
> (Introduction, Quickstart, Self-hosting, Connect your agent) is the curated entry
> point for it. This file remains the **exhaustive operator reference** that the
> `/docs` Self-hosting page summarizes and links back to.

---

## What you get

A self-host instance runs the same brain as the managed cloud, behind a dedicated
**operator console** (not the cloud marketing SPA):

- First-party **local auth** (no Firebase, no external IdP): you set the admin
  password in the setup wizard.
- A guided **first-run wizard**: admin login, inference choice, model pull, connect.
- A live **health dashboard** (database, vault, inference, per-connector).
- An **Ask** query bar that answers on your own inference and never calls
  ConnectAI's hosted inference (structurally forbidden in self-host mode).
- A bundled **Infisical vault** holding credential and session plaintext, and a
  bundled **Ollama** for offline inference.

---

## Prerequisites

- **Docker** with the Compose plugin (`docker compose version` >= v2).
- **`bash`, `curl`, `openssl`, `python3`** on PATH (the boot script uses them to
  generate secrets and provision the vault).
- **Disk + RAM headroom.** The default profile runs Postgres, Infisical (plus its
  own Postgres + Redis), the API, the loop worker, the console, and Ollama. Budget
  roughly 6 to 8 GB RAM just to boot, and 8 GB+ free disk for the Ollama models.
  Ollama models are multi-GB: a small chat model plus the embedding model is several
  GB of disk and the first pull takes minutes (see [Inference](#inference)).
- **Inference horsepower (for real agent workloads).** The bundled Ollama runs the
  chat model on **CPU** by default, which is fine for evaluation but slow once agents
  query the brain in earnest. For production-grade latency, either run on a host with
  a supported **GPU** (Ollama uses it automatically when present) or, simpler, bring
  your own hosted inference (BYO, set `COBRAIN_INFERENCE_PROVIDER=byo`) and drop
  Ollama entirely to run much lighter.

---

## One-command boot (the headline)

From a clean checkout:

```bash
make selfhost
```

(or, equivalently, `bash scripts/selfhost/up.sh`)

This single command:

1. Creates `deploy/selfhost/.env` from the example and generates the random
   secrets (`INFISICAL_ENCRYPTION_KEY`, `INFISICAL_AUTH_SECRET`,
   `OAUTH_STATE_SECRET`) so the stack boots unattended.
2. Brings up the Infisical vault and waits for it to be healthy.
3. Provisions an Infisical machine identity
   (`scripts/selfhost/provision-infisical.sh`, idempotent).
4. Brings up the full stack and waits for the API `/health` and the console.
5. Prints the next step: open the console and copy the one-time setup token.

When it finishes, open the console and run the wizard:

```
Console:  http://localhost:5273
API:      http://localhost:4000/health
```

Get the one-time setup token (printed by the API at boot):

```bash
make selfhost-token
# or, the raw form:
docker compose --env-file deploy/selfhost/.env -f docker-compose.selfhost.yml \
  logs api | grep -i 'setup token'
```

Then open `http://localhost:5273`, which routes you straight into the first-run
wizard because the instance is unconfigured.

### The manual path (same steps, explicit)

If you prefer to drive it yourself (or to debug a step), the one command above is
exactly these four, with the same `--env-file` flag:

```bash
cp deploy/selfhost/.env.example deploy/selfhost/.env   # then edit / fill secrets
docker compose --env-file deploy/selfhost/.env -f docker-compose.selfhost.yml up -d infisical
./scripts/selfhost/provision-infisical.sh              # writes INFISICAL_* to the .env
docker compose --env-file deploy/selfhost/.env -f docker-compose.selfhost.yml up -d
```

> The `--env-file deploy/selfhost/.env` flag matters: Compose reads that file for
> `${VAR}` interpolation (the Infisical `ENCRYPTION_KEY` / `AUTH_SECRET`). A
> service's `env_file:` only injects vars INTO that container; it does not feed
> Compose's own `${VAR}` substitution. Without the flag, Infisical boots with a
> blank key and crash-loops.

---

## Deploying beyond localhost

The one-command boot defaults every origin to `localhost` for a same-box eval. The
moment you serve the instance from a real host or domain, you MUST set three URLs
together, because one of them is baked into the console at BUILD time:

| Variable | Set it to | Why |
|----------|-----------|-----|
| `VITE_API_BASE_URL` | your public **API** origin (e.g. `https://api.example.com`) | Baked into the console bundle. Every visitor's browser calls the API here. If it stays `localhost`, the console loads but every request hits the visitor's OWN machine and fails. This is the single most common self-host mistake. |
| `PUBLIC_BASE_URL` | your public **API** origin | The API's own public URL: the OAuth redirect base and the `__session` cookie `Secure` decision derive from it. |
| `WEB_ORIGIN` | your public **console** origin (e.g. `https://console.example.com`) | The API trusts this for CORS and the post-connect redirect. It must byte-match the browser Origin (scheme + host + port, no path, no trailing slash). |

Set them in `deploy/selfhost/.env`, then re-run `make selfhost`. The console image
is rebuilt every boot, so the new `VITE_API_BASE_URL` is baked in automatically;
`make selfhost` also prints an origin-posture check and WARNS if, for example,
`PUBLIC_BASE_URL` is remote while `VITE_API_BASE_URL` is still `localhost`.

**TLS.** Use `https` for all three (terminate TLS at your reverse proxy). A
`Secure` `__session` cookie (set automatically when `PUBLIC_BASE_URL` is https) is
not sent over http, and an https console cannot call an http API (mixed content).
If you terminate TLS upstream and the app sees http, set `COOKIE_SECURE=true`
explicitly so the cookie is still marked `Secure`.

**Same-site cookie caveat.** The `__session` cookie is `SameSite=Lax`. If you put
the console and the API on different **registrable domains** (e.g. `console.acme.io`
calling `api.other-domain.com`), the browser will not send the cookie on the
console's `POST` requests and authed actions will fail. Keep the console and API on
the same registrable domain (subdomains like `console.example.com` /
`api.example.com` are fine), or front both behind one origin.

---

## Environment reference

`deploy/selfhost/.env` (created from `deploy/selfhost/.env.example`). The one-command
boot fills the secrets for you; these are the values that matter:

| Variable | What it is | Default / note |
|----------|-----------|----------------|
| `PUBLIC_BASE_URL` | Public URL the API is reached at. This is the **OAuth redirect base** (the connector redirect URLs are built from it). | `http://localhost:4000` for local eval; your https API origin in production. |
| `WEB_ORIGIN` | The console origin the API trusts for **CORS** and the post-connect redirect. Must byte-match the browser Origin (scheme + host + port), no path, no trailing slash. | `http://localhost:5273` (the console, not the cloud SPA). |
| `VITE_API_BASE_URL` | Baked into the **console bundle at build time** (the browser calls the API here). | `http://localhost:4000`. Change it and rebuild the console image if the API moves. |
| `AUTH_MODE` | `local` (first-party password, the self-host default), `oidc` (your own IdP), or `firebase` (cloud only). | `local`. Pinned in the compose `environment:` for api + loop-svc so it cannot be unset by editing the `.env`. |
| `COBRAIN_DEPLOYMENT_MODE` | `selfhost` ARMS the fail-closed inference guard. | `selfhost`. Pinned in the compose `environment:`. |
| `COBRAIN_INFERENCE_PROVIDER` | `ollama` (bundled, offline) or `byo` (your own hosted endpoint). **Env-pinned**: change it here and restart, not in the console (the console Settings page shows it read-only). | `ollama`. |
| `OLLAMA_BASE_URL` / `OLLAMA_MODEL` | The bundled Ollama endpoint + chat model. The default is right-sized to fit a modest (~8 GB) box alongside the embedder; a larger model composes better but needs more RAM or it OOMs (see [Inference](#inference), CON-94). | `http://ollama:11434` / `qwen2.5:1.5b`. |
| `OLLAMA_EMBED_MODEL` | The bundled Ollama **embedding** model. MUST emit **1024-dim** vectors (the pinned brain dimension), or embeds fail closed. | `mxbai-embed-large` (1024-dim). |
| `BYO_INFERENCE_BASE_URL` / `BYO_INFERENCE_API_KEY` / `BYO_CHAT_MODEL` / `BYO_EMBED_MODEL` | Your own OpenAI-compatible endpoint, used when `COBRAIN_INFERENCE_PROVIDER=byo`. The embed model MUST emit 1024-dim vectors. | unset. |
| `COBRAIN_LICENSE_TRUST_BUNDLE` | The pinned issuer **public-key** trust bundle for offline license verification, as a `{ "<kid>": "<base64url ed25519 pubkey>" }` JSON object. Baked into the official release image; only override to import a rotated trust bundle out of band. Public keys only (no secret); the signing private key never leaves ConnectAI's offline issuer. Empty/unset is **fail-closed**: the instance trusts no license and runs UNLICENSED (reads work, new connections/ingest paused) until a license is imported. | Set in the official image. |
| `INFISICAL_ENCRYPTION_KEY` / `INFISICAL_AUTH_SECRET` | Secrets the bundled Infisical container needs. | Generated by the boot script. |
| `INFISICAL_CLIENT_ID` / `INFISICAL_CLIENT_SECRET` / `INFISICAL_PROJECT_ID` | The machine identity the API uses to read the vault. | Filled by `provision-infisical.sh`. |
| `POSTGRES_PASSWORD` / `DATABASE_URL` | The brain Postgres credentials. | Example default. **Change for anything but local eval.** |
| Per-connector OAuth client creds (e.g. `GOOGLE_OAUTH_CLIENT_ID`, `INTERCOM_CLIENT_ID`, ...) + `OAUTH_STATE_SECRET` | **Option A escape hatch only.** OAuth app credentials, read server-side at boot, for operators who bring their own OAuth app instead of the sovereign / paste-a-token default. The names are **not** uniform (`GOOGLE_OAUTH_CLIENT_ID` has an `_OAUTH_` infix; the rest use `<PROVIDER>_CLIENT_ID`). | Leave unset for the sovereign default. Fill only the providers you connect via OAuth app (required for Attio + QuickBooks Online); exact names in [Connecting data sources](#connecting-data-sources). `OAUTH_STATE_SECRET` is generated by the boot script and only used on the OAuth-app path. |

> **What is editable where (day-2).** Most config is **env-pinned**: the inference
> provider (`COBRAIN_INFERENCE_PROVIDER`), the OAuth client ID/secret per connector,
> the auth mode, and the public base URL live in `deploy/selfhost/.env` and change
> only by editing that file and restarting (re-run `make selfhost`). The console's
> **Settings** page shows these **read-only** and says so. The **one** value that is
> genuinely runtime-editable in the console (no file edit, no restart) is the
> **admin password** (`POST /auth/local/password`). Connecting data sources is also a
> runtime action, not a `.env` edit: the sovereign (model 1) and paste-a-token
> (model 2) flows take a credential at request time over the API, and the key/token
> connectors (Granola, GitHub, Discord) are pasted in the console's Connections page.
> Only the **Option A escape hatch** (bring your own OAuth app) needs OAuth client
> creds in `.env`. So: admin password + most connections = runtime; OAuth-app client
> creds + inference provider = `.env` + restart.

---

## First-run wizard walkthrough

The console routes you into the wizard while the instance is unconfigured.

1. **Get the setup token.** Run `make selfhost-token` (or
   `docker compose ... logs api | grep -i 'setup token'`). It is never exposed
   over the network: copying it from the logs proves you control the host. No
   token, no bootstrap, even on first boot.
2. **Welcome.** A short overview of the four steps.
3. **Administrator.** Paste the setup token and set the admin email + password.
   The password is hashed with argon2id; the session signing key lives in the
   vault, never on disk. This creates the first (and only bootstrap-created)
   operator. The bootstrap surface then self-disables permanently (it returns
   `410 Gone` once an operator exists, and deleting any flag does not re-open it).
4. **Inference.** Choose bundled Ollama (default) or your own hosted endpoint
   (BYO). For Ollama, the wizard pulls the model and shows progress; the Ask bar
   stays gated until the model is ready (a multi-GB pull, see below).
5. **Done.** You land in the operator console: health, connections, Ask.

You are now logged in with local auth, having created zero external accounts.

---

## Connecting data sources

> **Sovereign by default: nothing phones home for your data; your brain stays in
> your vault.** You connect your tools with credentials that live in your own cloud
> tenant or your own vault. ConnectAI ships no shared OAuth app you depend on, and in
> self-host mode the inference guard forbids any hosted ConnectAI path for your data.
> Registering your own OAuth app per provider is now an optional escape hatch, not
> the default.

There are four ways to connect a source. Pick the simplest one your provider
supports:

| # | Model | What you provide | Providers | OAuth app? |
|---|-------|------------------|-----------|------------|
| 1 | **Sovereign tenant credential** (Option E) | A service account / tenant app **in your own cloud**, admin-consented read-only | Google Workspace (Gmail + Calendar), Microsoft 365 | **No** |
| 2 | **Paste a token** (Option D) | A read-scoped API token/key you mint in the provider | Slack, Notion, Linear, Stripe, Intercom, Calendly, HubSpot, Jira, Zoom | **No** |
| 3 | **Paste a key / installation** | A key or bot/installation credential, pasted in the console | Granola, GitHub, Discord | **No** |
| 4 | **Bring your own OAuth app** (Option A, escape hatch) | Your own registered OAuth app's client ID + secret (env) | Any OAuth provider above, plus Attio and QuickBooks Online | **Yes** |

Models 1 and 2 are the sovereign default: you connect a whole Google / Microsoft
org, or a token provider, **without registering any OAuth app**. Model 4 stays
available for operators who prefer a classic OAuth app, and is the **only** path for
Attio and QuickBooks Online (no sovereign or token path for those yet).

You can also connect **Paperclip itself** (your own ConnectAI control plane) as an
internal source, a paste-a-token connector with a base-URL twist: see
[Connect Paperclip](#connect-paperclip-your-own-control-plane-as-a-source).

> **Connect from the console or the API.** The operator console's **Connections** page
> supports all four models: each provider's **Add** panel has a method switcher (OAuth,
> Paste a token, Service account, Tenant app, or the key/installation pastes), so a
> non-developer admin can connect a source with no `.env` edit and no OAuth app. The
> console is the interactive path; the same flows are also available directly on the
> **API** (shown below) for headless or scripted setup.

### Connecting over the API (headless / scripted setup)

The console covers the interactive path; this section is for scripting the connect
step. The connect routes are session-scoped. In the default `local` auth mode the
signed `__session` cookie IS the credential, and a mutating call must also carry an
`Origin` header in your `WEB_ORIGIN` allowlist (the standard CSRF defense). So a raw
call needs two things from your logged-in console session:

1. Log into the console, open your browser dev tools, and copy the `__session`
   cookie value.
2. Send it with an `Origin` header that byte-matches `WEB_ORIGIN` (default
   `http://localhost:5273`). The examples below assume:

```bash
SESSION="paste-your-__session-cookie-value"
API="http://localhost:4000"        # PUBLIC_BASE_URL
ORIGIN="http://localhost:5273"     # WEB_ORIGIN (must byte-match)
```

A call with no `Origin` header is rejected in local mode (a non-browser client is
told to send a Bearer, which local mode does not issue). Add the `Origin` header and
you are set.

### Model 1: sovereign tenant credential (Google + Microsoft, no OAuth app)

The marquee enterprise unlock: connect a whole org with **zero per-user OAuth** and
**zero ConnectAI-owned OAuth app**. The credential lives entirely in your own cloud
tenant. Always grant **read-only** scopes (`database.md` section 7 least-scope rule).

In the console, open **Connections**, pick Gmail/Calendar or Microsoft 365, and switch
the Add panel to **Service account** (Google) or **Tenant app** (Microsoft). The
provider-side setup below is the same whether you finish in the console or script it
over the API.

**Google Workspace (service account + domain-wide delegation).**

1. In **your own** GCP project, create a **service account** and download its JSON
   key.
2. In the Google **Admin console** (Security > API controls > Domain-wide
   delegation), authorize that service account's client ID for **exactly** these
   read scopes and no others:
   - `https://www.googleapis.com/auth/gmail.readonly`
   - `https://www.googleapis.com/auth/calendar.readonly`
3. Connect. One call connects Gmail + Calendar; only the connectors whose scope you
   granted are provisioned:

```bash
curl -s -X POST "$API/connections/sovereign/google" \
  -H "Origin: $ORIGIN" -H "Content-Type: application/json" \
  --cookie "__session=$SESSION" \
  -d '{
    "serviceAccountKey": {
      "type": "service_account",
      "client_email": "svc@your-project.iam.gserviceaccount.com",
      "private_key": "-----BEGIN PRIVATE KEY-----\n...\n-----END PRIVATE KEY-----\n"
    },
    "subjects": ["ceo@your-domain.com", "ops@your-domain.com"]
  }'
# -> { "ok": true, "data": { "provider": "GMAIL,GOOGLE_CALENDAR", "status": "READY", "accountsCreated": 2, ... } }
```

`subjects` is the list of mailboxes to ingest (one connection account per mailbox).
`scopes` is optional and defaults to the two read scopes above. The server mints an
impersonated token and does one read **before** storing anything, so a missing DWD
grant fails at connect time with an actionable error, not at first sync.

**Microsoft 365 (tenant app registration + admin consent, app-only).**

1. In **your own** Entra tenant, register an app and add a client secret (or
   certificate).
2. Grant it admin-consented **application** permissions, read-only only: `Mail.Read`,
   `Calendars.Read`, and `User.Read.All` (add `Files.Read.All` / `Sites.Read.All` /
   `ChannelMessage.Read.All` only if you ingest those). Do not grant any `.ReadWrite`
   or `Directory.ReadWrite`.
3. (Optional) enumerate the tenant's users to pick which to ingest:

```bash
curl -s -X POST "$API/connections/sovereign/microsoft/users" \
  -H "Origin: $ORIGIN" -H "Content-Type: application/json" \
  --cookie "__session=$SESSION" \
  -d '{ "tenantId": "<entra-tenant-id>", "clientId": "<app-client-id>", "clientSecret": "<secret>" }'
# -> { "ok": true, "data": { "users": [ { "id": "...", "email": "...", "displayName": "..." } ] } }
```

4. Connect the selected users:

```bash
curl -s -X POST "$API/connections/sovereign/microsoft" \
  -H "Origin: $ORIGIN" -H "Content-Type: application/json" \
  --cookie "__session=$SESSION" \
  -d '{ "tenantId": "<entra-tenant-id>", "clientId": "<app-client-id>", "clientSecret": "<secret>", "userIds": ["alice@your-domain.com", "bob@your-domain.com"] }'
# -> { "ok": true, "data": { "provider": "MICROSOFT_365", "status": "READY", "accountsCreated": 2, ... } }
```

The token URL is pinned to YOUR tenant id (never `/common`), so the credential cannot
reach another tenant. Minted access tokens are short-lived (~1h) and never persisted;
only the long-lived SA key / client secret is stored, and only in the vault. Rotate
the SA key / client secret on a schedule (90 days recommended) and immediately on
suspected compromise; deleting it in your cloud instantly cuts off every minted token
across all mailboxes. Full operator guidance (least-scope, rotation, revocation):
[`SOVEREIGN.md`](./packages/connections/src/oauth/SOVEREIGN.md).

### Model 2: paste a token (no OAuth app)

For Slack, Notion, Linear, Stripe, Intercom, Calendly, HubSpot, Jira, and Zoom you can
paste a read-scoped token you mint in the provider, instead of registering an OAuth
app. In the console, pick the provider and switch the Add panel to **Paste a token**.
Scripted, it is one endpoint discriminated by `provider`. Either way the server
validates the token live (a real API call) before vaulting it, so a bad token fails
immediately.

Single-token providers (`slack`, `notion`, `linear`, `stripe`, `intercom`,
`calendly`, `hubspot`) take a `token` field:

```bash
curl -s -X POST "$API/connections/token" \
  -H "Origin: $ORIGIN" -H "Content-Type: application/json" \
  --cookie "__session=$SESSION" \
  -d '{ "provider": "slack", "token": "xoxb-your-bot-token" }'
# -> { "ok": true, "data": { "provider": "SLACK", "status": "READY", ... } }
```

Where to mint each token (read scopes only):

| Provider | Paste | Where to mint |
|----------|-------|---------------|
| `slack` | Bot (`xoxb-`) or User (`xoxp-`) OAuth token | Create a Slack app, install it to your workspace |
| `notion` | Internal Integration Token | notion.so/my-integrations (share pages with it) |
| `linear` | Personal API key | Linear > Settings > Security & access > Personal API keys |
| `stripe` | Restricted key (`rk_live_` / `rk_test_`), read access | Stripe > Developers > API keys |
| `intercom` | Access Token | Intercom Developer Hub app > Configure > Authentication |
| `calendly` | Personal access token | Calendly > Integrations > API & webhooks |
| `hubspot` | Private app token (`pat-`), CRM read scopes | HubSpot > Settings > Integrations > Private Apps |

Multi-field providers take a `credentials` object instead of `token`:

```bash
# Jira (credentials: email, apiToken, siteUrl)
curl -s -X POST "$API/connections/token" \
  -H "Origin: $ORIGIN" -H "Content-Type: application/json" --cookie "__session=$SESSION" \
  -d '{ "provider": "jira", "credentials": { "email": "you@your-team.com", "apiToken": "<token>", "siteUrl": "https://your-team.atlassian.net" } }'

# Zoom (credentials: accountId, clientId, clientSecret -- a Server-to-Server OAuth app)
curl -s -X POST "$API/connections/token" \
  -H "Origin: $ORIGIN" -H "Content-Type: application/json" --cookie "__session=$SESSION" \
  -d '{ "provider": "zoom", "credentials": { "accountId": "<id>", "clientId": "<id>", "clientSecret": "<secret>" } }'
```

- **Jira:** create an API token at id.atlassian.com/manage-profile/security/api-tokens.
- **Zoom:** create a Server-to-Server OAuth app in the Zoom Marketplace with
  `cloud_recording` read scopes.

### Model 3: paste a key / installation in the console (Granola, GitHub, Discord)

These have no OAuth flow and are added entirely in the console's **Connections** page
by pasting a value (no `.env` edit, no restart):

- **Granola:** paste your Granola `grn_` API key.
- **GitHub:** paste your GitHub **App installation id** (a GitHub App installed on
  your org/repos, not a personal access token and not an OAuth client secret).
- **Discord:** paste a Discord **bot token** (Discord user OAuth cannot read channel
  history, so the connector is a bot-token API connector).

These take effect immediately.

### Connecting Paperclip (your own company brain's issues)

Paperclip is a multi-field token connector (Model 2 shape) that ingests a Paperclip
company's **issues + comments** into the brain, read-only. Paperclip stays the system
of record: the connector only ever issues GETs and never writes back. You supply three
fields:

- `token` -- a long-lived, agent-scoped Paperclip API key. A board user mints it from a
  Paperclip agent page (`POST /api/agents/:agentId/keys`, full value shown once);
  Paperclip has no company / board level token. Mint it from a least-privilege
  **ConnectAI-Ingest** service agent (see **Minting the API key** below). Paste-only,
  vaulted, never logged.
- `baseUrl` -- the Paperclip base URL as a **host or IP** (the scheme decides TLS).
- `companyId` -- the company whose issues to ingest.

```bash
curl -s -X POST "$API/connections/token" \
  -H "Origin: $ORIGIN" -H "Content-Type: application/json" --cookie "__session=$SESSION" \
  -d '{ "provider": "paperclip",
        "credentials": { "token": "<paperclip-api-key>",
                         "baseUrl": "https://paperclip.example.com",
                         "companyId": "<companyId>" } }'
# -> { "ok": true, "data": { "provider": "PAPERCLIP", "status": "READY", ... } }
```

The connect route validates the token **live** (a GET ping of one issue) and normalizes
the base URL to its origin before vaulting, so a bad token or an unparseable URL fails
immediately (`PAPERCLIP_BASE_URL_INVALID`) rather than at first sync.

**One connector, three deployment modalities (config, not three builds).** The base URL
is the only thing that changes:

| Modality | `baseUrl` example | TLS | When |
|----------|-------------------|-----|------|
| **Local** (same host / compose network) | `http://localhost:3100` | none (loopback) | The Paperclip control plane runs beside ConnectAI. |
| **Tailnet** (private mesh) | `http://100.116.156.44:3100` | none (private link) | Reach Paperclip over Tailscale. **Use the IP**, not the MagicDNS host: the MagicDNS name NXDOMAINs intermittently (CON-77 finding), an IP is stable. |
| **Remote** (public) | `https://paperclip.example.com` | **required** | Paperclip is reachable on the public internet. |

**Remote / TLS specifics:**

- Use **`https://`** for any public deployment. The read token is a bearer credential;
  over plain `http://` on a public network it is sent in cleartext. `http://` stays
  fine for local / Tailnet where the link is already private.
- **Certificate verification is on by default** (the platform default) and there is **no
  verify-off knob**: a bad or self-signed cert on a public base URL fails closed as a
  transient fault, it is never silently trusted. Put a real cert on your public Paperclip
  endpoint (or keep it on the Tailnet and use the IP modality).
- A public deployment can be slower and flakier than a loopback one, so every request is
  **bounded and retried in-transport**: a per-attempt timeout (default 15s) plus
  exponential backoff with jitter (up to 3 attempts) on a transient fault (network/TLS
  error, timeout, `429` honoring `Retry-After`, or `5xx`). A `401/403` is permanent (it
  flips the connection to **ACTION_REQUIRED** -- re-paste the token); a transient fault
  that survives the retries is recorded in the connection's **last error** and the
  connection keeps its prior state (no re-auth nag for a blip). Sync status, last cursor,
  and last error are visible per connection in the console's Connections page.
- Tuning (optional, only for an unusually latent remote): set any of
  `maxAttempts`, `baseDelayMs`, `maxBackoffMs`, `timeoutMs`, `pageLimit` under a
  `paperclip` key in the connection metadata. The defaults are hardened; most operators
  never touch them.

### Model 4: bring your own OAuth app (Option A, escape hatch)

If you prefer a classic OAuth app, or you are connecting **Attio** or **QuickBooks
Online** (which have no sovereign or token path yet), register your own OAuth app with
the provider and put its client ID + secret in `deploy/selfhost/.env`. In the console,
this is the **OAuth** method on the provider's Add panel (the only method offered for
Attio and QuickBooks Online).

The console (or the OAuth `authorize` route) shows the exact redirect URL to register.
The redirect URL is built per **provider key** (the slug in the URL), not a single
generic "google":

```
${PUBLIC_BASE_URL}/oauth/<provider-key>/callback
```

For a localhost eval `PUBLIC_BASE_URL` is `http://localhost:4000`; in production it is
your https API origin, **not** the console origin. There is **no `google` provider
key**: Google is split into two keys that **share one Google OAuth client**, so
register **both** redirect URIs (`/oauth/gmail/callback` and
`/oauth/google-calendar/callback`) on that single client.

| Connector | Provider key (slug) | Client ID env var | Client secret env var |
|-----------|---------------------|-------------------|-----------------------|
| Gmail | `gmail` | `GOOGLE_OAUTH_CLIENT_ID` | `GOOGLE_OAUTH_CLIENT_SECRET` |
| Google Calendar | `google-calendar` | (same Google client) | (same Google client) |
| Slack | `slack` | `SLACK_CLIENT_ID` | `SLACK_CLIENT_SECRET` |
| Notion | `notion` | `NOTION_CLIENT_ID` | `NOTION_CLIENT_SECRET` |
| Calendly | `calendly` | `CALENDLY_CLIENT_ID` | `CALENDLY_CLIENT_SECRET` |
| Linear | `linear` | `LINEAR_CLIENT_ID` | `LINEAR_CLIENT_SECRET` |
| Intercom | `intercom` | `INTERCOM_CLIENT_ID` | `INTERCOM_CLIENT_SECRET` |
| Jira | `jira` | `JIRA_CLIENT_ID` | `JIRA_CLIENT_SECRET` |
| Zoom | `zoom` | `ZOOM_CLIENT_ID` | `ZOOM_CLIENT_SECRET` |
| Stripe | `stripe` | `STRIPE_CLIENT_ID` | `STRIPE_CLIENT_SECRET` |
| Attio | `attio` | `ATTIO_CLIENT_ID` | `ATTIO_CLIENT_SECRET` |
| HubSpot | `hubspot` | `HUBSPOT_CLIENT_ID` | `HUBSPOT_CLIENT_SECRET` |
| QuickBooks Online | `quickbooks-online` | `INTUIT_CLIENT_ID` | `INTUIT_CLIENT_SECRET` |
| Microsoft 365 | `microsoft-365` | `MICROSOFT_CLIENT_ID` | `MICROSOFT_CLIENT_SECRET` |

The env var names are **not** uniform (Google uses an `_OAUTH_` infix; QuickBooks uses
the `INTUIT_` prefix; the rest use `<PROVIDER>_CLIENT_ID`). The client secret is a
**server-side env value**: the console never accepts it. Set the pair in
`deploy/selfhost/.env`, plus the always-needed `OAUTH_STATE_SECRET`, then re-run
`make selfhost`. To connect, open the console's Connections page, register the
redirect URL it shows, and start the connect flow.

> Registering OAuth apps and minting tokens/keys is your responsibility: the
> credentials are yours and the OAuth tokens / SA keys / secrets live in your vault.
> ConnectAI provides no shared app and holds no copy of your credentials.

### Connect Paperclip (your own control plane as a source)

Paperclip is ConnectAI's own agent control plane (issues, comments, the agents
working them). Connecting it ingests your **own internal** issue activity into the
brain, the same way Jira or GitHub would, so an agent can ask the brain about the
work itself. It is **read-only by construction**: the connector only issues `GET`
calls, Paperclip stays the system of record, and ConnectAI keeps no mirror and never
writes back.

It is a paste-a-token connector like Model 2, with one twist: you also tell it **which
Paperclip instance** to read from. That is just three values, no OAuth app:

| Field | What it is | Where it comes from |
|-------|-----------|---------------------|
| **API key** | A long-lived, agent-scoped Paperclip API key. The connector is read-only by construction (GET-only); no scope dance. | A board user mints it from a Paperclip **agent** page (Create API key, full value shown once). Paperclip has no company / board level token. See **Minting the API key** below. |
| **Base URL** | The origin of the Paperclip control plane to read, as a full URL with a host **or** an IP. | Your deployment. This single field is what selects the modality (below). |
| **Company ID** | The Paperclip company whose issues to ingest. | The id in your Paperclip workspace URL / API. One connection ingests one company. |

#### Minting the API key

Paperclip mints API keys at the **agent** level only (`POST /api/agents/:agentId/keys`, board access
required, full value shown once). There is **no** company or board level token, so mint the key from a
dedicated, least-privilege **ConnectAI-Ingest** service agent rather than a real worker (CEO / an
engineer): the connector is read-only, but a purpose-built agent bounds the blast radius if the vaulted
key ever leaks. Steps:

1. Create (or choose) the **ConnectAI-Ingest** service agent. Make it a paused, minimal-permission
   identity whose only job is to own this key (the governance setup is tracked in
   [CON-124](/CON/issues/CON-124)).
2. As a board user, open that agent's page and use **Create API key** to mint a long-lived key.
3. Copy the full value **once** (it is shown only at creation) and paste it into the Connect Paperclip
   card's **API key** field, alongside the Base URL and Company ID.

A key minted from a *paused* agent still authenticates read API calls: pausing stops the agent's own
heartbeats, not its key. Read access is **company-wide** (the key reads the whole Paperclip company),
and the ConnectAI connector only ever issues GETs, so it can never write back.

#### The three modalities are just the base URL

There is one connector and one connect flow. "Local", "Team / Tailscale", and "Remote"
are **not** three builds or three modes: they are three shapes of the **Base URL** field.
The connector takes the URL verbatim, and its **scheme decides TLS** (`https` is
encrypted, `http` is not), so pick the form that matches how you reach your control plane:

| Modality | Base URL form | Example |
|----------|---------------|---------|
| **Local** (same box) | `http://localhost:<port>` | `http://localhost:3100` |
| **Team / Tailscale** (tailnet) | the tailnet MagicDNS host, or the tailscale **IP** | `http://paperclip.your-tailnet.ts.net:3100` |
| **Remote** (public) | a public **HTTPS** URL | `https://paperclip.example.com` |

> **MagicDNS NXDOMAIN escape hatch.** On some hosts the tailnet MagicDNS name does not
> resolve (the lookup `NXDOMAIN`s) even though the node is reachable. When that happens,
> use the tailscale **IP** in the Base URL instead of the name, for example
> `http://100.116.156.44:3100`. The connector accepts a host or an IP identically; only
> the origin is used (any trailing path or slash is dropped before it is vaulted).

#### Remote (public HTTPS): TLS, retries, and tuning

The **Remote** modality reads a Paperclip control plane over the public internet, so it
gets extra hardening over the loopback / tailnet cases:

- **Use `https://`.** The read token is a bearer credential; over plain `http://` on a
  public network it travels in cleartext. `http://` stays fine for local / tailnet where
  the link is already private, but a public Base URL should be `https`.
- **Certificate verification is on by default and there is no verify-off knob.** A bad or
  self-signed cert on a public Base URL fails closed (it surfaces as a transient fault),
  it is never silently trusted. Put a real cert on a public Paperclip endpoint, or keep it
  on the tailnet and use the IP form.
- **Every request is bounded and retried in-transport.** Each `GET` has a per-attempt
  timeout (default 15s) and retries a transient fault (a network / TLS error, a timeout, a
  `429` honoring `Retry-After`, or a `5xx`) with exponential backoff + jitter, up to 3
  attempts, before giving up. A `401` / `403` is permanent (it is the re-auth signal, no
  retry). A transient fault that survives the retries is recorded as the connection's
  **last error** and the connection keeps its prior state (no re-auth nag for a network
  blip); a non-http(s) or unparseable Base URL is rejected up front as
  `PAPERCLIP_BASE_URL_INVALID`. Sync status, last cursor, and last error are visible per
  connection on the console's Connections page.
- **Tuning (optional).** For an unusually latent remote you can override the retry/timeout
  defaults by setting any of `maxAttempts`, `baseDelayMs`, `maxBackoffMs`, `timeoutMs`
  (and `pageLimit`) under a `paperclip` key in the connection metadata. The defaults are
  hardened; most operators never touch them.

#### Connecting the hosted (cloud) ConnectAI to a Tailscale Paperclip

A tailscale **IP** (the `100.x.y.z` range) or a `*.ts.net` MagicDNS name is private to your
tailnet: it only routes from a device that is **joined to the same tailnet**. The
**Team / Tailscale** modality therefore only works when the ConnectAI side is *also* on the
tailnet, which is the case when you **self-host** ConnectAI on a tailnet node.

The hosted ConnectAI (the cloud SaaS at the public ConnectAI URL) is **not** a node on your
tailnet, so it can never reach a `http://100.x.y.z:3100` base URL. This is inherent to how
Tailscale works, not a missing piece in the connector: the request leaves the public
internet and there is no route into your private mesh. The connect call fails closed with
`PAPERCLIP_BASE_URL_UNREACHABLE` ("Could not reach the Paperclip base URL ... Paperclip ping
failed: fetch failed"), which is the correct, honest signal.

To connect the **hosted** ConnectAI to a Tailscale-run Paperclip, give Paperclip a publicly
reachable URL and use the **Remote (public HTTPS)** modality below. Two ways:

- **Tailscale Funnel (recommended).** Funnel exposes one tailnet service to the public
  internet over HTTPS at a stable, TLS-terminated `*.ts.net` hostname, without opening a
  port on your router. On the Paperclip host:

  ```bash
  tailscale funnel 3100        # serves https://<machine>.<tailnet>.ts.net -> localhost:3100
  ```

  Then set the **Base URL** to that funnel origin, with **no port** (Funnel terminates TLS on
  443): `https://<machine>.<tailnet>.ts.net`. Because it is `https://` with a real
  Tailscale-issued cert, the connector's certificate verification passes and the read token
  travels encrypted. (Funnel must be enabled for your tailnet in the admin console ACLs.)

- **Your own reverse proxy.** Put Paperclip behind any public HTTPS endpoint with a valid
  cert (Caddy, nginx + Let's Encrypt, a cloud load balancer) and use that origin as the Base
  URL. Same `https://` requirement applies.

If you would rather keep Paperclip private, the alternative is to **self-host ConnectAI on a
tailnet node** instead of using the hosted SaaS; then the `http://100.x.y.z:3100` IP form
works directly because both ends share the mesh.

#### Connect over the API

> **Console card.** The interactive **Connect Paperclip** card on the console Connections
> page (the three fields above behind a method switcher) lands with [CON-79](/CON/issues/CON-79).
> Until it ships, connect over the API below; it is the same validate-before-vault
> contract the card will drive, so nothing about the connection differs.

Paperclip is a multi-field token provider, so it takes a `credentials` object (the same
shape as Jira and Zoom), discriminated by `provider: "paperclip"`. The call uses the same
session-scoped, `Origin`-checked path as the other connect routes (see
[Connecting over the API](#connecting-over-the-api-headless--scripted-setup) for the
`SESSION` / `ORIGIN` setup):

```bash
curl -s -X POST "$API/connections/token" \
  -H "Origin: $ORIGIN" -H "Content-Type: application/json" \
  --cookie "__session=$SESSION" \
  -d '{
    "provider": "paperclip",
    "credentials": {
      "token": "<paperclip-api-key>",
      "baseUrl": "http://100.116.156.44:3100",
      "companyId": "<your-company-id>"
    }
  }'
# -> { "ok": true, "data": { "provider": "PAPERCLIP", "status": "READY", ... } }
```

The server validates the token **before** vaulting anything: it does one live `GET` of a
single issue (`/api/companies/{companyId}/issues?limit=1`) against your Base URL. A bad
token or an unreachable URL fails the connect call immediately (it never stores a credential
that does not work). On success the connection is `READY`, the token is written only to the
vault under `cred_<id>` (never echoed, never logged), and a first cold-start ingest is
queued.

#### Privacy note (governed-raw applies to internal data too)

Your Paperclip issues are internal data, and they are held under the **same governed-raw
posture** as every other source (the binding
[`.claude/rules/database.md`](./.claude/rules/database.md)): the raw issue title,
description, and comment bodies are stored **only** as encrypted, workspace-isolated,
retention-controlled, one-tap-purgeable raw chunks (the retrieval substrate). Actor ids
(assignee, author, reporter) are folded into a single **opaque** `participantsHash`, never
durable display names or emails. Each ingested item keeps a breadcrumb permalink back to
the live issue (`<base-url-origin>/<PREFIX>/issues/<identifier>`, e.g.
`.../CON/issues/CON-81`). Internal does not mean ungoverned: the same controls apply.

#### Troubleshooting

| Symptom | Cause | Fix |
|---------|-------|-----|
| Connect fails with `PAPERCLIP_BASE_URL_INVALID` (400) | The Base URL is not a full URL with a host or IP (e.g. a bare host with no scheme, or empty). | Supply a full origin including the scheme, e.g. `http://localhost:3100` or `https://paperclip.example.com`. |
| Connect fails, the Base URL looks right but nothing responds | The control plane is unreachable from the API container (wrong port, not on the tailnet, or a MagicDNS name that does not resolve). | Confirm the URL responds from the **API host** (`curl <baseUrl>/api/...`). On a tailnet, if the MagicDNS name `NXDOMAIN`s, use the tailscale **IP** instead (escape hatch above). |
| Connect fails with `PAPERCLIP_BASE_URL_UNREACHABLE` from the **hosted (cloud) ConnectAI** when the Base URL is a `100.x.y.z` IP or a `*.ts.net` name | A tailscale IP / MagicDNS name is private to your tailnet; the hosted ConnectAI is not a node on it, so there is no route. Not a connector bug. | Give Paperclip a public HTTPS URL (Tailscale **Funnel** or a reverse proxy) and use the **Remote** modality, or self-host ConnectAI on the same tailnet. See [Connecting the hosted (cloud) ConnectAI to a Tailscale Paperclip](#connecting-the-hosted-cloud-connectai-to-a-tailscale-paperclip). |
| Connect fails with `PAPERCLIP_UNAUTHORIZED` (401) or `PAPERCLIP_FORBIDDEN` (403); the connection shows **ACTION_REQUIRED** | The read token is wrong, revoked, or not authorized for that `companyId`. | Re-mint the board read token and re-connect with the correct `companyId`. The connect call re-validates live, so a good token connects on the next try. |
| Connect fails with `PAPERCLIP_RATE_LIMITED` (429) or `PAPERCLIP_PROVIDER_ERROR` | A transient control-plane error (rate limit or a 5xx). | These are transient: the sync loop retries automatically. Re-run the connect after a moment if it was the initial connect ping. |
| Connection is `READY` but no Paperclip episodes appear | Cold-start ingest is still running, or the company genuinely has no issues yet. | Watch ingest in the health dashboard; on a slow CPU-only box a large backfill can outrun the sync lease (widen it with `COBRAIN_SYNC_LEASE_MS`, see [Inference](#inference)). |

**Connection states at a glance:** `PENDING` (connecting / first ingest queued) ->
`READY` (token validated, ingest running and queryable) ; `ACTION_REQUIRED` means the
token stopped working (401/403) and must be re-pasted ; a transient `ERROR` is retried by
the loop.

---

## Connect your agents

Once data is flowing, your own AI agents can query the company brain over a
read-only **MCP server** the instance already exposes at `POST {PUBLIC_BASE_URL}/mcp`
(JSON-RPC 2.0, Streamable HTTP). The agent reads under this workspace's RLS,
through the same recall layer the console's Ask bar uses. It is read-only: an agent
can `search` and query the brain, never mutate, and never touches your provider APIs
directly. The MCP server runs no ConnectAI inference: it returns the retrieved
substrate (raw passages, facts, entities) with per-source citations, and your agent
(Claude, Codex, Cursor) composes the answer.

**Authentication is a Personal Access Token (PAT)**, the headless-friendly path
(no browser sign-in for the agent). In the console, open **Agents**, give the
token a name, and create it. The `cmcp_...` value is shown **once**: copy it then.
Revoking it in the same page cuts the agent off immediately.

> **Governed-raw egress (ungated, 2026-06-19).** The agent receives the matched RAW
> chunk text along with per-source citations and breadcrumb links, so it can quote
> and cite the actual source line. This is the owner pointing their own agent at
> their own brain, scoped to their workspace by RLS (the owner reading their own
> data). Storage stays governed: raw is encrypted at rest in a key-separated zone,
> isolated per workspace, retention-controlled, and one-tap purgeable. There is no
> egress toggle to enable (the prior `MCP_RAW_EGRESS_PROD_ENABLED` /
> `Workspace.mcpRawEgress` withholding was removed).

Point any MCP client at the endpoint with the token as a Bearer. For a client that
speaks remote MCP (for example via `mcp-remote`):

```jsonc
{
  "mcpServers": {
    "connectai-bank": {
      "command": "npx",
      "args": [
        "-y", "mcp-remote",
        "https://your-instance.example.com/mcp",
        "--header", "Authorization:${AUTH}"
      ],
      "env": { "AUTH": "Bearer cmcp_your_token_here" }
    }
  }
}
```

Or call it directly to confirm access (this is exactly what the agent does):

```bash
curl -s -X POST https://your-instance.example.com/mcp \
  -H "Authorization: Bearer cmcp_your_token_here" \
  -H "Content-Type: application/json" \
  -H "Accept: application/json, text/event-stream" \
  -d '{"jsonrpc":"2.0","id":1,"method":"tools/list"}'
# -> the read-only tool catalog (search, get_entity, ...). A revoked/absent token -> 401.
```

> The `Accept: application/json, text/event-stream` header is required: the MCP
> Streamable HTTP transport returns `406 Not Acceptable` to a client that does not
> advertise both content types. Real MCP clients (for example `mcp-remote` above)
> set this themselves; a hand-rolled curl must include it.

> The endpoint URL is built from `PUBLIC_BASE_URL` (the same value the OAuth
> redirects use), so on a real deployment it is your https API origin, not
> `localhost`. The Agents page shows the exact URL for your instance.

**Third-party agent apps (OAuth, advanced).** For agents that should do a proper
per-user OAuth handshake instead of sharing a token (dynamic client registration +
an authorize/consent screen), the instance also ships a full OAuth flow, dark by
default behind `MCP_OAUTH_ENABLED`. PAT covers the single-operator self-host case;
the OAuth flow is the multi-client path. See the MCP bank-access design in
[`planning/specs/mcp-bank-access/`](./planning/specs/mcp-bank-access/) for the
protocol detail.

---

## The vault

Self-host runs the **bundled Infisical** vault by default. Credential and session
plaintext (OAuth tokens, the session signing key) live only in Infisical under the
`cred_<id>` convention; the brain database holds only vault keys plus
non-sensitive metadata, never plaintext. Infisical satisfies the key-separation
requirement of the binding [`database.md`](./.claude/rules/database.md) privacy
rule (the vault key is separate from the encrypted data zone).

The Infisical image is **pinned** (`infisical/infisical:v0.159.28` in
`docker-compose.selfhost.yml`), not `latest`. This is deliberate: Infisical's
self-hosted admin API drifts between versions (the admin-signup route moved and an
org-scoped-token step was added), and `latest` silently broke the one-command
provisioning. `scripts/selfhost/provision-infisical.sh` is written against the
pinned version. If you bump the pin, re-verify the provisioning flow against that
version (or provision the machine identity in the Infisical UI at
`http://localhost:8082` and paste `INFISICAL_CLIENT_ID` / `INFISICAL_CLIENT_SECRET`
/ `INFISICAL_PROJECT_ID` into `deploy/selfhost/.env` by hand).

A lightweight file-based vault ("lite profile") is **deferred** for v1 (engineering
ADR-7): as designed it co-locates the AES key with the ciphertext, which violates
the key-separation rule, and it has a cross-container data path. It returns only
behind an explicit founder carve-out plus a key-separation fix. For now, self-host
uses Infisical. (Note: this means Infisical is mandatory, which is the heaviest part
of the default stack; the file-vault lite profile is the planned way to make small
self-host deployments lighter.)

---

## Inference

**Bundled Ollama (default, offline).** No external key, your data never leaves the
box. The trade-off is the model pull: the chat model and the 1024-dim embedding
model are several GB and the first pull takes minutes. The wizard does this for you
with progress; to pull manually:

```bash
docker compose --env-file deploy/selfhost/.env -f docker-compose.selfhost.yml \
  exec ollama ollama pull qwen2.5:1.5b
docker compose --env-file deploy/selfhost/.env -f docker-compose.selfhost.yml \
  exec ollama ollama pull mxbai-embed-large
```

The two model names come from `OLLAMA_MODEL` (chat, default `qwen2.5:1.5b`) and
`OLLAMA_EMBED_MODEL` (embeddings, default `mxbai-embed-large`); if you override
`OLLAMA_EMBED_MODEL`, the replacement MUST also emit **1024-dim** vectors. The Ask
bar is gated until the models are ready, so "queryable" trails "booted" by the pull
time on the default profile.

**Host RAM and choosing the chat model (CON-94).** The chat model and the embedder
(`mxbai-embed-large`, ~700 MB) both load into RAM at the same time during ingest and
ask. A chat model that does not leave room for the embedder OOM-kills `llama-server`:
Ollama then returns HTTP 500 and per-record ingest synthesis fails, producing a
degraded cold-start (few or zero usable episodes). The default is right-sized so the
substrate works on a modest box. Choose by host size:

| Model | ~RAM (with embedder) | Fits | Trade-off |
| --- | --- | --- | --- |
| `qwen2.5:1.5b` (**default**) | ~8 GB | modest box | Ingest + retrieval + citation work. Composes `ask` prose weakly (tends to decline). |
| `qwen2.5:3b` | ~8-12 GB | mid box | Composes better; slow on CPU-only (the `ask` oneshot can time out). |
| `qwen3.5:latest` | ~16 GB+ | large box / GPU | Strongest local composer; **OOMs a small box.** |

Retrieval (`search`) is reliable on every option; only `ask` **prose** needs the
stronger model. For demo-grade answers without a large box, use **BYO** (below) with a
Sonnet-class model rather than a big local model. On a slow CPU-only box, the first
cold-start ingest can outrun the per-connection sync lease (default 15 min); widen it
with `COBRAIN_SYNC_LEASE_MS=3600000` so one cold-start finishes inside the lease.

**Bring your own hosted inference (BYO).** Point ConnectAI at YOUR OWN
OpenAI-compatible endpoint (your own provider account, or a proxy: LiteLLM, vLLM,
Azure OpenAI, ...). In `deploy/selfhost/.env`:

```bash
COBRAIN_INFERENCE_PROVIDER=byo
BYO_INFERENCE_BASE_URL=https://your-endpoint.example/v1
BYO_INFERENCE_API_KEY=...           # your key; stored in the vault, never logged
BYO_CHAT_MODEL=gpt-4o-mini
BYO_EMBED_MODEL=text-embedding-3-small   # MUST emit 1024-dim vectors
```

You can then drop the `ollama` service for a much lighter stack.

> **Privacy guarantee.** In self-host mode (`COBRAIN_DEPLOYMENT_MODE=selfhost`)
> ConnectAI's billed hosted gateway is structurally forbidden at the inference
> chokepoint, for BOTH text and embeddings. The only hosted path that can exist is
> the one you configure (BYO). A typo or model override cannot route your data
> through ConnectAI's inference: the guard fails closed.

---

## Prebuilt images (skip the source build)

The default compose (`docker-compose.selfhost.yml`) builds the merged `app` image
(used by both the `api` and `loop-svc` services) and the `console` image from
source on first `up`. That cold build can take several minutes and needs the full
repo. There are two ways to run prebuilt images instead.

### Image-based boot (no source on the machine)

`docker-compose.selfhost.images.yml` is a self-contained compose that references the
**published** images instead of `build:` blocks, so a box with **zero ConnectAI
source** can boot the stack with a single `up` that only ever **pulls**:

```bash
# The only two files you need on the box: this compose + your filled-in env.
docker compose -f docker-compose.selfhost.images.yml --env-file ./connectai.env up -d
```

This is what the `npx` installer (CON-127) wraps. What it does differently from the
source compose:

- **Pull, never build.** The first-party services pin the prebuilt
  `connectai-app` and `connectai-console` images at `${CONNECTAI_IMAGE_TAG}` (this
  raw compose defaults to `v0.1.0`; the `npx` installer pins a newer tag, see its
  `--tag` default). CON-194: the `api` and `loop-svc` services share ONE merged `app`
  image (two roles via `app-entrypoint.sh`), so there are two first-party images,
  not three. Pin a different published tag with `CONNECTAI_IMAGE_TAG=vX.Y.Z` in the
  env file. The infra images (pgvector, Infisical, Redis, Ollama) are the same
  published upstream images as the source compose.
- **First-class model-pull.** A one-shot `model-pull` init service pulls the two
  required models (`qwen2.5:1.5b` chat + `mxbai-embed-large` 1024-dim embed) against
  the bundled Ollama, then exits 0. It is **idempotent** (`ollama pull` skips
  present layers) and **wired into boot ordering**: the `loop-svc` worker gates on
  it completing, so ingest never starts before the embed model exists.
  `docker compose ... ps` shows `model-pull   Exited (0)` once both are present.
- **Env file location.** The app services load their full env from
  `${CONNECTAI_ENV_FILE:-deploy/selfhost/.env}`. On a no-source box set
  `CONNECTAI_ENV_FILE` to the absolute path of your env file (the installer does
  this), or run from a directory laid out like the repo. The same file is passed as
  `--env-file` so it also drives compose `${VAR}` interpolation.

Acceptance: on a clean box, `docker compose -f docker-compose.selfhost.images.yml
--env-file <.env> up -d` pulls the images, reaches a healthy API `/health` + console,
with both models present, and **no local build**.

#### Console API base on a prebuilt image (the runtime seam)

The console bakes its API base URL (`VITE_API_BASE_URL`) at **build** time, so a
prebuilt image cannot rebuild it per boot. The published console bakes the v1
**localhost** default (`http://localhost:4000`) and serves it directly, which is
correct for a same-box eval. To point a prebuilt console at a **remote** API origin
**without rebuilding**, set `CONSOLE_API_BASE_URL` in the env file: the console
image's entrypoint writes `/config.js` at container start, and the SPA prefers
`window.__CONNECTAI_CONFIG__.apiBaseUrl` over the baked value.

```bash
# Retarget a prebuilt console at a remote API, no rebuild:
CONSOLE_API_BASE_URL=https://brain.example.com
```

v1 ships the localhost default plus this seam; full remote-origin serving (CORS,
cookie domains, the rest of "Deploying beyond localhost") is the CON-130 follow-up.

### Building + publishing the images

The release pipeline (CI, wrapping `scripts/selfhost/build-images.sh`) builds and
pushes the images (the merged `app` and the `console`) to the configured registry on
a tagged release (or `git tag vX.Y.Z && git push --tags`, or a manual run with a tag).
Images are **public** by default: the
runtime license guard fails **closed** regardless of who pulls, so a public image
gives away nothing licensed. To build/publish by hand:

```bash
PUSH=1 REGISTRY=<your-registry> TAG=v0.1.0 \
  bash scripts/selfhost/build-images.sh
# build only, no push: bash scripts/selfhost/build-images.sh
```

> **One-time package visibility (CON-133, first-party GHCR path).** This note
> applies only when you publish to GHCR via the release CI (the first-party setup);
> a different `<your-registry>` has its own visibility model. A package first
> published via the CI `GITHUB_TOKEN` is created **private**, so an unauthenticated
> `docker pull` fails until it is made public. There is **no programmatic way** to
> flip GHCR visibility
> (verified 2026-06): the REST API has no set-visibility endpoint, and the org
> "Package creation" control only governs which visibilities are *allowed*, not the
> default (a freshly published package is always private). So neither a PAT nor an
> org setting can automate this. After the first release, an org owner makes each of
> the two packages (`connectai-app`, `connectai-console`) public **once** in the UI:
> Org → Packages → `<pkg>` → Package
> settings → **Change visibility** → **Public** (irreversible). Subsequent releases
> inherit public visibility. The release workflow's "Verify images are public" step
> detects the private case and prints the exact remediation links, so the one-time
> click is never silently missed.

### Source compose, prebuilt images (the in-place swap)

If you keep the repo and just want a faster `up` than a cold source build, point
`docker-compose.selfhost.yml` at the published images: set
`CONNECTAI_APP_IMAGE=<your-registry>/connectai-app:<tag>` in
`deploy/selfhost/.env` (both the `api` and `loop-svc` services read it, CON-194)
and comment the api `build:` block; for the `console`, uncomment its `image:` line
and comment its `build:` block, pinning the tag you published. The working default
stays build-from-source so a clean checkout needs no registry access.

---

## Upgrades and day-2 operations

- **Changing config (where each value lives).** The **admin password** is changed
  in the console's **Settings** and takes effect immediately, with no restart. The
  rest of Settings is **read-only**: the inference provider, OAuth client
  credentials, auth mode, and public base URL are **env-pinned** in
  `deploy/selfhost/.env`. To change those, edit the file and re-run `make selfhost`
  to restart the stack. (The console reads the read-only view from `GET /config`.)
  Key/token connectors (Granola, GitHub, Discord) are added by pasting in the
  console's Connections page, no `.env` edit.
- **Migrations run automatically.** On boot the API applies database migrations
  under a single Postgres advisory lock (`db:migrate:locked`), so concurrent
  starts serialize and never race. You do not run migrations by hand.
- **Pulling a new version.** `git pull`, then re-run `make selfhost` (or rebuild
  the images). The migration step on the next API boot brings the schema forward.
- **Common commands** (note the `--env-file`):

  ```bash
  make selfhost-ps       # service health at a glance
  make selfhost-logs     # tail the api logs (where the setup token prints)
  make selfhost-down     # stop the stack (keeps the data volumes)
  ```

---

## Troubleshooting

| Symptom | Cause | Fix |
|---------|-------|-----|
| Infisical container crash-loops with a `ENCRYPTION_KEY` / `AUTH_SECRET` Zod error | Compose ran without `--env-file`, so `${INFISICAL_*}` interpolated to blank. | Use `make selfhost`, or add `--env-file deploy/selfhost/.env` to every `docker compose` call. |
| Infisical crash-loops with `RangeError: Invalid key length` / `ERR_CRYPTO_INVALID_KEYLEN` | `INFISICAL_ENCRYPTION_KEY` in your `.env` is blank or the wrong length (an older `.env.example` left the generation hint as an inline comment after the `=`, so the auto-filler skipped it and Infisical read the comment text as the key). | `make selfhost` now generates it correctly. If you hand-edited: set `INFISICAL_ENCRYPTION_KEY` to `openssl rand -hex 16` (32 hex chars), then `docker compose ... down -v` and re-run (see the next row). |
| Infisical crash-loops with `Invalid key length` *after* you changed the secrets | A prior boot wrote Infisical's root key encrypted under the OLD `ENCRYPTION_KEY`; the new key cannot decrypt it. | Reset the vault data: `docker compose --env-file deploy/selfhost/.env -f docker-compose.selfhost.yml down -v` (drops the `infisical-db` volume), then re-run `make selfhost`. This wipes Infisical's data, so do it only before you have stored real credentials. |
| After a `down -v` reset, the wizard never gets a setup token / the api logs `Failed to authenticate: Invalid credentials` (Infisical) | `down -v` gives Infisical a FRESH database, but `deploy/selfhost/.env` still holds the OLD `INFISICAL_CLIENT_ID/SECRET`, so the api cannot read the vault and the boot setup token never resolves. | `make selfhost` now re-runs `provision-infisical.sh`, which **validates** the existing creds against the live vault and **re-provisions** automatically when they are stale (then restart the api: `docker compose ... up -d --force-recreate api`). If you still see it, clear the three `INFISICAL_*` values in the `.env` and re-run `make selfhost`. |
| `provision-infisical.sh` fails ("admin signup returned no token" / "could not create project") | The bundled Infisical version drifted its admin API (the signup route moved, an org-scoped-token step was added, `workspaceName` became `projectName`). The script + the image pin (`v0.159.28`) are matched; this only bites if you changed the Infisical pin. | Keep the pinned `infisical/infisical:v0.159.28`, or re-verify the provisioning flow against your version. Fallback: create the machine identity in the Infisical UI (`http://localhost:8082`) and paste `INFISICAL_CLIENT_ID` / `INFISICAL_CLIENT_SECRET` / `INFISICAL_PROJECT_ID` into `deploy/selfhost/.env`. |
| The wizard cannot find / rejects the setup token | The token prints once to the API logs at boot. | `docker compose ... logs api \| grep -i 'setup token'`. If an operator already exists, the bootstrap surface is closed (410): use the login, or reset the brain DB to start over. |
| Connector OAuth fails with a redirect mismatch | The redirect URL registered with the provider does not match `${PUBLIC_BASE_URL}/oauth/<provider>/callback`. | The console shows the exact expected URL; register that value verbatim. Confirm `PUBLIC_BASE_URL` is your API origin, not the console origin. |
| Ask returns "inference unavailable" or is greyed out | The Ollama model has not finished pulling, or the BYO endpoint/key is wrong. | Watch the model-pull progress in the wizard / health; for BYO, verify the endpoint, key, and that the embed model emits 1024-dim vectors. |
| The console loads but every API call fails / CORS errors in the browser console | `WEB_ORIGIN` does not byte-match the console origin, or `VITE_API_BASE_URL` (baked at build time) points at the wrong API. | Set `WEB_ORIGIN` to the console origin (default `http://localhost:5273`); rebuild the console image if `VITE_API_BASE_URL` changed. |
| Login fails / "auth mode" looks like Firebase | `AUTH_MODE` is not `local`. | It is pinned to `local` in the compose `environment:`; if you overrode it, set it back. |
| Minting an agent token (Agents page) returns 403 `subscription_required` | `BILLING_ENABLED=true` is set, so the MCP surface applies the cloud paywall to token minting. | Self-host runs with no paywall: leave `BILLING_ENABLED` unset in `deploy/selfhost/.env` (the default). Listing and revoking existing tokens stay open regardless. |
| Postgres / vector errors on boot | Wrong Postgres image. | The brain needs `pgvector/pgvector:pg16` (a `vector(1024)` column + HNSW index); the compose pins it. |
| `make selfhost` aborts with `ports are not available: ... 11434 ... address already in use` (or another port) | Something on the host already uses that port (most often a native `ollama serve` on `11434`; Postgres on `5432`, etc.). A failed port bind aborts the whole `up`, so the API/console never start. | The bundled Ollama no longer publishes `11434` to the host (the API reaches it over the compose network at `http://ollama:11434`), so a host Ollama no longer conflicts. If you re-enabled a host port, or another service collides, stop the host process (`pkill ollama`) or remap the host side in `docker-compose.selfhost.yml` (e.g. `5433:5432`). |
| First `make selfhost` is very slow / a build step (`chown -R ... /repo`) takes minutes | First run builds three images from source (`npm ci` + `tsc`/`vite` x3) and pulls Ollama (multi-GB). One image step recursively `chown`s the repo, which is slow on a large tree. | Expected on the first build only (later runs hit the layer cache). For repeat boots use the prebuilt-image path (`make selfhost-images` then the commented `image:` refs), which skips the source build entirely. |
| `loop-svc` crash-loops with `Cannot find module '/repo/node_modules/.bin/tsx'` | The worker boots through `tsx` (it imports `@connectai/database` TypeScript source, which plain `node` cannot resolve). `tsx` is a devDependency. | CON-194: the worker now runs from the merged `app` image (shared with the api), whose 3-stage build keeps `tsx`/`typescript` in the runtime tree on purpose, so a clean build has it. If you maintain a fork that boots via `tsx`, keep its devDependencies in the runtime image (or move `tsx` to `dependencies`). Rebuild: `docker compose ... up -d --build api` (the worker shares that image). |
| The API health wait times out before the API is ready on a slow/cold machine | First boot does the image build + migrations + connector-catalog seed serially; on a cold disk this has been measured at ~240s. | The `up.sh` wait is bounded at 600s. If you still time out, the build (not the API) is usually the slow part: watch `docker compose ... logs -f api`, and consider the prebuilt-image path so boot skips the source build. |

---

## Licensing (offline, graceful)

Self-host runs under a **signed offline license** (CON-34). It is control-plane only:
the license carries license id, tier, expiry, a grace window, and capacity limits, and
**never** touches, reads, or transmits any brain data. Verification is **fully offline**
(PASETO v4.public against the bundled issuer public key), so an air-gapped instance never
phones home.

**Import.** Paste or upload your signed license file in the console License page (or
`POST /license/import` with `{ "token": "v4.public...." }`). The instance verifies the
signature against `COBRAIN_LICENSE_TRUST_BUNDLE`, persists the verified token, and shows
the resulting state. `GET /license` reports tier, expiry, grace remaining, limits-vs-usage,
and the current banner.

**Graceful degradation, never a hard kill.** The brain stays **read-only-usable** the
moment a license lapses, it never goes dark:

| State | Reads / queries / MCP | New connections + ingest |
|-------|----------------------|--------------------------|
| **Active** (before expiry) | work | allowed |
| **Grace** (default 30 days after expiry) | work | allowed, with an "expired, N days of grace" banner |
| **Degraded** (grace elapsed) | **still work** | paused until you renew |
| **Unlicensed** (no/invalid license) | **still work** | paused until you import a license |

Renewing (re-import a fresh license) flips straight back to Active on the next check. A
clock rollback to dodge expiry is defeated by a persisted monotonic high-water-mark.

**Key custody / rotation.** The signing **private** key lives only in ConnectAI's offline
issuer, never in any image or repo. The official release image ships the issuer **public**
key(s) in `COBRAIN_LICENSE_TRUST_BUNDLE` (`{ kid -> pubkey }`). Rotation is kid-based: a new
license is issued under the next kid while the image still trusts the previous one, so a
rotation never bricks an existing air-gap box. An air-gap operator rotates by importing an
updated trust bundle out of band.

## Cross-references

- [`README.md`](./README.md): overview and licensing.
- [`docker-compose.selfhost.yml`](./docker-compose.selfhost.yml): the stack.
- [`deploy/selfhost/.env.example`](./deploy/selfhost/.env.example): the env seed.
- [`SOVEREIGN.md`](./packages/connections/src/oauth/SOVEREIGN.md): sovereign-connect
  operator guidance (least-scope, key rotation, revocation).
- [`.claude/rules/database.md`](./.claude/rules/database.md): the binding privacy
  and key-separation rules.
- [`planning/specs/oss-selfhost-console/`](./planning/specs/oss-selfhost-console/):
  the console epic (product, engineering, tasks).
