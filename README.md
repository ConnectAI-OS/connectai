<div align="center">

# ConnectAI

**A self-hostable company brain you can build on: a governed-raw database plus an MCP server.** Connect the tools a business already uses, derive a durable, queryable company brain, and expose it to any agent or app over the Model Context Protocol. The continuous "self-improving company OS" loop ships too, as a reference proof-of-concept running on the same substrate.

[![License: BSL 1.1](https://img.shields.io/badge/license-BSL%201.1-blue.svg)](./LICENSE)
[![Source available](https://img.shields.io/badge/source-available-informational.svg)](#licensing)
[![Status: alpha](https://img.shields.io/badge/status-alpha-orange.svg)](#status)

</div>

---

ConnectAI connects a company's tools (Gmail, Calendar, Slack, meeting notes, the CRM, the helpdesk, the accounting system) and synthesizes them into a durable, governed **company brain** held in your own Postgres. That brain is the product: a self-hostable substrate other systems build on top of, made of two parts.

1. **The database.** A per-workspace, governed-raw company-brain store (`packages/database`: Postgres + pgvector, 1024-dim embeddings, HNSW, RLS isolation, an append-only ledger). It holds the chunked raw provider content plus the derived brain over it, so retrieval runs over the full substrate rather than a lossy distillation.
2. **The MCP server.** A remote, OAuth-authenticated, read-only Model Context Protocol endpoint (`apps/api/src/routes/mcp`, Streamable HTTP at `POST /mcp`) that lets a workspace owner point their own agent (Claude, Cursor, a CLI, an app you write) at their brain and query it with standard MCP tools, RLS-scoped to their workspace.

You run both yourself (see [Self-hosting](#self-hosting--enterprise)), and you build agents and apps on top. ConnectAI does **not** own a normalized per-vendor record mirror: the source systems stay the systems of record.

## The reference loop (proof-of-concept)

> The continuous "self-improving company OS" loop below is a **reference proof-of-concept** built on the substrate, not the headline product. It runs as our live hosted demo to show what the database and MCP server make possible. Signal/insight generation and proactive "next action" prompting are deferred as a product direction; the substrate is what you adopt today.

ConnectAI also ships a reference app that runs continuous agents on top of the brain: they notice what matters and draft the next external action, with the owner approving each one by one tap and every edit teaching the system their voice. The loop:

```
  sense  ──▶  derive  ──▶  reason  ──▶  propose  ──▶  act  ──▶  learn
   │           │            │            │            │          │
 connected   company      what         insight +    on owner   from the
 tools       brain        matters      drafted      approval   owner's edits
 (ingest)   (synthesis)   now          action       (one tap)
   ▲                                                              │
   └──────────────────────────────────────────────────────────────┘
```

In the reference app the owner stays at the edge: it surfaces signals one proposed action at a time; the owner approves, edits, rejects, or snoozes; the result is recorded in an append-only, hash-chained ledger; and meaningful brain updates are proposed back for review.

## Architecture

A Turborepo + npm-workspaces monorepo. The **substrate** (the product) is the governed-raw brain database plus the MCP server that exposes it; the loop apps are the **reference proof-of-concept** that runs on top.

| Path | What it is | Layer |
|------|-----------|-------|
| `packages/database` | Prisma schema + the pgvector governed-raw brain store (1024-dim embeddings, HNSW, RLS, append-only ledger) | substrate |
| `apps/api` → `routes/mcp` | Remote, OAuth-authenticated, read-only MCP server (Streamable HTTP `POST /mcp`) that exposes the brain to any agent | substrate |
| `packages/connections` / `packages/connectors-core` | The 17 source connectors and the contract + registry they conform to, feeding governed-raw chunks into the brain | substrate |
| `packages/inference` | The single inference chokepoint: text + embeddings, local (Ollama) or hosted | substrate |
| `packages/vault` | Credential vault (Infisical, or a local AES-256-GCM file fallback in dev) | substrate |
| `apps/api` (rest) | Fastify REST API: connections, query, propose/approve, ledger, OAuth callbacks | reference app |
| `apps/loop-svc` | pg-boss worker: per-connection sync, progressive cold-start backfill, insight + health passes | reference app |
| `apps/web` | Vite + React SPA: the owner-facing Signals feed, Brain, and Connections surfaces | reference app |
| `packages/tool-bus`, `packages/result` | Action dispatch + a typed Result helper | reference app |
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

Alpha. The substrate runs end to end on live accounts: connectors ingest into the governed-raw brain (`packages/database`), and the read-only MCP server (`apps/api/src/routes/mcp`) serves OAuth-authenticated, workspace-scoped queries over it to external agents. The reference loop (ingest → brain → query → propose → approve → real send → ledger) also runs end to end as the live hosted demo, but it is a proof-of-concept on the substrate, not the product direction. Interfaces still move week to week. The data model lives in [`planning/ERD.md`](./planning/ERD.md); the strategy docs in [`planning/`](./planning/) carry a positioning note at the top.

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

### Adding a connector

Connectors conform to the `@connectai/connectors-core` contract and register into the loop with no change to the loop itself. The `buildConnector` workflow (see `.claude/skills/buildConnector`) scaffolds one from an app name. The connector emits `rawChunks` (governed-raw windowed text); the brain pipeline handles synthesis, embedding, and retrieval.

## Documentation

- [`CONTRIBUTING.md`](./CONTRIBUTING.md) — dev setup, the build loop, PR conventions
- [`CLAUDE.md`](./CLAUDE.md) — repo conventions and the required-reading map
- [`.claude/rules/database.md`](./.claude/rules/database.md) — the binding governed-raw data rules
- [`planning/`](./planning/) — the thesis, architecture, ERD, roadmap, and engineering decision log

## License

[Business Source License 1.1](./LICENSE). Converts to Apache-2.0 on the Change Date. © 2026 ConnectAI.
