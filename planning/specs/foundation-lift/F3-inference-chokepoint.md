# F3: Inference Chokepoint

> Lift predecessor's per-service LLM chokepoint (`agent-runtime-service/apps/api/src/dispatch/llm.ts`) and its model catalog (`packages/inference-models`) into a single connectai package, `@connectai/inference`. The package becomes the ONE lint-enforced entry point for every model call in connectai (the pivot's "reuse the design" for model routing). Adds a per-workspace budget gate (`Workspace.tokenBudget` / `Workspace.dailySynthesisBudget`) that predecessor does not have. No em dashes in this doc (CLAUDE.md convention); use commas, colons, periods, or parentheses.

## Objective

Stand up `packages/inference` (`@connectai/inference`) as the single, lint-enforced chokepoint through which every model call in connectai flows. It must provide:

1. **One legal entry point** (`dispatchLLMCall`) for all inference. A repo lint rule BLOCKS importing the model SDK (`@ai-sdk/anthropic` and friends, or `@anthropic-ai/sdk`) from anywhere except `packages/inference/src/dispatch-llm.ts`. This is a CI failure, not a code-review finding (predecessor's posture, rev6 / arch-3 + sec-8).
2. **A provider abstraction + connectai's own model catalog** (`src/models.ts`): a strong default Anthropic model for derive/synthesize/query-answer, plus a cheap Haiku-class model for ingest-tier work, per the pivot's model-routing-by-task. The catalog is connectai's own list, not predecessor's BYOK/NVIDIA matrix.
3. **The hardened call mechanics from predecessor**, kept: retry (output-contract), hard timeout, the gateway-402 circuit breaker, the audit-on-call hook, and a deterministic mock seam (env renamed to `COBRAIN_LLM_MOCK_SEED`).
4. **A new cost gate**: before a call, read the workspace's `tokenBudget` / `dailySynthesisBudget` and refuse the call (structured error) when over budget. predecessor has only the 402 circuit; connectai adds the budget gate inside the same chokepoint.

The MVP-0 brain pipeline (derive/synthesize, intent-query answering) calls the model exclusively through this package. F6 (tool/query bus) depends on F3.

## Depends on

- **None of the other F-stages** for its own build. F1/F2/F3 are independent (EXECUTION_PLAN.md stage graph); F3 can be built in a parallel worktree off the epic tip.
- **`@connectai/database`** (already in-repo): the `Workspace` model with `tokenBudget Int?` and `dailySynthesisBudget Int?` (verified at `packages/database/prisma/schema.prisma:135-139`) and the exported `prisma` singleton (`packages/database/src/index.ts`). The budget gate reads/writes through this.
- **Downstream consumer:** F6 (tool/query bus) and the brain pipeline depend ON F3. F3 does not depend on them.

## Source files to lift

| Source (read-only; never modify) | What to take |
|---|---|
| `crew-workforce/agent-runtime-service/apps/api/src/dispatch/llm.ts` | `dispatchLLMCall` (the whole chokepoint): provider-matrix model resolution, output-contract retry loop (`OUTPUT_CONTRACT_MAX_RETRIES = 2`), hard timeout (`LLM_HARD_TIMEOUT_MS`, `AbortSignal.timeout` + `Promise.race`), gateway-402 detection + circuit breaker (`isGateway402`, `tryHandleGateway402`, RetryError/`cause`-chain unwrap), audit phase-1/phase-2 integration (`insertPendingAuditRow` / `finalizeAuditRow`), the `LEGACY_LLM_MOCK_SEED` transcript-replay mock seam (`mockSeedActive`, `loadSeedTranscript`, `buildSeededStreamResult`, Zod fixture validation), the `__set*ForTests` seams, and the structured `AppResult`/`AppError` return shape. |
| `crew-workforce/packages/inference-models/models.ts` | The catalog PATTERN: `InferenceModelEntry` shape (`key`/`provider`/`label`/`tier`/`modelId`/slug), `INFERENCE_MODEL_CATALOG` `as const satisfies Record<...>`, `INFERENCE_MODEL_LIST`, `lookupModel`, `cheapestModelForProvider` + `CHEAPEST_MODEL_KEY_BY_PROVIDER`, tier typing (`'premium' \| 'standard' \| 'fast'`). Reuse the pattern, NOT the entries. |
| `crew-workforce/packages/inference-models/index.ts` | The barrel pattern (`export * from './models'`). |
| `crew-workforce/agent-runtime-service/apps/api/eslint.config.mjs` | The chokepoint lint rule (lines 62-98): `no-restricted-imports` with `files: ['src/**/*.ts']`, `ignores: ['src/dispatch/llm.ts']`, and a `paths` list naming `@ai-sdk/gateway`, `@ai-sdk/anthropic`, `@ai-sdk/google`, `ai-sdk-ollama` each with a `CHOKEPOINT:` message. This is the exact technique to port. |

## Target files in connectai

| Target | Contents |
|---|---|
| `packages/inference/package.json` | `@connectai/inference`, `private: true`, `type: module`, `main`/`types`/`exports` = `./src/index.ts` (mirror `@connectai/database`'s package.json shape). deps: the chosen model SDK (see Adaptation), `zod` (pinned v4, repo-consistent), `@connectai/database` (for the budget gate). |
| `packages/inference/tsconfig.json` | Extends `../../tsconfig.base.json` (repo pattern); `typecheck` script = `tsc --noEmit`. |
| `packages/inference/src/models.ts` | connectai's own catalog: `InferenceModelEntry`/tier types, `COBRAIN_MODEL_CATALOG` (`as const satisfies`), `DEFAULT_MODEL` (strong Anthropic), `INGEST_MODEL` (Haiku-class), `lookupModel`, helper(s). See Adaptation for the model list. |
| `packages/inference/src/dispatch-llm.ts` | `dispatchLLMCall` + the budget gate + the 402 circuit + retry/timeout + audit hook + the `COBRAIN_LLM_MOCK_SEED` mock seam. THE ONLY legal SDK importer. |
| `packages/inference/src/budget.ts` | The cost gate: `checkWorkspaceBudget(workspaceId, kind)` reading `Workspace.tokenBudget` / `dailySynthesisBudget`, returning allow/deny + the `BUDGET_EXCEEDED` structured error. (Could be inlined in `dispatch-llm.ts`; a separate file keeps the gate unit-testable in isolation.) |
| `packages/inference/src/circuit.ts` | The 402 funds circuit (port of predecessor's `openGatewayFundsCircuit`), if the chosen provider has a fundable gateway; otherwise a thin no-op/stub with a note (see Risks). |
| `packages/inference/src/audit.ts` *(or an injected hook)* | The audit-on-call seam. connectai has no `AuditLog` chokepoint yet (that arrives with F6/F7), so wire this as an injectable `onCall` hook with a default no-op rather than a hard `prisma.auditLog` dependency. Note the seam so F7 can plug the real ledger in. |
| `packages/inference/src/result.ts` | Port predecessor's `ok`/`err`/`AppResult`/`AppError` if connectai has no shared Result type yet, or re-export from a shared package if F1 landed one (check the epic tip; do not duplicate). |
| `packages/inference/src/index.ts` | Barrel: `export * from './models'`; export `dispatchLLMCall` and public types from `./dispatch-llm`. Do NOT re-export the `__*ForTests` seams or the mock-seed loader. |
| `packages/inference/test-fixtures/llm-transcripts/*.json` | Fixture transcripts for the `COBRAIN_LLM_MOCK_SEED` test. |
| `eslint.config.mjs` (repo root) | Add a chokepoint `no-restricted-imports` override block (see step 6). |

## Implementation steps

1. **Scaffold the package.** Create `packages/inference/` with `package.json` (`@connectai/inference`, mirror `@connectai/database`'s field shape), `tsconfig.json` extending `tsconfig.base.json`, and `src/index.ts`. Add `@connectai/inference` to the workspace (root `package.json` already globs `packages/*`; confirm). Pick the model SDK now (see Adaptation) and pin it.

2. **Port the catalog (`src/models.ts`).** Reuse predecessor's `InferenceModelEntry` + tier types and the `as const satisfies Record<...>` pattern. Replace the entries with connectai's own list: a strong default Anthropic model and a cheap Haiku-class model (concrete slugs in Adaptation). Export `DEFAULT_MODEL`, `INGEST_MODEL`, `COBRAIN_MODEL_CATALOG`, `lookupModel`. Drop predecessor's OpenAI/Gemini/NVIDIA/BYOK/openclaw machinery.

3. **Port `dispatchLLMCall` (`src/dispatch-llm.ts`).** Bring over: model resolution via the catalog, the output-contract retry loop, the hard-timeout race, the 402 circuit helpers (`isGateway402` + `tryHandleGateway402`, including the RetryError/`cause`-chain unwrap), the structured `AppResult` return, and the `__set*ForTests` seams. Re-point the input envelope from predecessor's run-centric shape (`runId`/`runStepId`/`workerId`/`RunContext`) to connectai's shape: `workspaceId` (required, for budget + audit + circuit attribution) plus an optional `proposedActionId`/`episodeId` correlation id. Decide request/response vs streaming (see Adaptation) and strip the streamText/agent-tool-loop specifics if the brain's derive/query calls are request/response.

4. **Rename the mock seam.** `LEGACY_LLM_MOCK_SEED` -> `COBRAIN_LLM_MOCK_SEED` everywhere (env read in `mockSeedActive`, error-message strings, the fixture-shape Zod schema, the `*_INVALID_FIXTURE` constant). Keep: dev/test-only gating (`NODE_ENV !== 'production'`), the seed-name sanitizer regex `^[a-zA-Z0-9._-]+$`, the Zod fixture validation, the read-once cache + `__resetMockSeedCacheForTests`. Fixtures live at `packages/inference/test-fixtures/llm-transcripts/<seed>.json`; resolve relative to the package dir so the seam works under tsx and built dist.

5. **Add the budget gate (`src/budget.ts`).** Before the first model call inside `dispatchLLMCall`, call `checkWorkspaceBudget(input.workspaceId, kind)`:
   - Read the `Workspace` row via the `prisma` singleton from `@connectai/database`.
   - `tokenBudget` (nullable) = a token ceiling; `dailySynthesisBudget` (nullable) = a per-day synthesis-call ceiling. A `null` column means "no limit configured" (do not block).
   - When over budget, return `err({ code: 'BUDGET_EXCEEDED', ... statusHint: 429 })` BEFORE inserting the audit-PENDING row and BEFORE any SDK call, so an over-budget workspace cannot spend.
   - Note the daily-counter source explicitly (per-day synthesis count): for MVP wire it to whatever counter the brain pipeline maintains, or compute it from a dated query; flag the exact source as an open question if F-stage ordering leaves it undefined (see Risks).
   - Distinguish the two kinds: `dailySynthesisBudget` gates derive/synthesize calls; `tokenBudget` gates total token spend. Pass a `kind: 'synthesis' | 'query'` (or token-estimate) into the gate.

6. **Add the repo lint rule.** In root `eslint.config.mjs`, append a config object after the recommended configs:
   ```js
   {
     files: ['**/*.ts'],
     ignores: ['packages/inference/src/dispatch-llm.ts'],
     rules: {
       'no-restricted-imports': ['error', { paths: [
         { name: '@ai-sdk/anthropic', message: 'CHOKEPOINT: import the model SDK only from packages/inference/src/dispatch-llm.ts. Use dispatchLLMCall.' },
         // ...one entry per SDK package actually pulled in (e.g. @anthropic-ai/sdk, @ai-sdk/gateway)
       ] }],
     },
   }
   ```
   Match the chosen SDK's package name(s) exactly. Keep the existing root ignores (`**/generated/**`, `.worktrees/**`, etc.). The `dispatch-llm.ts` path in `ignores` is the single legal importer.

7. **Wire the audit hook as injectable.** Since connectai's durable `AuditLog` chokepoint lands later (F6/F7), expose `onCall?` (pre) / `onCallFinalized?` (post) hooks on the dispatch input, defaulting to no-ops, so F7 can attach the real ledger without re-opening this package. Keep the phase-1-PENDING / phase-2-CONFIRMED two-phase SHAPE so the later wiring is mechanical.

8. **Tests.** (a) A `COBRAIN_LLM_MOCK_SEED` happy-path test: set the env, point at a fixture, assert `dispatchLLMCall` returns the canned `finalText` without touching the network. (b) A budget-gate test: a workspace with `dailySynthesisBudget = 0` (or exhausted) yields `BUDGET_EXCEEDED` and never calls the SDK stub. (c) An invalid-fixture test asserts the `*_INVALID_FIXTURE` structured error. (d) A 402-circuit unit test (feed a synthetic gateway-402 / RetryError-wrapped 402 through the detector) if the circuit is retained.

9. **Validate.** `npm install`; `npm run db:generate -w @connectai/database`; `npx turbo run typecheck` + `lint` green across workspaces; the new tests green; the lint rule demonstrably FIRES on a deliberate direct SDK import outside `dispatch-llm.ts` (then remove the probe). No leftover containers/processes.

## Adaptation / coupling to sever

**Keep (predecessor -> connectai, re-pointed):**
- Single legal entry point + the lint rule enforcing it (CI failure, not review finding).
- Provider abstraction + catalog pattern (`as const satisfies`, tier hints, `lookupModel`, cheapest-per-provider helper).
- Output-contract retry loop, hard timeout, the 402 circuit breaker (RetryError/`cause` unwrap included), structured `AppResult` returns, the `__set*ForTests` seams.
- Deterministic mock seam, renamed to `COBRAIN_LLM_MOCK_SEED`.
- The two-phase audit-on-call SHAPE, exposed as injectable hooks.

**Sever / re-point:**
- **Run-loop coupling.** predecessor's `dispatchLLMCall` is built around a durable agent run: `RunContext`, `runId`, `runStepId`, `workerId`, `WorkerHeartbeat` upserts (`upsertHeartbeat` in `onStepFinish`), `stopWhen: [stepCountIs(50)]`, the agent tool loop (`ToolSet`, `onStepFinish` SSE events), and the awaiting-approval signal scan. connectai's MVP-0 brain calls (derive/synthesize, query-answer) are **request/response**, not multi-step agent loops. **Decision (note both options):**
  - **Option A (recommended for MVP-0):** strip the streamText/`stepCountIs`/heartbeat/tool-loop entirely. The chokepoint takes `{ system, messages, model? }` and returns `{ finalText, finishReason }`. Simpler, matches derive/query. Keep the timeout + 402 + budget + audit + retry envelope around a single request/response call.
  - **Option B:** keep the streamText loop for forward-compat with F8's loop-svc agent (which WILL be multi-step). Heavier; defer until F8 actually needs tool-call streaming. If chosen, gut the heartbeat (no `WorkerHeartbeat` table in connectai) and make `onStepFinish` purely the audit/event hook.
  Recommend Option A now and leave a TODO noting Option B for F8.
- **Model list.** Replace predecessor's full BYOK matrix (OPENAI/GEMINI/NVIDIA, openclaw slugs, managed-proxy whitelist) with connectai's own short list per model-routing-by-task: `DEFAULT_MODEL` = a strong Anthropic model (Sonnet-class) for derive/synthesize/query; `INGEST_MODEL` = a Haiku-class model for high-volume ingest. Drop `openclawSlug`, the NVIDIA mirrors, and the managed/BYOK split.
- **Provider library (DECIDE + NOTE).** The bootstrap pinned **zod v4** (`zod ^4.x` in the repo lockfile), so the provider lib must be zod-v4-compatible. predecessor used `@ai-sdk/gateway` + `@ai-sdk/anthropic` + `ai` (AI SDK 6) routed through Vercel's gateway. For connectai pick ONE and pin it in the doc/package.json:
  - **Anthropic-direct via `@anthropic-ai/sdk`** (the official SDK): simplest, no gateway dependency, no Vercel-funds 402 (so the 402 circuit becomes a generic-overload/insufficient-credit circuit or a no-op, see Risks). Best fit if connectai is Anthropic-only at MVP.
  - **`@ai-sdk/anthropic` + `ai`** (Vercel AI SDK): keeps predecessor's streamText shape and an easy multi-provider future, but pulls the AI SDK runtime. Pick this only if Option B (streaming) is chosen.
  Record the exact package + version chosen in `packages/inference/package.json` and a one-line rationale at the top of `dispatch-llm.ts`.
- **402 circuit attribution.** predecessor's `tryHandleGateway402` fires a Discord operator alert and opens a per-replica circuit keyed on workspace/run/worker. Re-point to connectai's `{ workspaceId, proposedActionId? }`. If the chosen SDK is Anthropic-direct (no Vercel gateway), there is no 402-insufficient-funds shape; keep the circuit-breaker structure but trigger it on the SDK's overload/credit error class, or stub it with a clear note.
- **Audit.** predecessor imports `insertPendingAuditRow`/`finalizeAuditRow` from its own `dispatch/audit.ts` and `prisma.auditLog`. connectai has no durable `AuditLog` chokepoint until F6/F7. Do NOT hard-wire `prisma.auditLog` here (it would also collide with a future chokepoint lint rule). Use injectable `onCall`/`onCallFinalized` hooks, default no-op.
- **Env names.** `LEGACY_LLM_MOCK_SEED` -> `COBRAIN_LLM_MOCK_SEED`; `CHAT_MODEL_PROVIDER`/`CHAT_MODEL_ID`/`ANTHROPIC_*` stay as standard env (keep `ANTHROPIC_API_KEY` / `ANTHROPIC_BASE_URL`).

## Acceptance criteria

- A model call from the brain pipeline routes through `@connectai/inference`'s `dispatchLLMCall` and returns a structured `AppResult` (proven by the mock-seam test producing a canned `finalText`).
- The repo lint rule **BLOCKS** a direct model-SDK import (`@ai-sdk/anthropic` / `@anthropic-ai/sdk`) anywhere except `packages/inference/src/dispatch-llm.ts`: a deliberate probe import outside that file fails `npx turbo run lint` (CI failure), and removing it makes lint pass.
- The **budget gate is enforced**: a workspace over `dailySynthesisBudget` (or `tokenBudget`) yields `BUDGET_EXCEEDED` (statusHint 429) and the SDK stub is never invoked. A `null` budget column does not block.
- The **mock-seam test is green**: `COBRAIN_LLM_MOCK_SEED` replays a fixture transcript deterministically with no network call; a malformed fixture surfaces the `*_INVALID_FIXTURE` structured error.
- `npx turbo run typecheck` and `build` are clean across all workspaces (after `npm run db:generate -w @connectai/database`).

## Review focus

- **Correctness:** the retry/timeout/circuit/budget control flow is preserved through the re-point; the 402 (or chosen-SDK overload) detector still unwraps RetryError + `cause` chains; the audit two-phase shape is intact (no orphaned PENDING rows; finalize-on-every-exit).
- **Cost governance:** the budget gate runs BEFORE any spend (before audit-PENDING insert and before the SDK call); `null` budgets do not block; the daily-synthesis counter source is correct and not race-prone; `tokenBudget` vs `dailySynthesisBudget` are gated on the right call kinds.
- **TS:** strict types preserved; `as const satisfies Record<...>` on the catalog; no `any` leakage at the SDK boundary; public barrel does not export the test seams or the mock-seed loader.
- **The lint enforcement actually fires:** the root `eslint.config.mjs` rule names the exact SDK package(s) actually depended on, scopes `files`/`ignores` correctly, and a probe import outside `dispatch-llm.ts` is a hard CI error.

## Risks / open questions

- **Daily-synthesis counter source.** `dailySynthesisBudget` needs a "synthesis calls so far today" count. The schema has the budget column but the counter may live elsewhere (a usage table, a dated aggregate, or the brain pipeline's own bookkeeping) that does not exist yet at F3. **Open:** define the counter source; if undefined at F3, gate only `tokenBudget` for MVP and leave `dailySynthesisBudget` enforcement as a documented TODO wired when the synthesis pipeline lands.
- **Provider/402 mismatch.** If the chosen SDK is Anthropic-direct (no Vercel gateway), there is no literal 402-insufficient-funds error, so predecessor's funds-circuit semantics do not map 1:1. Decide whether to keep the circuit (triggered on overload/credit errors) or stub it; do not ship a circuit that can never fire without saying so.
- **Audit chokepoint timing.** connectai's durable `AuditLog` arrives in F6/F7. The injectable-hook seam must be shaped so F7 can attach without re-opening F3; confirm the hook signature carries enough context (`workspaceId`, model, input/output hashes, ok/error).
- **Streaming decision (Option A vs B).** Choosing Option A now (request/response) means F8's multi-step loop-svc may need to re-introduce streaming/tool-loop support into this package later. Note the boundary so F8 plans for it.
- **Shared Result type.** If F1 introduced a shared `AppResult`/`AppError` (or an `Omit<_,"workspaceId">` service-input convention), reuse it rather than porting predecessor's `lib/result`. Check the epic tip before duplicating.
- **Token estimation.** Enforcing `tokenBudget` pre-call needs a token estimate of the request (and ideally post-call actuals to decrement). Decide estimate-then-reconcile vs post-hoc accounting; pre-call estimation is approximate.

## Implementer subagent brief

> Paste-ready. You work ONLY inside your assigned `stage/F3-inference-chokepoint` worktree. Do NOT run git. Self-validate with real commands. The reference repos under `/home/thor/repos/crew-workforce` are READ-ONLY sources: never modify them.

**Goal:** Create `packages/inference` (`@connectai/inference`), the single lint-enforced entry point for all model calls in connectai, by lifting and adapting predecessor's `agent-runtime-service/apps/api/src/dispatch/llm.ts` + `packages/inference-models`, and add a per-workspace budget gate.

**Read first (read-only):**
- `crew-workforce/agent-runtime-service/apps/api/src/dispatch/llm.ts` (the chokepoint to lift)
- `crew-workforce/packages/inference-models/models.ts` + `index.ts` (catalog pattern)
- `crew-workforce/agent-runtime-service/apps/api/eslint.config.mjs` lines 62-98 (the chokepoint lint rule)
- In this repo: `packages/database/package.json`, `packages/database/src/index.ts` (package + prisma-singleton patterns), `packages/database/prisma/schema.prisma:135-139` (`Workspace.tokenBudget` / `dailySynthesisBudget`), root `eslint.config.mjs`, `tsconfig.base.json`, root `package.json` (workspace globs, zod v4 pin).

**Do:**
1. Scaffold `packages/inference/` (`package.json` mirroring `@connectai/database`'s shape; `tsconfig.json` extends `../../tsconfig.base.json`; `src/index.ts` barrel). Pick the provider SDK: default to **Anthropic-direct `@anthropic-ai/sdk`** (zod-v4-compatible, no gateway) unless a reason to use the Vercel AI SDK emerges; pin the version and note the choice + rationale at the top of `dispatch-llm.ts`.
2. `src/models.ts`: port the catalog pattern; connectai's own list = `DEFAULT_MODEL` (strong Anthropic Sonnet-class) + `INGEST_MODEL` (Haiku-class). Drop OpenAI/Gemini/NVIDIA/openclaw/BYOK.
3. `src/dispatch-llm.ts`: port `dispatchLLMCall` request/response (Option A: strip streamText/`stepCountIs`/heartbeat/tool-loop; leave a TODO noting Option B for F8). Keep retry, hard timeout, the 402-circuit helpers (with RetryError/`cause` unwrap; stub/repoint if Anthropic-direct), and structured `AppResult`. Re-point the envelope to `{ workspaceId (required), proposedActionId?, system, messages, model?, validateOutput?, onCall?, onCallFinalized? }`.
4. Rename mock seam `LEGACY_LLM_MOCK_SEED` -> `COBRAIN_LLM_MOCK_SEED` (env, error strings, Zod fixture schema, `*_INVALID_FIXTURE` constant). Keep dev/test-only gating, the `^[a-zA-Z0-9._-]+$` sanitizer, Zod validation, read-once cache + `__resetMockSeedCacheForTests`. Fixtures at `packages/inference/test-fixtures/llm-transcripts/<seed>.json`.
5. `src/budget.ts`: `checkWorkspaceBudget(workspaceId, kind)` reading `Workspace.tokenBudget`/`dailySynthesisBudget` via the `prisma` singleton from `@connectai/database`; `null` = no limit; over-budget returns `err({ code: 'BUDGET_EXCEEDED', statusHint: 429 })`. Call it inside `dispatchLLMCall` BEFORE the audit hook and BEFORE any SDK call. If the daily-synthesis counter source is undefined, enforce `tokenBudget` and leave `dailySynthesisBudget` as a documented TODO.
6. Audit hook: injectable `onCall`/`onCallFinalized` (default no-op), preserving the two-phase shape. Do NOT touch `prisma.auditLog`.
7. Root `eslint.config.mjs`: add a `no-restricted-imports` override (`files: ['**/*.ts']`, `ignores: ['packages/inference/src/dispatch-llm.ts']`) naming the exact SDK package(s) used, each with a `CHOKEPOINT:` message. Preserve existing ignores.
8. `src/index.ts`: barrel `export * from './models'` + `dispatchLLMCall` and public types; do NOT export `__*ForTests` or the mock-seed loader.
9. Tests: mock-seam happy path (canned `finalText`, no network), invalid-fixture error, budget-gate denial (SDK stub never called), and a 402/overload-detector unit test if the circuit is retained.

**Validate (real commands):**
- `npm install`
- `npm run db:generate -w @connectai/database`
- `npx turbo run typecheck` and `npx turbo run lint` (green across workspaces)
- Run the new tests (green).
- Prove the lint rule fires: add a probe `import {...} from '@anthropic-ai/sdk'` in a file OTHER than `dispatch-llm.ts`, run `npx turbo run lint`, confirm it errors, then REMOVE the probe.
- Leave no containers/processes running.

**Constraints:** no git; no modifications to any reference repo; no em dashes in any docs/comments you add (commas/colons/periods/parentheses instead); follow the binding privacy rules in `.claude/rules/database.md` (the chokepoint must not persist raw prompt bodies; audit hashes only).
