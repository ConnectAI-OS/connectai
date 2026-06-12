# Epic: Agent-demo substrate (EXECUTION_PLAN)

> Tracking issue: [#239](https://github.com/joi-fairshare/connectai/issues/239). Epic branch: `epic/agent-demo-substrate`.
> This is the orchestrator entry point. Each stage = one PR into the epic branch, built via `/specToProvenPR` (plan, implement TDD, prove in the running app, review-to-zero, merge). No em dashes (CLAUDE.md).

## Why

Make ConnectAI demoable to prospects as **the knowledge base for a company's agents** ("level 2 agent management"): connectors feed the brain, the brain provides deep cross-functional context, and an agent harness (Paperclip) orchestrates cross-functional action against it. The demo lives or dies on synthetic data that is **interconnected across connectors**, ingested through the **real self-host pipeline** so it behaves exactly like a customer's.

See `FEASIBILITY.md` for the Paperclip / MCP integration determination and `COMPANY_BIBLE.md` for the AsterOps data design (the source of truth for entities + cross-connector links).

## Locked decisions (founder, 2026-06-11)

1. **Generation = real ingest pipeline**, not DB-layer seed. Reuse the existing scaffolding (`scripts/dev/mock-provider-e2e.ts`, `scripts/test/provider-mock-server.js`, `scripts/test/mock-fixtures/`). Data lands as durable governed-raw chunks + real Ollama `mxbai-embed-large`@1024 embeddings + derived facts.
2. **Connector breadth = cross-functional 10**: Gmail, Google Calendar, Slack, Granola, Notion, Linear, GitHub, HubSpot, Stripe, Intercom.
3. **Company = AsterOps** (B2B SaaS startup), continuing the existing workspace narrative.
4. **Embedding dim is pinned `vector(1024)`** (`COBRAIN_EMBEDDING_DIM`). Local embedder must be 1024-dim (`mxbai-embed-large` / `bge-m3`); openai-embedded and ollama-embedded vectors are NOT comparable, so the demo runs on a fresh self-host DB re-ingested with Ollama.

## Hard constraint: the correlation IS the product

The same people, deals, projects, customers, and threads MUST recur across connectors so cross-functional queries resolve. Example: "status of the Acme renewal?" should pull the HubSpot deal + the Gmail thread + the Granola call + the Linear blocker + the Stripe invoice. Siloed-but-pretty data fails the demo. `COMPANY_BIBLE.md` is the single registry of entities and their cross-connector appearances; every fixture references it.

## Stages

| Stage | Deliverable | Proof |
|---|---|---|
| **S0** | Spec + `COMPANY_BIBLE.md`: the AsterOps entity registry (people, deals, projects, customers) and the cross-connector link map | doc reviewed; every later fixture cites a bible entity |
| **S1** | Fixture-authoring framework + seed orchestrator: drives all connectors through the REAL ingest into the self-host pgvector + Ollama; idempotent; one command | orchestrator runs end to end on the self-host stack; chunks + 1024-dim embeddings land |
| **S2** | Comms + docs fixtures: Gmail, Calendar, Slack, Granola, Notion | ingested + queryable; `ask` returns grounded cited answers over them |
| **S3** | Eng + GTM + support fixtures: Linear, GitHub, HubSpot, Stripe, Intercom | ingested + queryable; cross-connector entities resolve |
| **S4** | Cross-functional query proof: the 5 demo scenarios each return a grounded, cited answer over the real substrate | live proof per scenario (the brain `ask` + MCP `ask` tool) |
| **S5** | Agent-management wiring: ConnectAI brain MCP + Paperclip + a local Claude agent; resolve the heartbeat / ticket-pickup contract; prove one end-to-end cross-functional task | a Paperclip-dispatched agent completes one task using the brain for context |
| **S6** | Demo runbook + `make demo-seed` one-command bring-up | cold-boot: `make selfhost` + `make demo-seed` -> queryable AsterOps + agent demo |

## Demo scenarios (the S4 acceptance targets)

| Agent role | Query | Brain must correlate |
|---|---|---|
| Sales | "Draft the Acme Q3 renewal email" | HubSpot deal + last Granola call + Gmail thread + open Intercom tickets |
| Support | "Which customers are at churn risk?" | Intercom tickets + sentiment + Stripe usage/billing |
| Eng | "What's blocking the mobile launch?" | Linear issues + GitHub PRs + Granola/Slack decisions |
| Finance | "MRR and deals closing this quarter?" | Stripe + HubSpot pipeline |
| CEO | "Summarize this week across the company" | `whats_changed` across all 10 sources |

## Acceptance (epic -> main gate)

- `make selfhost` + `make demo-seed` seeds the AsterOps substrate across all 10 connectors with real Ollama embeddings, idempotently.
- The 5 demo scenarios each return grounded, cited cross-functional answers via `ask` and the MCP `ask` tool.
- A Paperclip-dispatched local Claude agent completes one cross-functional task using the brain for context.
