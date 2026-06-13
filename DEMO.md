# ConnectAI demo: a queryable company + agents

Seed a realistic fictional company (**AsterOps**) across 10 connectors, then show the brain answer
cross-functional questions and hand that context to agents. This is the demo behind "level 2 agent
management": connectors feed the brain, the brain gives deep cross-functional context, an agent harness
(Paperclip) orchestrates the action. No em dashes (CLAUDE.md).

## Prerequisites

1. The demo stack running (`docker compose -f docker-compose.selfhost.yml up -d`, or `make selfhost`
   once the self-host kit is on your branch): the API on `:4000`, pgvector on `:5432`, Ollama on `:11434`.
2. **Inference (CON-46):** the LIVE founder demo runs the bounded agent loop against a capable HOSTED
   Claude Sonnet-class model via the ConnectAI gateway, because the small local `qwen3.5` is not
   demo-grade for the loop decider. The blessed path is the default: set `AI_GATEWAY_API_KEY` in the
   demo env (`.env.local` is auto-loaded by the seed/prove scripts; never commit it) and leave
   `COBRAIN_INFERENCE_PROVIDER` unset. Text routes to `anthropic/claude-sonnet-4-6` and embeddings to the
   gateway openai slug, both under that one key. **Offline fallback** (OSS self-hosters, degraded but
   fully local): `COBRAIN_INFERENCE_PROVIDER=ollama` with `ollama pull mxbai-embed-large` (1024-dim
   embeddings) + `ollama pull qwen3.5` (text). Self-hosters who want a capable model use the BYO provider
   path (their own key), not the ConnectAI gateway. Seed and prove MUST use the same provider.

> **Running a live design-partner demo?** Use [DEMO_RUNBOOK.md](DEMO_RUNBOOK.md): the T-15 readiness gate
> (`npm run demo:check` then `npm run demo:prove`), the blessed question set, and the DXEngineer standby /
> failure-recovery playbook for the MCP-connect segment.

## 1. Seed the company

```
npm run demo:seed
```

Resets the demo workspace and drives synthetic AsterOps data through the REAL ingest pipeline (the same
connectors, chunking, embeddings, and derived facts a customer's data goes through), into the demo
Postgres. Result: **38 episodes across all 10 connectors** (Gmail, Calendar, Slack, Granola, Notion,
Linear, GitHub, HubSpot, Stripe, Intercom), every embedding at the pinned 1024 dims (gateway openai on
the blessed path, `mxbai-embed-large` on the offline Ollama fallback). Re-running is clean and
deterministic (`--no-reset` to append). Takes a few minutes (each record is derived + embedded).

## 2. Prove it answers

```
npm run demo:prove
```

- **Scenarios** (`prove-scenarios.ts`): the 5 role questions through the real `ask` path, each grounded +
  cited. The CEO question synthesizes the SSO blocker across Gmail + Slack + Linear + HubSpot.
- **Agent MCP** (`prove-mcp-agent.ts`): against the running `:4000/mcp`, mint a `cmcp_` PAT ->
  `tools/list` (7 read-only tools) -> `search` (cross-functional passages across 7 providers) ->
  `list_sources` (all 10) -> revoke -> 401. This is the interface an agent uses.

## 3. Try it yourself

- **Web:** open the app (`:5173`), Ask: "What is blocking the mobile app launch?", "Which customers are
  at churn risk?", "What do I need to know to close the Acme renewal?"
- **The AsterOps story** the data tells: a Q4 mobile launch gated on an enterprise SSO bug, which also
  gates the $48k Acme renewal; Orion Health is a churn risk after downtime; the Q3 pipeline and MRR.

## 4. Connect your agents

See [planning/specs/agent-demo-substrate/CONNECT_AGENTS.md](planning/specs/agent-demo-substrate/CONNECT_AGENTS.md):
a local Claude agent holds the ConnectAI brain MCP (context) + the Paperclip MCP (orchestration), reads a
ticket, asks the brain, and acts.

## Inference configuration (important)

**The query router ALWAYS runs the bounded agent loop** (CON-45 made the loop the only execution
strategy product-wide; there is no env switch or alternate pipeline). The LIVE web Ask box and the agent-via-MCP `ask` surface
both run the loop; its answer quality depends on the compose model driving the loop decider. Retrieval
(`search`) is reliable regardless of model; only `ask` (the loop) needs a capable model. Three postures:

- **Blessed founder demo (default): hosted gateway, Claude Sonnet-class.** Leave
  `COBRAIN_INFERENCE_PROVIDER` unset and set `AI_GATEWAY_API_KEY` (demo env only). Text routes to
  `anthropic/claude-sonnet-4-6`, embeddings to the gateway openai slug, both under one key. This is the
  config `npm run demo:prove` validates green (CON-46). Runs in cloud deployment mode; it is NOT the
  self-host posture (the self-host privacy guard forbids the ConnectAI gateway, see below).
- **Offline fallback: local Ollama, `qwen3.5`.** `COBRAIN_INFERENCE_PROVIDER=ollama`. Fully offline, no
  key; degraded loop answers are acceptable and expected (the loop is still the only strategy). Use
  `mxbai-embed-large` (1024-dim) for embeddings.
- **Self-host capable: BYO provider.** `COBRAIN_DEPLOYMENT_MODE=selfhost` +
  `COBRAIN_INFERENCE_PROVIDER=byo` + the operator's OWN OpenAI-compatible endpoint/key
  (`BYO_INFERENCE_BASE_URL` + `BYO_INFERENCE_API_KEY` + a Sonnet-capable `BYO_CHAT_MODEL`). The ConnectAI
  gateway (`AI_GATEWAY_API_KEY`) is structurally forbidden in self-host mode.

See `planning/specs/agent-demo-substrate/S4_FINDINGS.md`.

## What this is

- Design + data: `planning/specs/agent-demo-substrate/` (EXECUTION_PLAN, COMPANY_BIBLE, FEASIBILITY,
  S4_FINDINGS, CONNECT_AGENTS).
- Seed code: `scripts/dev/demo-seed/` (framework + the 10 connector seeds via an in-process synthetic
  fetch into the real transports). Tracking issue: #239.
