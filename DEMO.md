# ConnectAI demo: a queryable company + agents

Seed a realistic fictional company (**AsterOps**) across 10 connectors, then show the brain answer
cross-functional questions and hand that context to agents. This is the demo behind "level 2 agent
management": connectors feed the brain, the brain gives deep cross-functional context, an agent harness
(Paperclip) orchestrates the action. No em dashes (CLAUDE.md).

## Prerequisites

1. The self-host stack running (`docker compose -f docker-compose.selfhost.yml up -d`, or `make selfhost`
   once the self-host kit is on your branch): the API on `:4000`, pgvector on `:5432`, Ollama on `:11434`.
2. Ollama models pulled: `ollama pull mxbai-embed-large` (1024-dim embeddings) and `ollama pull qwen3.5`
   (text). The seed and proofs default to these (`scripts/dev/demo-seed/demo-env.ts`); override any default
   with a real env var.

> **Running a live design-partner demo?** Use [DEMO_RUNBOOK.md](DEMO_RUNBOOK.md): the T-15 readiness gate
> (`npm run demo:check` then `npm run demo:prove`), the blessed question set, and the DXEngineer standby /
> failure-recovery playbook for the MCP-connect segment.

## 1. Seed the company

```
npm run demo:seed
```

Resets the demo workspace and drives synthetic AsterOps data through the REAL ingest pipeline (the same
connectors, chunking, embeddings, and derived facts a customer's data goes through), into the self-host
Postgres with real Ollama embeddings. Result: **38 episodes across all 10 connectors** (Gmail, Calendar,
Slack, Granola, Notion, Linear, GitHub, HubSpot, Stripe, Intercom), every embedding
`mxbai-embed-large@1024`. Re-running is clean and deterministic (`--no-reset` to append). Takes a few
minutes (Ollama derives each record).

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

## Local-model configuration (important)

The brain's `ask` quality depends on the compose model. With the default local `qwen3.5`:

- **`QUERY_LOOP_MODE=oneshot` is now pinned by default** in `docker-compose.selfhost.yml`'s
  `environment:` for api + loop-svc (CON-25), so the LIVE web Ask box and the agent-via-MCP `ask`
  surface use the same reliable classify-then-retrieve path the proofs validate. The agentic loop is
  unreliable on a small local model; oneshot is far more reliable. Nothing to set for a stock demo. On a
  stronger BYO compose model you can unset it in the compose `environment:` to opt back into the loop.
- **For single-shot reliability, use a stronger compose model** via the self-host BYO-provider path
  (gateway/Anthropic for TEXT + Ollama `mxbai-embed-large` for EMBEDDINGS, or a larger local model such as
  `qwen2.5:32b`). Retrieval (`search`) is reliable regardless; only `ask` (compose) needs the stronger
  model. See `planning/specs/agent-demo-substrate/S4_FINDINGS.md`.

## What this is

- Design + data: `planning/specs/agent-demo-substrate/` (EXECUTION_PLAN, COMPANY_BIBLE, FEASIBILITY,
  S4_FINDINGS, CONNECT_AGENTS).
- Seed code: `scripts/dev/demo-seed/` (framework + the 10 connector seeds via an in-process synthetic
  fetch into the real transports). Tracking issue: #239.
