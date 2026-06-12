<div align="center">

# ConnectAI

**A self-hostable company-brain database and MCP server.** Connect the tools a business already uses, derive a durable, governed company brain in Postgres, and expose it to any agent or app over the Model Context Protocol. You stand up the substrate; you build on top of it.

[![License: BSL 1.1](https://img.shields.io/badge/license-BSL%201.1-blue.svg)](./LICENSE)
[![Source available](https://img.shields.io/badge/source-available-informational.svg)](#licensing)
[![Status: alpha](https://img.shields.io/badge/status-alpha-orange.svg)](#status)

</div>

---

ConnectAI is infrastructure other systems build on top of. It connects a company's tools (Gmail, Calendar, Slack, meeting notes, the CRM, the helpdesk, the accounting system), synthesizes them into a **company brain** held in Postgres, and serves that brain to agents and applications through an **MCP server** with auth, consent, retention, and a hard governed-raw egress boundary. The two durable assets are the **database** (the governed-raw brain plus the derived layer over it) and the **MCP interaction layer** that lets anything query and act on it.

You can run the whole substrate yourself. The repository ships a production-faithful self-host stack, and the same DB + MCP core powers our managed cloud. The source systems stay the systems of record; ConnectAI is the queryable, governed layer over them.

> **Positioning note (2026-06-12).** The current product direction is this self-hostable infrastructure: the governed-raw company-brain **database** plus the **MCP server** over it. The continuous "self-improving company OS" loop (sense, derive, reason, propose, act, learn: the Signals feed, one-tap approvals, learning diffs) is now a **proof-of-concept reference app** that runs on the substrate, not the near-term product. Proactive insight and signal generation and "next action" prompting are deferred. The hosted loop keeps running as that PoC demo; it is not being removed.

## The substrate (the product)

Two layers, both self-hostable, both shared with the managed cloud.

### 1. The governed-raw company-brain database

`packages/database` is the durable core: a Prisma schema over Postgres with the `pgvector` extension. It holds chunked raw provider content per workspace, encrypted at rest in a key-separated zone, with Postgres full-text search and a `vector(1024)` HNSW index over the raw, plus a derived layer (facts, summaries, entities, relations, procedural records) as enrichment on top. Row-level security isolates every workspace; retention is controlled and one-tap purgeable. This is the company brain: query it semantically, across sources, and across time.

### 2. The MCP interaction layer

`apps/api` exposes the brain over the Model Context Protocol so any agent or app can use it: tool discovery, a search tool over the brain, OAuth 2.1 with PKCE and personal access tokens, per-principal consent, rate limiting, an audit trail, and a **raw-egress boundary** that governs whether raw content can ever leave the substrate. This is how larger agent harnesses, copilots, and apps build on ConnectAI without touching the database directly.

**Privacy posture: governed-raw.** ConnectAI durably stores chunked raw provider content, per-workspace, encrypted at rest in a key-separated zone, so retrieval runs over the full substrate rather than a lossy distillation. The trust claim is *encrypted, workspace-isolated, never trained on, retention you control, one-tap purgeable*, not *we never hold your raw*. The binding rule is [`.claude/rules/database.md`](./.claude/rules/database.md), and the MCP raw-egress boundary enforces it at the edge.

### Connectors

The brain is fed by connectors that conform to a shared contract and emit governed-raw windowed text; the brain pipeline handles synthesis, embedding, and retrieval.

Gmail · Google Calendar · Microsoft 365 · Slack · Discord · Notion · Granola · Zoom · Linear · Jira · GitHub · HubSpot · Attio · Intercom · Calendly · Stripe · QuickBooks Online

## The reference PoC: the continuous loop

The hosted `apps/web` app is a **proof-of-concept reference application** built on the substrate, not the product direction. It demonstrates what a system on top of the DB + MCP core can do: a continuous per-business agent loop.

```
  sense  ──▶  derive  ──▶  reason  ──▶  propose  ──▶  act  ──▶  learn
   │           │            │            │            │          │
 connected   company      what         insight +    on owner   from the
 tools       brain        matters      drafted      approval   owner's edits
 (ingest)   (synthesis)   now          action       (one tap)
   ▲                                                              │
   └──────────────────────────────────────────────────────────────┘
```

In the PoC, the owner stays at the edge: it surfaces signals one proposed action at a time; the owner approves, edits, rejects, or snoozes; the result is recorded in an append-only, hash-chained ledger; and meaningful brain updates are proposed back for review. It runs end to end on live accounts and is kept as a working demo. We are not investing further in signal-for-insight generation or in prompting the owner to act; that framing is deferred, not the headline.

## Architecture

A Turborepo + npm-workspaces monorepo. The substrate is `packages/database` plus the `apps/api` MCP surface; the rest feeds or demonstrates it.

| Path | What it is | Role |
|------|-----------|------|
| `packages/database` | Prisma schema + the pgvector brain store (1024-dim embeddings, HNSW, RLS, governed-raw zone) | **Substrate** |
| `apps/api` | Fastify REST API + the **MCP server** (tools, OAuth, consent, audit, raw-egress boundary), connections, query, ledger | **Substrate** |
| `packages/inference` | The single inference chokepoint: text + embeddings, local (Ollama) or hosted | Substrate support |
| `packages/connections` | The 17 source connectors (see above) | Feeds the brain |
| `packages/connectors-core` | The connector contract + registry every connector conforms to | Feeds the brain |
| `packages/vault` | Credential vault (Infisical, or a local AES-256-GCM file fallback in dev) | Substrate support |
| `packages/tool-bus`, `packages/result` | Action dispatch + a typed Result helper | Substrate support |
| `apps/loop-svc` | pg-boss worker: per-connection sync, progressive cold-start backfill, insight + health passes | Ingest + PoC loop |
| `apps/web` | Vite + React SPA: the owner-facing Signals, Brain, and Connections surfaces | **Reference PoC** |

## Status

Alpha. The DB + MCP substrate runs, and the reference loop runs end to end (ingest → brain → query → propose → approve → real send → ledger) on live accounts; the connectors above are wired against the shared contract. Interfaces still move week to week. The strategy and the data model live in [`planning/`](./planning/) (start with `SELF_IMPROVING_COMPANY_PIVOT.md` and `ERD.md`; note the positioning banners at the top of the headline planning docs).

## Licensing

ConnectAI is a commercial product with published source under the [Business Source License 1.1](./LICENSE).

- **Read, modify, and evaluate the source freely.** Development, testing, and evaluation use need no license.
- **Production use requires a paid license.** Any production use of ConnectAI, whether on our cloud or self-hosted, requires a commercial license or subscription. (The BSL Additional Use Grant is set to "None".)
- **It converts to Apache-2.0** on the Change Date (`2030-06-09` for the current version), at which point it becomes fully open source.

The simplest way to run ConnectAI in production is our **managed cloud**: we run the same DB + MCP core for you. For cloud, self-hosted, or enterprise licensing, contact `joi@stafr.app` or `sebastian@stafr.app`.

## Self-hosting & enterprise

Self-hosting the substrate is first-class: the self-hosted DB + MCP core is the **same** core the managed cloud runs, not a side artifact. The repository ships a production-faithful self-host stack (`docker-compose.selfhost.yml`, with a bundled Infisical vault and optional local Ollama inference) used for licensed deployments; running it in production requires a license (see [Licensing](#licensing)). To discuss self-hosted, on-prem, or enterprise deployment, contact `joi@stafr.app` or `sebastian@stafr.app`.

## Local development

For contributing (running the apps from source with hot reload), the repo ships a one-command dev stack that boots everything in Docker and starts the API + web dev servers. See [`CONTRIBUTING.md`](./CONTRIBUTING.md) for the full setup.

```bash
nvm use            # Node 22 (see .nvmrc)
npm install        # installs + links the @connectai/* workspaces
npm run dev:stack  # boots postgres, redis, infisical, the firebase emulator, api, web; Ctrl+C tears it down
```

| Service | Port | URL |
|---------|------|-----|
| api (Fastify + MCP) | 4000 | http://localhost:4000 (`/health`) |
| web (Vite) | 5173 | http://localhost:5173 |
| postgres (pgvector) | 5432 | `postgresql://postgres:postgres@127.0.0.1:5432/cobrain_dev` |
| infisical | 8082 | http://localhost:8082 |

Local dev defaults to Ollama for inference (`COBRAIN_INFERENCE_PROVIDER=ollama`), so the brain runs with no hosted key. Start `ollama serve` separately and pull `qwen3.5:latest` + `mxbai-embed-large`.

> The Postgres image **must** be `pgvector/pgvector:pg16`: the brain schema declares a `vector(1024)` column plus an HNSW index, which vanilla `postgres` lacks.

### Adding a connector

Connectors conform to the `@connectai/connectors-core` contract and register into the ingest pipeline with no change to it. The `buildConnector` workflow (see `.claude/skills/buildConnector`) scaffolds one from an app name. The connector emits `rawChunks` (governed-raw windowed text); the brain pipeline handles synthesis, embedding, and retrieval.

## Documentation

- [`CONTRIBUTING.md`](./CONTRIBUTING.md) — dev setup, the build loop, PR conventions
- [`CLAUDE.md`](./CLAUDE.md) — repo conventions and the required-reading map
- [`.claude/rules/database.md`](./.claude/rules/database.md) — the binding governed-raw data rules
- [`planning/`](./planning/) — the thesis, architecture, ERD, roadmap, and engineering decision log

## License

[Business Source License 1.1](./LICENSE). Converts to Apache-2.0 on the Change Date. © 2026 ConnectAI.
