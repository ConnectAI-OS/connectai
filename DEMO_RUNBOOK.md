# Demo standby runbook (DXEngineer)

> The operational companion to [DEMO.md](DEMO.md). DEMO.md says how to seed and prove; this is the
> pre-call readiness gate, the blessed question set, and the DXEngineer standby playbook for the
> MCP-connect / self-host segment during live design-partner founder demos. Owner: DXEngineer, dotted
> line to CTO (CON-25). No em dashes (CLAUDE.md).

## 1. T-15 readiness gate (run before every live demo)

One fast health check, then one full proof:

```
npm run demo:check     # ~5s: stack health + workspace seeded (fast preflight)
npm run demo:prove     # ~2-4 min: blessed scenarios green over the real ask path + MCP agent proof
```

Go / no-go:

- **GO** when `demo:check` reports all-green AND `demo:prove` ends `[GATE] PASS: all blessed
  (demo-script) scenarios are demo-grade`.
- **NO-GO** on any `[GATE] FAIL`. The blessed scenarios are exactly the questions the live script asks,
  so a blessed failure means the live call would face-plant. Recover (section 5) before going live.
- The `STRETCH` line (broad "what changed recently?", CON-26) is **non-blocking** and expected to decline
  on the local model. It is not in the script; do not block the demo on it.

If the stack is cold, bring it up first: `docker compose -f docker-compose.selfhost.yml up -d` (or `make
selfhost`), then pull the models (DEMO.md prerequisites), then re-run the gate.

## 2. The blessed question set (ask these live)

These answer reliably, grounded + cited, on the blessed gateway Sonnet path (CON-46):

| Role | Question | Lands |
|------|----------|-------|
| Eng | What is blocking the mobile app launch? | SSO/SAML blocker across Linear + Gmail + Slack |
| Support | Which customers are at churn risk and why? | Orion Health after downtime |
| Sales | What do I need to know to close the Acme renewal? | $48k renewal gated on the SSO fix |
| Finance | What is our current MRR and which deals are closing this quarter? | pipeline across HubSpot + Gmail + Granola |

**Avoid live (known limitation, CON-26):** broad, temporal, anchorless questions like "what has changed
recently?" The local embedder has no recency-retrieval path and hard-declines. If an evaluator asks one,
reframe to an anchored question ("what changed on the Acme renewal?") or note it is a tracked roadmap item
and pivot to a blessed question. Do not let a broad-temporal decline read as "the brain is empty."

## 3. Compose-model config (demo-blessed)

The router ALWAYS runs the bounded agent loop (CON-45 made the loop the only execution strategy
product-wide; there is no env switch or alternate pipeline). Loop answer quality depends on the compose model, so the
live demo pins a capable hosted model (CON-46):

- **Blessed founder demo (mandated):** the hosted gateway, Claude Sonnet-class. Set `AI_GATEWAY_API_KEY`
  in the demo env (never committed; `.env.local` is auto-loaded by the demo scripts) and leave
  `COBRAIN_INFERENCE_PROVIDER` unset, so text routes to `anthropic/claude-sonnet-4-6` and embeddings to
  the gateway openai slug under one key. This is the config `npm run demo:prove` proves green. Runs in
  cloud deployment mode (the gateway is by design forbidden in self-host mode).
- **Offline fallback (OSS self-host, degraded):** `COBRAIN_INFERENCE_PROVIDER=ollama` + local `qwen3.5`
  / `mxbai-embed-large`. Fully offline, no key; loop answers are degraded but the pipeline is intact.
- **Self-host capable:** `COBRAIN_DEPLOYMENT_MODE=selfhost` + `COBRAIN_INFERENCE_PROVIDER=byo` + the
  operator's OWN OpenAI-compatible endpoint/key (`BYO_INFERENCE_BASE_URL` + `BYO_INFERENCE_API_KEY` +
  a Sonnet-capable `BYO_CHAT_MODEL`). Retrieval (`search`) is reliable on any model; only `ask` (the
  loop) needs the capable model. See DEMO.md "Inference configuration".

## 4. The MCP-connect / self-host segment (DXEngineer drives, 6 min)

This is the segment DXEngineer stands by for. Against the running `:4000/mcp`:

1. **Mint a workspace PAT** (`cmcp_…`) for the demo workspace.
2. `tools/list` -> 7 read-only tools. Land: "this is the surface your agent gets."
3. `search "<a cross-functional question>"` -> passages across 7+ providers, RLS-scoped.
4. `list_sources` -> all 10 connectors.
5. **Revoke the PAT** -> the next call returns `401`. Land: "you control access; revoke is instant."

`npm run demo:prove` exercises this exact path (`prove-mcp-agent.ts`), so a green gate in section 1 means
this segment is live-ready. To drive it by hand, mirror the steps in
`scripts/dev/demo-seed/prove-mcp-agent.ts`.

## 5. Failure-mode recovery (DXEngineer standby)

| Symptom | Cause | Recovery |
|---------|-------|----------|
| `demo:check` API red | api container down/unhealthy | `docker compose -f docker-compose.selfhost.yml up -d api`; wait for `/health`; re-check |
| `demo:check` PUBLIC_BASE_URL / `POST /mcp` 500 red | `deploy/selfhost/.env` drifted (PUBLIC_BASE_URL / WEB_ORIGIN unset); `publicBase()` fail-closes so every MCP call 500s (CON-114) | set `PUBLIC_BASE_URL=http://localhost:4000` + `WEB_ORIGIN=http://localhost:5273` in `deploy/selfhost/.env` (see `.env.example`), `docker compose -f docker-compose.selfhost.yml up -d api`, re-run the gate |
| First `ask` is very slow | Ollama model cold | warm it before the call: ask one blessed question during setup so the model is resident |
| `ask` declines on a scripted question | weak compose model | confirm the blessed gateway path is active (`AI_GATEWAY_API_KEY` set, `COBRAIN_INFERENCE_PROVIDER` unset); re-ask once (the loop self-corrects across attempts); if on the offline model, that is expected |
| `ask` declines on a broad/temporal question | known limitation (CON-26) | expected; reframe to an anchored question (section 2). Not a bug to debug live |
| MCP `search` returns 401 unexpectedly | PAT not minted / already revoked | re-mint the `cmcp_` PAT; confirm the workspace id |
| `demo:check` workspace empty | DB reset / not seeded | `npm run demo:seed` (a few minutes), then re-run the gate |
| Embeddings fail closed | embed model not 1024-dim | confirm `OLLAMA_EMBED_MODEL=mxbai-embed-large` is pulled (`ollama pull mxbai-embed-large`) |

## 6. Standby commitment

For scheduled design-partner founder demos, DXEngineer is on call for the MCP-connect / self-host segment:
confirm the **blessed hosted gateway path** is live (`AI_GATEWAY_API_KEY` set, `COBRAIN_INFERENCE_PROVIDER`
unset, text on `anthropic/claude-sonnet-4-6`; NOT the offline `qwen3.5` model), run the section 1 gate
at T-15, warm the model, and be reachable on the call channel for the
section 5 recovery actions. Escalate product/answer-quality questions to CTO; escalate retrieval gaps to
Backend (CON-26).
