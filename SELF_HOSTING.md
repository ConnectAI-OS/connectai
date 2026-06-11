# Self-hosting ConnectAI

The complete guide to standing up ConnectAI on infrastructure you control. From a
clean checkout to a healthy, queryable instance through the operator console, with
no config files to hand-edit and no external accounts required to log in.

> Production use requires a commercial license (see [Licensing](./README.md#licensing)).
> This guide is the operator runbook; the strategy and data model live in
> [`planning/`](./planning/).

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
  roughly 6 to 8 GB RAM for a comfortable default. Ollama models are multi-GB: a
  small chat model plus the embedding model is several GB of disk and the first
  pull takes minutes (see [Inference](#inference)). If you bring your own hosted
  inference (BYO), you can drop Ollama and run much lighter.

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
| `COBRAIN_INFERENCE_PROVIDER` | `ollama` (bundled, offline) or `byo` (your own hosted endpoint). | `ollama`. |
| `OLLAMA_BASE_URL` / `OLLAMA_MODEL` | The bundled Ollama endpoint + chat model. | `http://ollama:11434` / `qwen3.5:latest`. |
| `BYO_INFERENCE_BASE_URL` / `BYO_INFERENCE_API_KEY` / `BYO_CHAT_MODEL` / `BYO_EMBED_MODEL` | Your own OpenAI-compatible endpoint, used when `COBRAIN_INFERENCE_PROVIDER=byo`. The embed model MUST emit 1024-dim vectors. | unset. |
| `INFISICAL_ENCRYPTION_KEY` / `INFISICAL_AUTH_SECRET` | Secrets the bundled Infisical container needs. | Generated by the boot script. |
| `INFISICAL_CLIENT_ID` / `INFISICAL_CLIENT_SECRET` / `INFISICAL_PROJECT_ID` | The machine identity the API uses to read the vault. | Filled by `provision-infisical.sh`. |
| `POSTGRES_PASSWORD` / `DATABASE_URL` | The brain Postgres credentials. | Example default. **Change for anything but local eval.** |
| `<PROVIDER>_OAUTH_CLIENT_ID` / `_SECRET`, `OAUTH_STATE_SECRET` | Per-connector OAuth app credentials. | Fill only the providers you connect (see below). |

> **You do not edit `.env` to operate the instance.** Day-2 config (inference
> provider, OAuth credentials, the admin password) is changed in the console's
> Settings, not by hand-editing the file. The `.env` is the boot seed only.

---

## First-run wizard walkthrough

The console routes you into the wizard while the instance is unconfigured.

1. **Get the setup token.** It is printed once to the API logs at boot
   (`docker compose ... logs api | grep -i 'setup token'`). It is never exposed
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

## Connecting data sources (per-connector OAuth)

Each connector needs an OAuth app registered with its provider, with the **exact
redirect URL** the console shows you. The redirect pattern is:

```
${PUBLIC_BASE_URL}/oauth/<provider>/callback
```

For a localhost eval with the defaults, that is, for example,
`http://localhost:4000/oauth/google/callback`. In production it is your https API
origin (`PUBLIC_BASE_URL`), not the console origin.

To connect a provider:

1. In the console, open **Connections** and pick the provider to add. The console
   shows the exact redirect URL to register and flags a mismatch against
   `PUBLIC_BASE_URL` if your URL is wrong.
2. Register an OAuth app with that provider and paste back the redirect URL above:
   - **Google (Gmail + Calendar share one client):** Google Cloud Console ->
     OAuth client -> Authorized redirect URI = `${PUBLIC_BASE_URL}/oauth/google/callback`.
   - **GitHub:** Developer settings -> OAuth Apps -> Authorization callback URL =
     `${PUBLIC_BASE_URL}/oauth/github/callback`.
   - **Intercom:** App -> OAuth -> Redirect URL = `${PUBLIC_BASE_URL}/oauth/intercom/callback`.
   - Other connectors follow the same `/oauth/<provider>/callback` pattern.
3. Enter the client ID + secret. The console verifies them and shows a green or
   red result before you proceed.
4. Trigger an initial sync and watch its progress in the console.

> Registering the OAuth apps is your responsibility (the credentials are yours and
> live in your vault). The console only guides the wiring and checks it.

---

## The vault

Self-host runs the **bundled Infisical** vault by default. Credential and session
plaintext (OAuth tokens, the session signing key) live only in Infisical under the
`cred_<id>` convention; the brain database holds only vault keys plus
non-sensitive metadata, never plaintext. Infisical satisfies the key-separation
requirement of the binding [`database.md`](./.claude/rules/database.md) privacy
rule (the vault key is separate from the encrypted data zone).

A lightweight file-based vault ("lite profile") is **deferred** for v1 (engineering
ADR-7): as designed it co-locates the AES key with the ciphertext, which violates
the key-separation rule, and it has a cross-container data path. It returns only
behind an explicit founder carve-out plus a key-separation fix. For now, self-host
uses Infisical.

---

## Inference

**Bundled Ollama (default, offline).** No external key, your data never leaves the
box. The trade-off is the model pull: the chat model and the 1024-dim embedding
model are several GB and the first pull takes minutes. The wizard does this for you
with progress; to pull manually:

```bash
docker compose --env-file deploy/selfhost/.env -f docker-compose.selfhost.yml \
  exec ollama ollama pull qwen3.5:latest
docker compose --env-file deploy/selfhost/.env -f docker-compose.selfhost.yml \
  exec ollama ollama pull mxbai-embed-large
```

The Ask bar is gated until the models are ready, so "queryable" trails "booted" by
the pull time on the default profile.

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

The default compose builds the `api`, `loop-svc`, and `console` images from source
on first `up`. That cold build can take several minutes. To run prebuilt images
instead:

1. Build and publish the versioned images (a release / CI step; needs registry
   credentials):

   ```bash
   PUSH=1 REGISTRY=ghcr.io/your-org TAG=v0.1.0 \
     bash scripts/selfhost/build-images.sh
   # build only, no push: bash scripts/selfhost/build-images.sh
   ```

2. In `docker-compose.selfhost.yml`, uncomment the `image:` line and comment out
   the matching `build:` block for `api`, `loop-svc`, and `console`, pinning the
   tag you published.

The working default stays build-from-source so a clean checkout needs no registry
access; switching to images is an opt-in for operators who want a fast `up`.

---

## Upgrades and day-2 operations

- **Change config without editing files.** Inference provider, OAuth credentials,
  and the admin password are changed in the console's **Settings**, taking effect
  without a rebuild (the console reads its runtime config from `GET /config`).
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
| The wizard cannot find / rejects the setup token | The token prints once to the API logs at boot. | `docker compose ... logs api \| grep -i 'setup token'`. If an operator already exists, the bootstrap surface is closed (410): use the login, or reset the brain DB to start over. |
| Connector OAuth fails with a redirect mismatch | The redirect URL registered with the provider does not match `${PUBLIC_BASE_URL}/oauth/<provider>/callback`. | The console shows the exact expected URL; register that value verbatim. Confirm `PUBLIC_BASE_URL` is your API origin, not the console origin. |
| Ask returns "inference unavailable" or is greyed out | The Ollama model has not finished pulling, or the BYO endpoint/key is wrong. | Watch the model-pull progress in the wizard / health; for BYO, verify the endpoint, key, and that the embed model emits 1024-dim vectors. |
| The console loads but every API call fails / CORS errors in the browser console | `WEB_ORIGIN` does not byte-match the console origin, or `VITE_API_BASE_URL` (baked at build time) points at the wrong API. | Set `WEB_ORIGIN` to the console origin (default `http://localhost:5273`); rebuild the console image if `VITE_API_BASE_URL` changed. |
| Login fails / "auth mode" looks like Firebase | `AUTH_MODE` is not `local`. | It is pinned to `local` in the compose `environment:`; if you overrode it, set it back. |
| Postgres / vector errors on boot | Wrong Postgres image. | The brain needs `pgvector/pgvector:pg16` (a `vector(1024)` column + HNSW index); the compose pins it. |

---

## Cross-references

- [`README.md`](./README.md) — overview and licensing.
- [`docker-compose.selfhost.yml`](./docker-compose.selfhost.yml) — the stack.
- [`deploy/selfhost/.env.example`](./deploy/selfhost/.env.example) — the env seed.
- [`.claude/rules/database.md`](./.claude/rules/database.md) — the binding privacy
  and key-separation rules.
- [`planning/specs/oss-selfhost-console/`](./planning/specs/oss-selfhost-console/)
  — the console epic (product, engineering, tasks).
