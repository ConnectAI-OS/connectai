# Self-host ConnectAI (DB + MCP substrate)

A production-faithful, single-host deployment of the ConnectAI core: the
company-brain **database** (pgvector Postgres) and the **MCP connect surface**
served by the API, plus the loop worker, the SPA, a bundled Infisical vault, and
optional local Ollama inference.

> Production use requires a commercial license (see the root [README](../../README.md#licensing)).
> This stack is identical to the managed cloud core: the API and loop worker run
> from one merged image built from the **same root `Dockerfile`** (CON-194: the
> `api` and `worker` roles share a single image, selected by `app-entrypoint.sh`),
> so the Prisma schema (`prisma migrate deploy` + manual indexes/views/RLS, run on
> api boot) and the MCP layer are the same code, not a fork.

## What comes up

| Service | Port | What it is |
|---|---|---|
| `db` | 5432 | pgvector Postgres — the company-brain DB (1024-dim embeddings, HNSW, RLS) |
| `api` | 4000 | Fastify API — connections, query, propose/approve, ledger, **and the `/mcp` connect surface** |
| `loop-svc` | 4100 | pg-boss worker — per-connection sync, backfill, insight/health passes |
| `web` | 5173 | the owner-facing SPA |
| `infisical` (+ db, redis) | 8082 | the credential vault (`cred_<id>` plaintext lives only here, never in the brain DB) |
| `ollama` | 11434 | local, offline inference (text + 1024-dim embeddings); optional |

Billing is **off by default** (`BILLING_ENABLED` unset), so the whole product is
open to every workspace on a self-host stand-up — there is no paywall to satisfy.

## Prerequisites

- Docker + Docker Compose.
- Host tools for the two provisioning scripts: `openssl`, `python3`, `curl`.
- A (free) Firebase project for auth (Google + Email/Password sign-in). Pluggable
  self-hosted auth is on the roadmap; today Firebase is required.

## Stand-up

All commands run from the repo root.

```bash
# 1. Create your env from the template, then edit it (secrets + Firebase + the
#    connector OAuth apps you intend to use). Generate the random secrets with the
#    openssl one-liners noted inline in the file.
cp deploy/selfhost/.env.example deploy/selfhost/.env
$EDITOR deploy/selfhost/.env

# 2. Bring up Infisical first and provision a machine identity for the app.
#    (writes INFISICAL_CLIENT_ID/SECRET/PROJECT_ID into deploy/selfhost/.env)
docker compose -f docker-compose.selfhost.yml up -d infisical
./scripts/selfhost/provision-infisical.sh

# 3. Provision the MCP OAuth signing key so the DB + MCP core is reachable.
#    (writes MCP_OAUTH_ENABLED=true + MCP_OAUTH_SIGNING_JWK into deploy/selfhost/.env)
#    Without this the api runs but the MCP connect surface stays dark.
./scripts/selfhost/provision-mcp-oauth.sh

# 4. Bring up the whole stack. The api applies the Prisma migrations + seeds the
#    connector catalog on boot, so the brain schema stands itself up.
docker compose -f docker-compose.selfhost.yml up -d

# 5. If you kept the bundled Ollama (the default), pull the two models once.
docker compose -f docker-compose.selfhost.yml exec ollama ollama pull qwen3.5:latest
docker compose -f docker-compose.selfhost.yml exec ollama ollama pull mxbai-embed-large
```

Both provisioning scripts are idempotent — re-running them when the values are
already in the `.env` is a no-op.

## Verify the substrate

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
docker compose -f docker-compose.selfhost.yml down          # keep data volumes
docker compose -f docker-compose.selfhost.yml down -v       # also drop volumes (DESTROYS the brain DB)
```
