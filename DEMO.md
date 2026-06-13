# ConnectAI demo: a queryable company + agents

Seed a realistic fictional company (**AsterOps**) across 10 connectors, then show the brain answer
cross-functional questions and hand that context to agents. This is the demo behind "level 2 agent
management": connectors feed the brain, the brain gives deep cross-functional context, an agent harness
(Paperclip) orchestrates the action. No em dashes (CLAUDE.md).

## Prerequisites

1. The self-host stack running (`docker compose -f docker-compose.selfhost.yml up -d`, or `make selfhost`
   once the self-host kit is on your branch): the API on `:4000`, pgvector on `:5432`, Ollama on `:11434`.
2. Ollama models pulled: `ollama pull mxbai-embed-large` (1024-dim embeddings, required) plus a compose
   (TEXT) model. The seed and proofs default to `qwen3.5` (`scripts/dev/demo-seed/demo-env.ts`), which is
   **pipeline-proof only**; for a reliable live `ask` you must point the compose model at the stronger
   model described in "Local-model configuration" below. Override any default with a real env var.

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

> **Positioning (CON-40):** the live ConnectAI cloud demo runs on hosted models; OSS self-host runs your
> own capable local model or your own BYO endpoint, never ConnectAI's hosted gateway. The self-host
> inference guard rejects the ConnectAI gateway so a self-host demo never misrepresents reliability as
> ours-on-our-bill.

The query router always runs the bounded agent loop: the LIVE web Ask box and the agent-via-MCP `ask`
surface both drive a multi-step tool loop, and answer quality depends on the compose (TEXT) model. The
two surfaces behave differently:

- **`search` / retrieval is reliable on any model.** The substrate (recall over `mxbai-embed-large@1024`)
  returns the right cross-functional passages regardless of the compose model. The MCP `search`, `list_sources`,
  and the cited passages are demo-grade on stock `qwen3.5`.
- **`ask` / compose needs a capable model.** Driving the agentic loop (decide -> retrieve -> compose ->
  faithfulness gate) is too much for the small local `qwen3.5`: it is **pipeline-proof only** and not
  demo-grade for live `ask`. Reliable `ask` requires a stronger compose model.

**Choose one capable compose path for a live `ask` demo** (keep Ollama `mxbai-embed-large` for EMBEDDINGS
in both, to preserve the 1024-dim brain pin):

1. **Fully local** (preserves the self-host private / no-external-billing positioning, CON-42): pull and
   point the compose model at a larger local model:
   ```
   ollama pull qwen2.5:32b
   # deploy/selfhost/.env  ->  OLLAMA_MODEL=qwen2.5:32b
   ```
   Needs a capable host (~20GB RAM or a GPU). This is the recommended default when the demo machine can
   run it.
2. **BYO hosted** (proven-reliable, lighter hardware): point ConnectAI at YOUR OWN OpenAI-compatible
   endpoint for TEXT (e.g. a Claude Haiku 4.5-class model via your gateway). In `deploy/selfhost/.env`:
   ```
   COBRAIN_INFERENCE_PROVIDER=byo
   BYO_INFERENCE_BASE_URL=https://your-endpoint.example/v1
   BYO_INFERENCE_API_KEY=...
   BYO_CHAT_MODEL=<your capable model>
   # embeddings stay on Ollama mxbai-embed-large (1024-dim)
   ```
   ConnectAI's own hosted gateway is forbidden in self-host mode (the guard rejects it), so the only
   hosted option is your own account or proxy: no ConnectAI-billed path. See `deploy/selfhost/.env.example`.

`npm run demo:check` verifies the configured compose model is present/configured before the demo. See
`planning/specs/agent-demo-substrate/S4_FINDINGS.md` for the measured model-reliability gap.

## What this is

- Design + data: `planning/specs/agent-demo-substrate/` (EXECUTION_PLAN, COMPANY_BIBLE, FEASIBILITY,
  S4_FINDINGS, CONNECT_AGENTS).
- Seed code: `scripts/dev/demo-seed/` (framework + the 10 connector seeds via an in-process synthetic
  fetch into the real transports). Tracking issue: #239.
