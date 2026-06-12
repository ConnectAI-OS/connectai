# Self-host ConnectAI (DB + MCP substrate)

A production-faithful, single-host deployment of the ConnectAI core: the
company-brain **database** (pgvector Postgres) and the **MCP connect surface**
served by the API, plus the loop worker, the SPA, a bundled Infisical vault, and
optional local Ollama inference.

> Production use requires a commercial license (see the root [README](../../README.md#licensing)).
> This stack is identical to the managed cloud core: the API and loop images are
> built from the **same `Dockerfile` / `Dockerfile.loop-svc`** the cloud uses, so
> the Prisma schema (`prisma migrate deploy` + manual indexes/views/RLS, run on
> api boot) and the MCP layer are the same code, not a fork.

## Quick start (one command)

From a fresh checkout, edit one file and run one command:

```bash
cp deploy/selfhost/.env.example deploy/selfhost/.env
$EDITOR deploy/selfhost/.env     # fill in Firebase + any connector OAuth apps
make selfhost                    # or: ./scripts/selfhost/up.sh
```

`make selfhost` runs the whole runbook in order, waits on every healthcheck, and
on success prints the verified MCP endpoint (`http://<host>:4000/mcp`) and the
`.well-known` discovery URLs. It is **idempotent** — re-run it any time to
reconcile the stack; already-done steps (existing secrets, provisioned identity,
running services) are left untouched.

It auto-generates the random infra secrets the stack cannot boot without
(`INFISICAL_ENCRYPTION_KEY`, `INFISICAL_AUTH_SECRET`, `OAUTH_STATE_SECRET`), so the
only values you must supply by hand are the user-specific ones: your Firebase
project (for owner login) and any connector OAuth apps you intend to use. The
DB + MCP substrate (`/health`, `/mcp`, the `.well-known` docs) comes up without
Firebase; the SPA login needs it.

```bash
make selfhost ARGS="--skip-models"   # skip the optional Ollama model pull
make selfhost-ps                     # service status
make selfhost-logs                   # tail the api (DB + MCP core) logs
make selfhost-down                   # stop, keep data volumes
make selfhost-nuke                   # stop AND drop volumes (DESTROYS the brain DB)
```

## What comes up

| Service | Port | What it is |
|---|---|---|
| `db` | 5432 | pgvector Postgres — the company-brain DB (1024-dim embeddings, HNSW, RLS) |
| `api` | 4000 | **the MCP server** — Fastify API serving connections, query, propose/approve, ledger, **and the `/mcp` connect surface** + `.well-known` OAuth discovery (also reachable in-network as `mcp` / `mcp-server`) |
| `loop-svc` | 4100 | pg-boss worker — per-connection sync, backfill, insight/health passes |
| `web` | 5173 | the owner-facing SPA |
| `infisical` (+ db, redis) | 8082 | the credential vault (`cred_<id>` plaintext lives only here, never in the brain DB) |
| `ollama` | 11434 | local, offline inference (text + 1024-dim embeddings); optional |

**The MCP server is a first-class unit, not a hidden api route.** Per the
[CON-43](../../CON/issues/CON-43) decision (Option B) it is kept as ONE image /
ONE MCP core: the MCP layer is *not* forked into a separate process. In the
compose file the `api` service is labelled (`connectai.role: api+mcp`,
`connectai.mcp.endpoint: /mcp`, `connectai.mcp.discovery: …`) and answers to the
`mcp` / `mcp-server` network aliases, so the bundle presents "the MCP server" as
the deployable thing it is.

Billing is **off by default** (`BILLING_ENABLED` unset), so the whole product is
open to every workspace on a self-host stand-up — there is no paywall to satisfy.

## Prerequisites

- Docker + Docker Compose.
- `make` (for the `make selfhost` entrypoint; or call `./scripts/selfhost/up.sh` directly).
- Host tools used by the provisioning scripts: `openssl`, `python3`, `curl`.
- A (free) Firebase project for auth (Google + Email/Password sign-in). Pluggable
  self-hosted auth is on the roadmap; today Firebase is required.

## What `make selfhost` does (the manual breakdown)

The one command above is a thin, idempotent wrapper over the steps below. Run
them by hand if you want to drive the stand-up yourself — the result is identical.
All commands run from the repo root.

```bash
# 1. Create your env from the template, then edit it (Firebase + the connector
#    OAuth apps you intend to use). `make selfhost` also auto-generates the random
#    infra secrets; by hand, use the openssl one-liners noted inline in the file.
cp deploy/selfhost/.env.example deploy/selfhost/.env
$EDITOR deploy/selfhost/.env

# 2. Bring up Infisical first and provision a machine identity for the app.
#    (writes INFISICAL_CLIENT_ID/SECRET/PROJECT_ID into deploy/selfhost/.env)
docker compose -f docker-compose.selfhost.yml up -d --wait infisical
./scripts/selfhost/provision-infisical.sh

# 3. Provision the MCP OAuth signing key so the DB + MCP core is reachable.
#    (writes MCP_OAUTH_ENABLED=true + MCP_OAUTH_SIGNING_JWK into deploy/selfhost/.env)
#    Without this the api runs but the MCP connect surface stays dark.
./scripts/selfhost/provision-mcp-oauth.sh

# 4. Bring up the whole stack. The api applies the Prisma migrations + seeds the
#    connector catalog on boot, so the brain schema stands itself up. `--wait`
#    blocks until every service (including the api/MCP healthcheck) is healthy.
docker compose -f docker-compose.selfhost.yml up -d --wait

# 5. If you kept the bundled Ollama (the default), pull the two models once.
docker compose -f docker-compose.selfhost.yml exec ollama ollama pull qwen3.5:latest
docker compose -f docker-compose.selfhost.yml exec ollama ollama pull mxbai-embed-large
```

Both provisioning scripts are idempotent — re-running them when the values are
already in the `.env` is a no-op.

## Verify the substrate

`make selfhost` runs these checks for you and fails loudly if either the api or
the MCP discovery doc never returns 200. To verify by hand:

```bash
# DB + API liveness.
curl -fsS http://localhost:4000/health

# The MCP connect surface is live (these 200 only when MCP_OAUTH_ENABLED=true and
# a signing key is configured — i.e. after step 3):
curl -fsS http://localhost:4000/.well-known/oauth-authorization-server | head -c 400
curl -fsS http://localhost:4000/.well-known/oauth-protected-resource   | head -c 400
curl -fsS http://localhost:4000/.well-known/jwks.json                  | head -c 400
```

The `oauth-authorization-server` document advertises the `authorize` / `token` /
`register` endpoints (PKCE S256). Point an MCP client (Claude, Cursor, a CLI) at
`http://<your-host>:4000/mcp`; it discovers the AS via the `.well-known` docs,
runs the OAuth flow, and then issues `tools/list` / `tools/call` against the
brain. The SPA is at `http://localhost:5173`.

To confirm the DB schema landed:

```bash
docker compose -f docker-compose.selfhost.yml exec db \
  psql -U connectai -d connectai -c '\dt' | head
```

## How this maps to the managed cloud (no divergence)

- **Schema**: same `packages/database` Prisma schema + migrations + manual SQL,
  applied by the same api image on boot. The self-host DB is byte-identical to
  cloud.
- **MCP layer**: same `apps/api/src/routes/mcp/**` code. The only difference is
  configuration — cloud sources `MCP_OAUTH_SIGNING_JWK` from its vault; here the
  provisioning script writes it to your `.env`. Both run the AS dark until enabled.
- **Inference**: cloud uses the Vercel AI Gateway; self-host defaults to bundled
  Ollama. Set `COBRAIN_INFERENCE_PROVIDER` to a non-`ollama` value and provide
  `AI_GATEWAY_API_KEY` to use a hosted model instead.

## Teardown

```bash
make selfhost-down                                          # keep data volumes
make selfhost-nuke                                          # also drop volumes (DESTROYS the brain DB)
# equivalently:
docker compose -f docker-compose.selfhost.yml down          # keep data volumes
docker compose -f docker-compose.selfhost.yml down -v       # also drop volumes (DESTROYS the brain DB)
```
