<div align="center">

# ConnectAI

**The self-improving company OS.** Connect the tools a business already uses, derive a durable company brain, and run a continuous agent loop that proposes the next action, with the owner approving each one by one tap, and learns from every edit.

[![License: BSL 1.1](https://img.shields.io/badge/license-BSL%201.1-blue.svg)](./LICENSE)
[![Source available](https://img.shields.io/badge/source-available-informational.svg)](#licensing)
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

## Licensing

ConnectAI is a commercial product with published source under the [Business Source License 1.1](./LICENSE).

- **Read, modify, and evaluate the source freely.** Development, testing, and evaluation use need no license.
- **Production use requires a paid license.** Any production use of ConnectAI, whether on our cloud or self-hosted, requires a commercial license or subscription. (The BSL Additional Use Grant is set to "None".)
- **It converts to Apache-2.0** on the Change Date (`2030-06-09` for the current version), at which point it becomes fully open source.

The simplest way to run ConnectAI in production is our **managed cloud**: we run it for you. For cloud, self-hosted, or enterprise licensing, contact `joi@stafr.app` or `sebastian@stafr.app`.

## Self-hosting & enterprise

Self-hosted and on-prem deployment is available under a commercial license. The repository ships a production-faithful self-host stack (`docker-compose.selfhost.yml`, with a bundled Infisical vault and optional local Ollama inference) used for licensed deployments; running it in production requires a license (see [Licensing](#licensing)). To discuss self-hosted, on-prem, or enterprise deployment, contact `joi@stafr.app` or `sebastian@stafr.app`.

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

### Demo

Want to see the brain answer cross-functional questions without wiring your own accounts? Seed a fictional company (AsterOps) across 10 connectors (Gmail, Calendar, Slack, Granola, Notion, Linear, GitHub, HubSpot, Stripe, Intercom) through the real ingest pipeline, then prove the brain answers grounded questions over it. See [`DEMO.md`](./DEMO.md) for the full runbook (prerequisites, local-model config, connecting your own agents).

```bash
npm run demo:seed   # reset + ingest the 10 connectors into the self-host Postgres
npm run demo:prove  # run the cross-functional scenarios + the brain MCP checks
```

### Adding a connector

Connectors conform to the `@connectai/connectors-core` contract and register into the loop with no change to the loop itself. The `buildConnector` workflow (see `.claude/skills/buildConnector`) scaffolds one from an app name. The connector emits `rawChunks` (governed-raw windowed text); the brain pipeline handles synthesis, embedding, and retrieval.

## Documentation

- [`DEMO.md`](./DEMO.md) — seed a fictional company across 10 connectors and watch the brain answer cross-functional questions
- [`CONTRIBUTING.md`](./CONTRIBUTING.md) — dev setup, the build loop, PR conventions
- [`CLAUDE.md`](./CLAUDE.md) — repo conventions and the required-reading map
- [`.claude/rules/database.md`](./.claude/rules/database.md) — the binding governed-raw data rules
- [`planning/`](./planning/) — the thesis, architecture, ERD, roadmap, and engineering decision log

## License

[Business Source License 1.1](./LICENSE). Converts to Apache-2.0 on the Change Date. © 2026 ConnectAI.
