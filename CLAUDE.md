# CLAUDE.md: ConnectAI

> A self-hostable company-brain **database** (governed-raw Postgres + pgvector) plus an **MCP server** over it. Connect a business's tools, derive a durable governed brain, and serve it to any agent or app over MCP. The continuous propose-act loop is a reference PoC on top, not the headline product.

This repo is in alpha: the DB + MCP substrate runs, and MVP-0 (Connected + Queryable) runs end to end on live accounts. It is a Turborepo + npm-workspaces monorepo (`apps/api` Fastify + the MCP server, `apps/loop-svc` pg-boss worker, `apps/web` Vite+React, `packages/*` for database/inference/connections/vault/tool-bus), with 200+ test files. The source of truth for direction still lives in `planning/`; this file and `.claude/rules/` are the binding conventions.

> **Positioning note (2026-06-12, board directive).** The current product direction is **self-hostable infrastructure**: the governed-raw company-brain **database** (`packages/database`) plus the **MCP interaction layer** (`apps/api/src/routes/mcp/`) that agents and apps build on. The "self-improving company OS" loop (sense, derive, reason, propose, act, learn: the Signals feed, one-tap approvals, learning diffs) is now a **proof-of-concept reference app** running on that substrate. Proactive insight/signal generation and "next action" prompting are deferred, not the near-term product. The hosted loop stays as a working PoC demo; do not remove it. When working in this repo, treat `packages/database` and the `apps/api` MCP surface as the product core; treat `apps/web` and the loop/insight passes as the reference PoC.

## What ConnectAI is

The product is the substrate, in two layers:

- **The governed-raw company-brain database** (`packages/database`): chunked raw provider content per workspace, encrypted at rest in a key-separated zone, with Postgres FTS and a `vector(1024)` HNSW index over the raw, plus a derived layer (facts, summaries, entities, relations, procedural records) as enrichment. RLS isolates every workspace; retention is controlled and one-tap purgeable.
- **The MCP interaction layer** (`apps/api/src/routes/mcp/`): tool discovery, a search tool over the brain, OAuth 2.1 (PKCE + PATs), per-principal consent, rate limiting, an audit trail, and a raw-egress boundary that enforces `.claude/rules/database.md` at the edge. This is how larger agents and apps build on the brain.

On top of the substrate, the **reference PoC** runs a continuous agent loop per business: sense (ingest connected tools) → derive (synthesize the brain) → reason → propose (insight + drafted action) → act (on one-tap approval) → learn (from the owner's edits). The owner is the human at the edge; nothing mutating happens without approval. This loop is the demo, not the direction.

It is **not** a discrete task-runner, **not** a co-pilot, and **not** a workflow builder. The durable assets are the connection sessions, the governed-raw company brain, the action ledger, and the learning state. ConnectAI deliberately does not own a normalized per-vendor record mirror: the source systems stay the systems of record.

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
- Lift hardened code (vault, Gmail connector) from the `crew-workforce` Stafr codebase; rebuild the agent loop. The pivot doc has the exact keep/rebuild table with file paths.
- Privacy posture is GOVERNED-RAW DEFAULT (founder decision, 2026-06-05): ConnectAI durably stores chunked raw provider content, per-workspace, encrypted at rest in a key-separated zone, retention-controlled and one-tap purgeable. The authoritative, binding rule is `.claude/rules/database.md`; follow it for every durable table. (This supersedes the prior derived-durable, raw-ephemeral posture.)
- Answer posture is BEST-EFFORT-WITH-CAVEAT (founder decision D1, 2026-06-10; floor rethink 2026-06-11): the query system surfaces more information rather than silently declining. When retrieval returns any related candidate over a connected source, it gives a best-effort answer carrying a visible, accessible CAVEAT; it declines honestly only when the question is GENUINELY off-topic. That "genuinely off-topic" judgment is the COMPOSE MODEL's (its INSUFFICIENT_EVIDENCE signal), NOT an absolute cosine-similarity threshold: the prior thin-relevance floor was calibrated for one embedder (mxbai) and silently declined related-but-thin content on the production embedder (openai-3-small@1024), so it was removed (2026-06-11). The FAITHFULNESS GATE (every cited id must exist in the retrieved set) remains the hard anti-fabrication floor (best-effort never means fabricate), the caveat is load-bearing UI (not a footnote), and `connected.length === 0` stays the one inviolable hard decline. The rethink design is in `planning/specs/relevance-floor-llm-arbiter/DESIGN.md` (supersedes the floor-calibration part of `planning/specs/query-usability-redirection/S3_CAVEAT_DESIGN.md`). (Handled like the governed-raw flip: a deliberate, dated posture change, not a silent one.)
