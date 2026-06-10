<div align="center">

# ConnectAI

**The self-improving company OS.** Connect the tools a business already uses, derive a durable company brain, and run a continuous agent loop that proposes the next action, with the owner approving each one by one tap, and learns from every edit.

[![License: BSL 1.1](https://img.shields.io/badge/license-BSL%201.1-blue.svg)](./LICENSE)
[![Self-host](https://img.shields.io/badge/self--host-docker%20compose-2496ED.svg)](#self-host)
[![Status: alpha](https://img.shields.io/badge/status-alpha-orange.svg)](#status)

</div>

---

ConnectAI connects a company's tools (Gmail, Calendar, Slack, meeting notes, the CRM, the helpdesk, the accounting system), synthesizes them into a **company brain** you can query, and runs continuous agents that notice what matters and draft the next external action. Nothing mutates the outside world without an explicit, one-tap approval, and every edit the owner makes teaches the system their voice.

It is **not** a co-pilot bolted onto one tool, **not** a discrete task-runner, and **not** a workflow builder. The durable assets are the connections, the derived-and-governed company brain, the action ledger, and the learning state. The source systems stay the systems of record.

## The loop

```
  sense  ──▶  derive  ──▶  reason  ──▶  propose  ──▶  act  ──▶  learn
   │           │            │            │            │          │
 connected   company      what         insight +    on owner   from the
 tools       brain        matters      drafted      approval   owner's edits
 (ingest)   (synthesis)   now          action       (one tap)
   ▲                                                              │
   └──────────────────────────────────────────────────────────────┘
```

The owner stays at the edge: ConnectAI surfaces signals one proposed action at a time; the owner approves, edits, rejects, or snoozes; the result is recorded in an append-only, hash-chained ledger; and meaningful brain updates are proposed back for review.

## Architecture

A Turborepo + npm-workspaces monorepo.

| Path | What it is |
|------|-----------|
| `apps/api` | Fastify REST API: connections, query, propose/approve, ledger, OAuth callbacks |
| `apps/loop-svc` | pg-boss worker: per-connection sync, progressive cold-start backfill, insight + health passes |
| `apps/web` | Vite + React SPA: the owner-facing Signals feed, Brain, and Connections surfaces |
| `packages/database` | Prisma schema + the pgvector brain store (1024-dim embeddings, HNSW, RLS) |
| `packages/inference` | The single inference chokepoint: text + embeddings, local (Ollama) or hosted |
| `packages/connections` | The 17 source connectors (see below) |
| `packages/connectors-core` | The connector contract + registry every connector conforms to |
| `packages/vault` | Credential vault (Infisical, or a local AES-256-GCM file fallback in dev) |
| `packages/tool-bus`, `packages/result` | Action dispatch + a typed Result helper |

**Privacy posture: governed-raw.** ConnectAI durably stores chunked raw provider content, per-workspace, encrypted at rest in a key-separated zone, so retrieval runs over the full substrate rather than a lossy distillation. The trust claim is *encrypted, workspace-isolated, never trained on, retention you control, one-tap purgeable*, not *we never hold your raw*. The binding rule is [`.claude/rules/database.md`](./.claude/rules/database.md).

### Connectors

Gmail · Google Calendar · Microsoft 365 · Slack · Discord · Notion · Granola · Zoom · Linear · Jira · GitHub · HubSpot · Attio · Intercom · Calendly · Stripe · QuickBooks Online

## Status

Alpha. The full loop runs end to end (ingest → brain → query → propose → approve → real send → ledger) on live accounts, and the connectors above are wired against the shared contract. Interfaces still move week to week. The strategy and the data model live in [`planning/`](./planning/) (start with `SELF_IMPROVING_COMPANY_PIVOT.md` and `ERD.md`).

## Open core

ConnectAI is **source-available under the [Business Source License 1.1](./LICENSE)**, the same model Redis (historically), CockroachDB, and Sentry use.

- **Self-host it for free** to run your own business or internal operations. Self-hosting is permitted production use.
- **You may not** offer ConnectAI to third parties as a competing hosted or managed service.
- **It converts to Apache-2.0** four years after each version's release (Change Date `2030-06-09` for the current version). The code becomes fully open source on a timer.
- A **managed cloud** (we run it for you) and **enterprise** options exist for teams that don't want to operate it. For commercial licensing, contact `joi@stafr.app` or `sebastian@stafr.app`.

## Self-host

The self-host stack is production-faithful: the app talks to a bundled Infisical vault exactly as the managed cloud does, so credential plaintext lives only in the vault and never in the brain DB. One `docker compose` file brings up Postgres (pgvector), the vault, the API, the loop worker, the web app, and a local Ollama for fully-offline inference.

### Prerequisites

- **Docker** + the Compose plugin
- **`python3`, `curl`, `openssl`** on PATH (the one-time vault provisioning step uses them)
- A **Firebase project** (free). ConnectAI currently verifies every request through Firebase Authentication; pluggable / self-hosted auth is on the roadmap. You need a project's service-account JSON (API side) and web config (SPA side).

### Quick start

```bash
# 1. Configure
cp deploy/selfhost/.env.example deploy/selfhost/.env
#    Edit deploy/selfhost/.env: set the Postgres password, the two Infisical
#    secrets (openssl rand -hex 16 / -base64 32), your Firebase values, and the
#    OAuth app credentials for the providers you want to connect.

# 2. Bring up the vault first
docker compose -f docker-compose.selfhost.yml up -d infisical

# 3. Provision the vault machine identity (writes INFISICAL_* into your .env)
./scripts/selfhost/provision-infisical.sh

# 4. Bring up the whole stack
docker compose -f docker-compose.selfhost.yml up -d

# 5. Pull the local inference models (first run only)
docker compose -f docker-compose.selfhost.yml exec ollama ollama pull qwen3.5:latest
docker compose -f docker-compose.selfhost.yml exec ollama ollama pull mxbai-embed-large
```

Then open the web app at **http://localhost:5173** (API at **http://localhost:4000**, vault UI at **http://localhost:8082**).

### Inference: local or hosted

The default is the bundled **Ollama** service: fully offline, no external key, using `qwen3.5:latest` for text and `mxbai-embed-large` for the 1024-dim embeddings the brain schema pins. To use a hosted model instead, remove the `ollama` service, set `COBRAIN_INFERENCE_PROVIDER` to a non-`ollama` value, and provide a `AI_GATEWAY_API_KEY` (one Vercel AI Gateway key serves both `anthropic/*` text and `openai/*` embeddings).

### Notes

- **No app Redis.** The durable queue (pg-boss) runs inside the app Postgres in its own `pgboss` schema. The Redis in the compose belongs to Infisical only.
- **Billing is off by default.** Leave `BILLING_ENABLED` unset to run with no paywall. Stripe is wired but opt-in.
- **The vault provisioning step is one-time.** `provision-infisical.sh` is idempotent and skips if the `INFISICAL_*` values are already filled in.

## Local development

For contributing (running the apps from source with hot reload), the repo ships a one-command dev stack that boots everything in Docker and starts the API + web dev servers. See [`CONTRIBUTING.md`](./CONTRIBUTING.md) for the full setup.

```bash
nvm use            # Node 22 (see .nvmrc)
npm install        # installs + links the @connectai/* workspaces
npm run dev:stack  # boots postgres, redis, infisical, the firebase emulator, api, web; Ctrl+C tears it down
```

| Service | Port | URL |
|---------|------|-----|
| api (Fastify) | 4000 | http://localhost:4000 (`/health`) |
| web (Vite) | 5173 | http://localhost:5173 |
| postgres (pgvector) | 5432 | `postgresql://postgres:postgres@127.0.0.1:5432/cobrain_dev` |
| infisical | 8082 | http://localhost:8082 |

Local dev defaults to Ollama for inference (`COBRAIN_INFERENCE_PROVIDER=ollama`), so the brain runs with no hosted key. Start `ollama serve` separately and pull `qwen3.5:latest` + `mxbai-embed-large`.

> The Postgres image **must** be `pgvector/pgvector:pg16`: the brain schema declares a `vector(1024)` column plus an HNSW index, which vanilla `postgres` lacks.

### Adding a connector

Connectors conform to the `@connectai/connectors-core` contract and register into the loop with no change to the loop itself. The `buildConnector` workflow (see `.claude/skills/buildConnector`) scaffolds one from an app name. The connector emits `rawChunks` (governed-raw windowed text); the brain pipeline handles synthesis, embedding, and retrieval.

## Documentation

- [`CONTRIBUTING.md`](./CONTRIBUTING.md) — dev setup, the build loop, PR conventions
- [`CLAUDE.md`](./CLAUDE.md) — repo conventions and the required-reading map
- [`.claude/rules/database.md`](./.claude/rules/database.md) — the binding governed-raw data rules
- [`planning/`](./planning/) — the thesis, architecture, ERD, roadmap, and engineering decision log

## License

[Business Source License 1.1](./LICENSE). Converts to Apache-2.0 on the Change Date. © 2026 ConnectAI.
