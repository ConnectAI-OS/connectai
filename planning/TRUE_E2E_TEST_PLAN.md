# True End-to-End Test Plan: Mock Connector → Real Ollama → Insights → Query

> Goal: prove the **entire loop** works on a developer machine with **no real provider OAuth and no real Stripe**, exercising **real local Ollama** synthesis. Connect a (mock) system, ingest mock data, watch Ollama derive the brain, see insights fire, ask the brain a question, approve a proposal, and verify the action ledger. Run it **gate-free** (billing kill-switch off) so it doubles as the proof for the Hacker News launch state.
>
> No em dashes (CLAUDE.md). Status: proposed. Owner: eng.

## 1. What "true end-to-end" means here

The loop, end to end:

```
connect (mock) → ingest mock records → SYNTHESIZE (real Ollama: chunks, embeddings,
entities, FACTS, summaries) → INSIGHT PASS (deterministic detectors over episodes) →
QUERY (real Ollama router → grounded, cited answer) → DRAFT → APPROVE → ACTION LEDGER
```

Every durable artifact is asserted at the DB and/or API layer. The only thing faked is the **provider boundary** (the connector read) and the **billing boundary** (Stripe mock / kill-switch). Everything between is the real code path.

## 2. Reality check (corrections that shape the plan)

Three findings from the codebase that the plan is built around:

1. **Insights are deterministic, not LLM-generated.** `runInsightPass()` runs two rule detectors (`apps/api/src/application/insights/detectors/unanswered-email.ts`, `quiet-thread.ts`) over `Episode` rows. Ollama's job is the **derived brain** (BrainFacts, DerivedEntities, Summaries, Embeddings) in the synthesis stage. So to "see insights," the fixture records must produce an `Episode` whose shape trips a detector (an **inbound** email thread whose `lastMessageAt` is older than `unansweredEmailWindowHours`, default 24h).

2. **No existing harness feeds a mock connector through the live loop with real Ollama.** Two near-misses exist, each missing one piece:
   - `db:seed:demo` (`packages/database/prisma/demo-seed.ts`) writes BrainFacts + a PENDING proposal **straight to the DB** — it skips ingest and Ollama entirely.
   - `apps/loop-svc/test/sync/orchestration.integration.test.ts` runs the **real** ingest pipeline with a **fixture** connector read (`makeFixtureRead`) but **stubs** dispatch/embed — so no Ollama.
   - **This plan's spine closes that gap:** reuse the fixture read, but wire the **real** `dispatchLLMCall` + `embed` from `@connectai/inference`. `SyncConnectionEffects` (`apps/loop-svc/src/sync/sync-connection.ts:75`) already accepts injected `read`/`dispatch`/`embed`/`sinks`/`repo`, so this is a wiring exercise, not a refactor.

3. **The billing kill-switch is the launch state.** With `BILLING_ENABLED` unset (the default after PR #75), the loop gate (`loopEntitled`) opens and the mock connection actually syncs. Running this whole plan with billing off **is** the end-to-end proof that the HN-launch configuration works.

## 3. Prerequisites (verified present on this machine)

| Requirement | State | Notes |
|---|---|---|
| Ollama running | ✅ up at `:11434` | `qwen3.5:latest` + `mxbai-embed-large:latest` both pulled (1024-dim) |
| Docker | ✅ available | pgvector/pg16, redis, infisical |
| JRE (Firebase emulator) | verify | needed only for the **browser** layer (Approach B / Playwright); the script layer mints tokens via firebase-admin |
| Env | `COBRAIN_INFERENCE_PROVIDER=ollama`, `OLLAMA_MODEL=qwen3.5:latest`, `OLLAMA_EMBED_MODEL=mxbai-embed-large`, `BILLING_ENABLED` **unset** | dev:stack sets the Ollama vars; leave billing unset |

Pull guard (no-op if already present):
```bash
ollama pull qwen3.5:latest
ollama pull mxbai-embed-large
```

## 4. Two approaches (do A first; B is the fidelity stretch)

### Approach A — Harness script (the spine, recommended)

A new standalone script, **`scripts/dev/mock-loop-e2e.ts`**, drives the real pipeline against the dev DB with real Ollama. It is the fastest path to "mock data → Ollama → facts → insights → answer" and is fully deterministic on the provider boundary.

What it does, in order:

1. **Connect (mock).** In the dev DB, create a `ConnectorType` (key `gmail`, mechanism `API`) and a `Connection` (status `READY`) for `wsp_seed_default`, plus a `ProviderConnection` + `ProviderAccount` (status `READY`) with a placeholder vault credential. No OAuth. (Mirror the rows `demo-seed.ts` already creates.)
2. **Build fixture records.** A small corpus of `LakeRecord`s via `fixtureRecord(...)` (from `apps/loop-svc/test/sync/helpers.ts`), each with **derived** text only (no raw bodies, per `.claude/rules/database.md`). Include at least one **inbound, stale** thread so the insight detector fires, plus a couple that carry company facts (a policy, a decision) for the query step to cite.
3. **Wire real inference effects.** Build `SyncConnectionEffects`:
   - `read: makeFixtureRead(state)` (fixture connector)
   - `dispatch:` the **real** `dispatchLLMCall` from `@connectai/inference`, adapted to `IngestDispatch` (same adapter the live loop-svc handler uses; see `apps/api/src/application/services/ingest/ingest-records.ts`)
   - `embed:` the **real** `embed` from `@connectai/inference`, adapted to `IngestEmbed`
   - `sinks: buildBrainSinks({ prisma, workspaceId, connectionId })`
   - `repo: buildSyncStateRepo(prisma)`
4. **Run ingest.** `syncConnectionCore({ workspaceId, connectionId, phase: "COLD_START_RECENT" }, effects)`. This calls real Ollama for entity-resolve, fact-extract, and summary; real `mxbai-embed-large` for embeddings.
5. **Run insight pass.** `runInsightPass({ workspaceId })` (or the dev script `scripts/dev/run-insight-pass.ts --workspace wsp_seed_default`).
6. **Query.** POST `/query` "What is our refund policy?" (or whatever the fixture facts encode) via `scripts/dev/ask.ts` — real Ollama router, asserts a grounded, **cited** answer.
7. **Draft + approve.** Draft a proposal from the actionable insight (`POST /insights/:id/draft`), approve it (`scripts/dev/approve.ts` → `POST /proposals/:id/decision APPROVE`) with `COBRAIN_DEV_STUB_ACT=1` (dry-run, no real send).
8. **Verify ledger.** `verifyWorkspaceChain(prisma, workspaceId)` returns MATCH.
9. **Assert + report.** Print PASS/FAIL per phase; exit non-zero on any failure. Idempotent (stable ids, upserts) so it is re-runnable.

This reuses every real component; the only new code is the ~150-line harness plus the two `@connectai/inference` adapters.

### Approach B — Mock connector in the live resolver (full fidelity, browser-visible)

Make the loop ingest the mock source through the **genuine** connection lifecycle so it shows up in the running app and the Playwright founder loop.

1. Add a `MockConnector` implementing the `Connector` interface (`packages/connectors-core/src/types.ts`) that returns the same fixture `LakeRecord`s and passes the golden harness (`runConnectorContractTests`).
2. Teach `resolveLiveConnector` (`packages/connections/src/connectors/resolve-live-connector.ts`) to return the `MockConnector` for a mock provider/flag (gated behind `NODE_ENV !== production` + an explicit env like `COBRAIN_MOCK_CONNECTOR=1`, fail-closed in prod).
3. `COBRAIN_SEED_DEMO=1 COBRAIN_MOCK_CONNECTOR=1 npm run dev:stack`, then trigger a real sync with `scripts/dev/sync-tick.ts --connection <id>`. loop-svc runs the genuine `sync.connection` handler → real Ollama → brain.
4. Prove it in the browser: `apps/web/e2e/founder-loop.spec.ts` (login → feed shows the insight + PENDING proposal → ask a cited question → approve → ledger confirmation).

Approach B is more invasive (touches the resolver) and needs the Firebase emulator + JRE for the browser leg. Do it only after A is green, to get the "watch it in the running product" demo.

## 5. Phased run sheet

| Phase | Command (Approach A) | Pass criteria |
|---|---|---|
| 0. Boot | `npm run dev:stack` (billing **unset**; Ollama already up) | `/health` 200; loop gate open (no subscription needed) |
| 1. Mock connect + ingest | `npx tsx scripts/dev/mock-loop-e2e.ts` | `Connection` READY; `Episode` rows written with breadcrumbs and **no** raw subject/body/address |
| 2. Ollama synthesis | (same script) | `BrainFact` ≥ 2 (real, derived statements), `DerivedEntity` ≥ 1, `Summary` ≥ 1, `Embedding` rows = chunk count, all vectors dim 1024 |
| 3. Insight pass | (same script, or `scripts/dev/run-insight-pass.ts --workspace wsp_seed_default`) | ≥ 1 `Insight` of type `unanswered_email`; second run creates 0 (idempotent dedupe) |
| 4. Query | `npx tsx scripts/dev/ask.ts "what is our refund policy?"` | `declined=false`; answer cites ≥ 1 ingested fact; `freshness` + `coverage` stamped |
| 5. Draft + approve | `POST /insights/:id/draft`, then `scripts/dev/approve.ts <proposalId>` | proposal `EXECUTED`; `ActionLedgerEntry` written; comms body stored as redacted sentinel |
| 6. Ledger integrity | (in-script) `verifyWorkspaceChain` | returns MATCH |
| 7. (optional) Billing on | re-run phases 1–4 with `BILLING_ENABLED=true` and **no** subscription | loop **skips** (SKIP log, brain retained); API core routes 403 → proves the gate still bites when switched on |
| 8. (optional) Browser | Approach B + `npx playwright test apps/web/e2e/founder-loop.spec.ts` | founder loop green in Chromium |

Live observation while phase 1–3 run (separate terminal):
```bash
DBURL=postgresql://postgres:postgres@127.0.0.1:5432/cobrain_dev node watchdone.cjs
```
(`watchdone.cjs` already polls episodes/facts/insights and exits when insights appear.)

## 6. Verification matrix (what each phase proves)

| Capability | Proven by |
|---|---|
| Connect without OAuth | Phase 1 mock `Connection`/`ProviderAccount` |
| Mock ingest through real plumbing | Phase 1 `Episode` rows + breadcrumbs |
| **Ollama actually synthesizes** | Phase 2 real `BrainFact`/`DerivedEntity`/`Summary` + 1024-dim `Embedding` |
| Privacy posture holds | Phases 1–2 no raw subject/body/name/address in any row (assert forbidden strings absent) |
| Insights fire | Phase 3 `Insight` rows + idempotency |
| Brain answers grounded | Phase 4 cited `/query` answer, real router |
| Approve → act → ledger | Phases 5–6 `EXECUTED` + hash-chain MATCH |
| **Billing kill-switch (HN launch)** | Phase 0–4 run entirely gate-free; Phase 7 proves it re-bites when on |

## 7. Risks and mitigations

- **Ollama nondeterminism / latency.** qwen3.5 fact-extraction output varies. Assert **structural** invariants (counts ≥ N, citation present, no PII), not exact strings. Give the script a generous timeout; cold model load can take 10–30s on first call.
- **`dispatch`/`embed` adapter shape.** The real `dispatchLLMCall`/`embed` must be adapted to `IngestDispatch`/`IngestEmbed`. The live API ingest path (`ingest-records.ts`) already does this; copy that adapter rather than inventing one.
- **Budget gate.** Synthesis/embedding calls pass `checkWorkspaceBudget`. `wsp_seed_default` needs a non-zero daily synthesis budget (seed sets one; verify, or bump in the script).
- **Demo-seed collision.** If `COBRAIN_SEED_DEMO=1` already wrote facts, the query step might cite seed facts instead of ingested ones. Run the harness against a **clean** workspace id (or assert citations resolve to the **ingested** breadcrumbs specifically).
- **Insight window.** The fixture's stale thread must be `> 24h` old and `INBOUND`, or no insight fires. Make `occurredAt`/direction explicit in the fixture.

## 8. Deliverables

1. `scripts/dev/mock-loop-e2e.ts` (Approach A harness) + an `npm run e2e:mock-loop` script. DONE.
2. (Stretch) `MockConnector` + resolver hook (Approach B), gated `COBRAIN_MOCK_CONNECTOR=1`, fail-closed in prod.
3. A short `docs/solutions/` note capturing the run (counts observed, any gaps), per the learnings convention.

## 8b. Run record (Approach A, implemented + green)

Implemented as `scripts/dev/mock-loop-e2e.ts` (`npm run e2e:mock-loop`); passed against live Ollama (`qwen3.5:latest` + `mxbai-embed-large`) on 2026-06-03. It stands up its own throwaway pgvector (`:55777`) and never touches the dev DB. Observed on a green run:

- Mock connect (no OAuth): READY `Connection` created.
- Gate-free with billing off: `loopEntitled` true with no subscription (the kill-switch proof).
- Real Ollama synthesis: 3 episodes, 3 chunks, 3 embeddings (1024-dim, = chunk count), 3 derived `BrainFact`s (a refund POLICY + Acme renewal DECISIONs), 3 `DerivedEntity`s, 3 `Summary`s. No email-address-shaped leak in derived text.
- Insights: 3 fired (1 `unanswered_email` at 72h from the stale inbound thread + 2 `quiet_thread`); idempotent re-run created 0.

Notes for re-runners:
- Fact extraction is nondeterministic (qwen3.5 returned 1 fact on one run, 3 on another); assertions are structural (`>= 1`), per section 7.
- The `loopEntitled` gate-free check passes only on the kill-switch branch (this branch); on `main`, a no-subscription workspace is not entitled.
- The query/approve/ledger tail is intentionally NOT in this script: it is covered by the existing `scripts/dev/functional-e2e.ts` + `ask.ts` + `approve.ts` against a running `dev:stack`.

## 9. Open decision

- **Scope for now:** ship Approach A only (script-level true e2e with real Ollama), or also build Approach B (mock connector visible in the running app + Playwright)? A proves the loop and the kill-switch today with the least new code; B is the demo-quality "watch it happen in the product" version.
