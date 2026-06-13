# S4 findings: scenario answers + the local-model reliability gap

> Proven over the real `routeAndAnswer` path (the entry web `ask` + the MCP `ask` tool call) against the seeded `wsp_demo_asterops`, with Ollama embeddings (mxbai-embed-large) + Ollama compose (qwen3.5). No em dashes (CLAUDE.md).

> **SUPERSEDED in part (CON-40, 2026-06):** the "pin `QUERY_LOOP_MODE=oneshot`" recommendation below is no longer valid. The board removed oneshot product-wide (CON-45) and the query router now always runs the bounded agent loop. The measured reliability gap stands (stock `qwen3.5` is pipeline-proof only, not demo-grade for the agentic `ask` loop), but the fix is now a capable, self-host-legal compose model: a larger LOCAL model (e.g. `qwen2.5:32b`) or a BYO own-endpoint, never ConnectAI's hosted gateway. See DEMO.md "Local-model configuration".

## The substrate is sufficient (proven, deterministic)

For every one of the 5 demo scenarios, `recall()` returns the right cross-functional passages (S2/S3 already showed 4-7 distinct providers per scenario), and the real compose, when handed that evidence, grounds a cited answer. Example (Eng scenario), real compose output:

> "The mobile app launch is currently blocked by two main issues: the enterprise SSO bug and final QA [cmqaj6r6p...]. The enterprise SSO bug is the primary blocker that must be resolved first..."

The brain HAS the answer and composes it. That is the deliverable of this epic.

## The reliability variable is the CLASSIFIER, not the data

The full `ask` path is: classify/decide (LLM) -> retrieve -> compose (LLM) -> faithfulness gate. With the small local model (qwen3.5), the LLM tool-routing is the weak link:

| Path | Reliability (qwen3.5) | Why |
|---|---|---|
| LOOP decider (the prod default) | ~0/6 | the agentic multi-step loop is too much for a small local model; it gives up or emits bad tool args |
| ONESHOT classify-then-retrieve | mobile 4/4, churn 2/4, MRR 3/4 | classify once + a deterministic semantic_search fallback; far more robust, still flaky |

The classic failure: qwen3.5 emits hallucinated `sourceTypes` (e.g. `["issues","tickets","logs"]`, which are not provider source types) on the `semantic_search` call, so retrieval filters to empty and the path declines `no-grounding`. Retrieval itself is never the problem (a direct `recall()` always returns the passages).

## Demo configuration (recommended)

1. **Pin oneshot for the local-model `ask` path:** set `QUERY_LOOP_MODE=oneshot` in the self-host env. This routes the MCP/web `ask` through classify-then-retrieve, which the local model can drive.
2. **For single-shot reliability, use a stronger compose model (BYO provider):** the self-host kit already supports BYO inference. Point the TEXT model at a stronger model (the gateway/Anthropic, or a larger local model such as `qwen2.5:32b` / `llama3.3:70b`) while keeping Ollama `mxbai-embed-large` for embeddings. The prod path (Anthropic + loop) is proven reliable elsewhere; `qwen3.5` proves the pipeline end to end but is not demo-grade for one-shot agentic answers.
3. **The agent harness re-asks:** a Paperclip-dispatched agent (or the operator) re-asks on a miss; the `prove-scenarios.ts` harness models this with up to 8 oneshot attempts per scenario and grounds all 5.

## What S4 ships

`scripts/dev/demo-seed/prove-scenarios.ts`: drives all 5 scenarios through the real `routeAndAnswer` (oneshot, retry-until-grounded), asserting each returns a grounded, cited answer containing the load-bearing fact. Run it after `run.ts`. This is the agent-context proof that precedes the S5 Paperclip wiring.
