# CLAUDE.md: ConnectAI

> Self-hostable company-brain infrastructure: a governed-raw **database** plus an **MCP server** that agents and apps build on. Connect a business's tools, derive a durable company brain, and serve it to any agent over MCP. The continuous "self-improving company OS" loop is a reference proof-of-concept on that substrate, not the product direction.

This repo is in alpha: the substrate (Connected + Queryable brain, plus the read-only MCP server) runs end to end on live accounts. It is a Turborepo + npm-workspaces monorepo (`apps/api` Fastify, `apps/loop-svc` pg-boss worker, `apps/web` Vite+React, `packages/*` for database/inference/connections/vault/tool-bus), with 200+ test files. The source of truth for direction still lives in `planning/` (read the positioning notes at the top of the headline docs); this file and `.claude/rules/` are the binding conventions.

## What ConnectAI is

**The product is the substrate.** Two parts, both self-hostable:

- **The database** (`packages/database`): the governed-raw, per-workspace company brain in Postgres + pgvector (1024-dim embeddings, HNSW, RLS, an append-only ledger). Connectors ingest the tools a business already uses; the brain pipeline synthesizes, embeds, and serves retrieval over the full substrate.
- **The MCP server** (`apps/api/src/routes/mcp`): a remote, OAuth-authenticated, read-only Model Context Protocol endpoint (Streamable HTTP `POST /mcp`) that lets a workspace owner point their own agent (Claude, Cursor, a CLI, an app) at their brain, RLS-scoped to their workspace.

**The reference proof-of-concept** is the continuous agent loop per business: sense (ingest connected tools) → derive (synthesize a company brain) → reason → propose (insight + drafted action) → act (on one-tap approval) → learn (from the owner's edits). The owner is the human at the edge; nothing mutating happens without approval. It runs as the live hosted demo. Treat it as a PoC built on the substrate; signal/insight generation and proactive next-action prompting are deferred as a product direction. Do not delete it; the live SaaS stays as-is.

ConnectAI is **not** a discrete task-runner, **not** a co-pilot, and **not** a workflow builder. The durable assets are the connection sessions, the derived company brain (the database), the MCP surface over it, the action ledger, and the learning state. ConnectAI deliberately does not own a normalized per-vendor record mirror: the source systems stay the systems of record.

## Required reading (in order)

| Doc | What it covers |
|-----|----------------|
| `planning/SELF_IMPROVING_COMPANY_REFRAME.md` | The thesis and where the opportunity sits |
| `planning/SELF_IMPROVING_COMPANY_PIVOT.md` | Architecture, keep-vs-rebuild, connection model, MVP, workstreams |
| `planning/COMPETITIVE_LANDSCAPE.md` | Competitive field and the white space |
| `planning/PRODUCT_ROADMAP.md` | Versioned releases, success criteria, north-star metrics |
| `planning/PRODUCT_SPEC.md` | Product details: user, principles, surfaces, MVP features |
| `planning/GO_TO_MARKET.md` | Segments, positioning, launch |
| `planning/BUSINESS_PLAN.md` | Business model (deferred), market, cost structure |
| `planning/ERD.md` | Proposed (pre-code) core data model |
| `planning/ENGINEERING_ROADMAP.md` | Granular engineering decisions: the brain pipeline (ingest, synthesize, intent query) |

## Conventions

- **No em dashes in prose.** Use commas, colons, periods, or parentheses.
- Demo substrate: `npm run demo:seed` (then `npm run demo:prove`) seeds a fictional company (AsterOps) across 10 connectors through the real ingest pipeline (Ollama embeddings, 38 episodes), then proves it queryable over the real `ask` path plus a brain-MCP-for-agents interface. The seed lives in `scripts/dev/demo-seed/`; see `DEMO.md` and the design docs in `planning/specs/agent-demo-substrate/` (EXECUTION_PLAN, COMPANY_BIBLE, FEASIBILITY, S4_FINDINGS, CONNECT_AGENTS).
- Lift hardened code (vault, Gmail connector) from the `crew-workforce` Stafr codebase; rebuild the agent loop. The pivot doc has the exact keep/rebuild table with file paths.
- Privacy posture is GOVERNED-RAW DEFAULT (founder decision, 2026-06-05): ConnectAI durably stores chunked raw provider content, per-workspace, encrypted at rest in a key-separated zone, retention-controlled and one-tap purgeable. The authoritative, binding rule is `.claude/rules/database.md`; follow it for every durable table. (This supersedes the prior derived-durable, raw-ephemeral posture.)
- MCP egress is UNGATED (founder decision, 2026-06-19; `.claude/rules/database.md` section 8): the read-only MCP tools always return governed-raw chunk text + per-source snippets to the authenticated, workspace-scoped owner agent (the owner reading their own data). This is an EGRESS change only, the storage story is unchanged (still encrypted, RLS-isolated, retention-controlled, purgeable). It removes the prior `mcpRawEgress`/`MCP_RAW_EGRESS_PROD_ENABLED` withholding, and it follows the removal of the MCP `ask` tool (the one tool that ran ConnectAI's own inference): the MCP server is now inference-free and the calling agent composes over the returned substrate. Handled like the governed-raw flip: a deliberate, dated posture change, not a silent one.
- Answer posture is BEST-EFFORT-WITH-CAVEAT (founder decision D1, 2026-06-10; floor rethink 2026-06-11): the query system surfaces more information rather than silently declining. When retrieval returns any related candidate over a connected source, it gives a best-effort answer carrying a visible, accessible CAVEAT; it declines honestly only when the question is GENUINELY off-topic. That "genuinely off-topic" judgment is the COMPOSE MODEL's (its INSUFFICIENT_EVIDENCE signal), NOT an absolute cosine-similarity threshold: the prior thin-relevance floor was calibrated for one embedder (mxbai) and silently declined related-but-thin content on the production embedder (openai-3-small@1024), so it was removed (2026-06-11). The FAITHFULNESS GATE (every cited id must exist in the retrieved set) remains the hard anti-fabrication floor (best-effort never means fabricate), the caveat is load-bearing UI (not a footnote), and `connected.length === 0` stays the one inviolable hard decline. The rethink design is in `planning/specs/relevance-floor-llm-arbiter/DESIGN.md` (supersedes the floor-calibration part of `planning/specs/query-usability-redirection/S3_CAVEAT_DESIGN.md`). (Handled like the governed-raw flip: a deliberate, dated posture change, not a silent one.)
