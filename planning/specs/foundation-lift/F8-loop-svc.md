# F8: loop-svc Thin Slice (post-MVP-0)

> **POST-MVP-0. This is the LATER stage.** F1 through F7 are the MVP-0 surface (connected + queryable + a small proof of action via the route-driven approval path). F8 is the first slice of the continuous per-workspace loop engine: the REBUILD. It depends on F6 (tool bus) and F7 (approval + ledger) being merged into the epic. Do not start F8 until both are in `epic/foundation-lift`. No em dashes in prose (CLAUDE.md); use commas, colons, periods, or parentheses.
>
> Sources are read-only reference repos under `/home/thor/repos/crew-workforce` (predecessor). Never modify them. This stage lifts the dispatcher SCAFFOLDING (the concurrency / durability / drain patterns) and re-keys it from per-Worker to per-WORKSPACE, then DROPS the Run / RunStep / Issue / skill-spec execution core (the wrong shape for a continuous loop).

## Objective

Stand up `apps/loop-svc` (`@connectai/loop-svc`): a standalone worker process that runs a single, thin, durable pass of the continuous per-workspace loop. The thin slice proves the spine of the REBUILD end to end:

1. **Claim a workspace** under per-workspace single-flight (the lifted claim-CAS pattern, re-keyed from `Worker.currentRunId @unique` to a per-workspace claim).
2. **Sense:** query the company brain through the F6 tool/query bus (read-side tools only; no mutation).
3. **Derive:** synthesize one insight via the F3 inference chokepoint (`dispatchLLMCall`, the sole legal LLM entry), budget-gated on `Workspace.tokenBudget` / `dailySynthesisBudget`.
4. **Propose:** create an `Insight` + a `ProposedAction` in state `PENDING` through the F7 approval path. The loop NEVER executes the action: it hands off to the F7 gate (owner approves with one tap; the gate executes and writes the hash-chained ledger row). The act side stays human-gated.
5. **Drain:** SIGTERM stops claiming, lets the in-flight pass finish (or checkpoints it), and releases the workspace claim cleanly.

connectai replaces predecessor's discrete `trigger -> Run` dispatch with a continuous `sense -> derive -> propose -> act -> learn` loop, per workspace (CLAUDE.md). The thin slice lands `sense -> derive -> propose` only; `act` is the F7 gate, `learn` (LearningSignal -> brain write) is post-MVP. Full continuity (always-on re-sync cadence), cross-workspace fairness, ingestion-as-its-own-service, and the browser-worker are all post-MVP-0 and out of scope here.

This is engine-scaffolding plus one vertical pass, not the full loop. The point is to lift the hardened concurrency / durability / drain patterns once, re-keyed correctly, so the full loop builds on a proven substrate.

## Depends on

- **F6 (tool/query bus)** for the sense step: the read-side tools the loop calls to query the brain (`packages/tool-bus`, envelope keyed `workspaceId` / `proposedActionId`). The loop must go through the bus, not raw repositories, so auth / audit stages run and the LLM cannot bypass it.
- **F7 (approval gate + lean hashed ledger)** for the propose / act boundary: the `ProposedAction` state machine (`PENDING -> APPROVED/EDITED -> EXECUTED`), first-class idempotent resume, the hash-chained `ActionLedgerEntry`. The loop produces `PENDING` proposals; F7 owns everything downstream.
- **F3 (inference chokepoint)** transitively (via F6's reasoning tools and the derive step's direct `dispatchLLMCall`): single lint-enforced LLM entry, budget gate on `Workspace.tokenBudget` / `dailySynthesisBudget`.
- **F1 (auth + tenancy spine)** transitively: every loop query and write is `workspaceId`-scoped through the scoped repository ports and the ALS-bound Prisma `$extends` assertion. The loop is a privileged SYSTEM initiator but is still tenant-bound: a pass for workspace A must never read or write workspace B.
- **D2 (durable execution):** pg-boss + the explicit `ProposedAction` state machine, NOT Inngest (PLAN.md section 0, ERD.md section 5, section 6). pg-boss carries the sense / derive jobs; the `ProposedAction` row IS the durable state for the act boundary. predecessor's runtime is Postgres-row-state + heartbeat reaping with no durable-step engine, so the Postgres path lets us lift predecessor's dispatcher patterns directly while reusing connectai's existing proposal / ledger / budget columns.

## Source files to lift

All paths under `crew-workforce/agent-runtime-service/apps/api/src/`. Verdicts: **LA** lift-and-adapt (lift the file, re-key per-Worker -> per-workspace, swap the Run/skill-spec core), **RP** reuse-pattern-rebuild, **DROP**.

| Source file | Symbols to lift | Verdict | What to re-key / drop |
|---|---|---|---|
| `dispatcher/dispatcher.ts` | `claimRun` (CAS via `updateMany` predicate + P2002 catch), `transitionRunToTerminal` (idempotent terminal flip gated on `updateMany.count`, tx-composition via `options.tx`), `consumeCancellations` (`UPDATE ... FOR UPDATE SKIP LOCKED RETURNING`, pre-stamp `processedAt`), `tick` re-entrancy guard, recursive `setTimeout` + exponential backoff (`nextTickDelayMs`, `DISPATCH_BACKOFF_MULTIPLIER_CAP`), `start` / `stop` drain | LA | Re-key `claimRun`: the Worker.currentRunId CAS becomes a per-workspace claim (claim row CAS or pg-boss concurrency key = workspaceId). Re-key `transitionRunToTerminal` -> a per-pass terminal transition keyed on the loop-pass row, keeping the count-gated idempotency. Re-purpose `consumeCancellations`'s SKIP-LOCKED claim as the **workspace-claim** query (claim the next due workspace). DROP the Run / Issue / heartbeat / skill-spec side effects. |
| `dispatcher/run-executor.ts` | `tryLaunchRunExecutor` shape (cap check -> claim -> spawn -> register in `_activeExecutors`), `MAX_CONCURRENT_EXECUTORS` per-replica cap, `drainActiveExecutors`, `launchEligibleExecutors` (batch claim with headroom), the `_activeExecutors` Map + `promise.finally` cleanup, `ExecutorLaunchOutcome` discriminators | LA | Keep the per-replica cap + `_activeExecutors` drain pattern verbatim (re-key to per-workspace passes). REBUILD the executor BODY: replace the `compileToolsForRun` / `assembleSystemPrompt` / `dispatchClaimedRun` / `verifyCompletion` LLM-run core with `sense -> derive -> propose`. DROP all RunArtifact / chat-fallback / skill-spec / `legacy skill catalog` machinery. |
| `dispatcher/cron-tick.ts` | `runCronTick` advisory-lock pattern (`pg_try_advisory_xact_lock(hashtext('cron-tick'))` in a tx, lock auto-releases on commit), `CronTickResult` discriminators, the post-tx drain-outside-the-lock pattern, `isCronDue` cadence math | LA | Keep the advisory-lock-per-tick pattern (re-key the lock string to `'loop-tick'`). The "schedule polling" becomes "select due workspaces" (per-workspace re-sync cadence; thin slice can fire on demand / one workspace). DROP the issue-backstop, the `resolveSkillSpecForRun` skill-spec resolution, and the Run-row inserts. |
| `cron/in-process-timer.ts` | `startInProcessCronTimers` / `stopInProcessCronTimers` (setInterval handles replacing external cron, `.unref()`, `safeFire` wrapper, self-rescheduling `setTimeout` drift-free chain, `IN_PROCESS_CRON_ENABLED` toggle) | LA | Replaces Railway / external cron with in-process timers. Keep `safeFire` + `.unref()` + the drift-free self-rescheduling pattern. The thin slice needs one timer: the loop-tick that claims due workspaces. DROP reap / audit-integrity / spawn-sweep / chat-tick timers (no Run/heartbeat model to reap). |
| `runtime/heartbeat.ts` | `upsertHeartbeat` (single-statement INSERT/UPSERT with status-gated `WHERE EXISTS`, terminal-resurrection guard), `HEARTBEAT_TTL_MS`, batching (`HEARTBEAT_REFRESH_MIN_INTERVAL_MS`, `clearHeartbeatCache`) | RP / mostly DROP | The heartbeat stall-reaper model is the thing D2 deliberately REPLACES: it cannot resume mid-step (it can only reap a stalled run to a terminal failure, losing the work). pg-boss job durability + the `ProposedAction` state machine supersede it. Lift only the **single-statement status-gated upsert PATTERN** if a liveness marker is wanted on the workspace-claim row (claim-lease / fencing); do NOT lift the reaper-as-recovery model. |
| `runtime/cancel-registry.ts` | `registerRunController` / `abortRun` / `clearRunController` (in-memory `Map<string, AbortController>` per run, crash-blows-it-away semantics, `AbortSignal.any` chaining note) | LA | Re-key per-run -> per-workspace-pass. Provides the in-memory `AbortController` so a SIGTERM drain or an operator cancel can abort an in-flight `dispatchLLMCall` within milliseconds. Keep the "crash blows the map away; rebuild on boot" contract; the durable truth is the pg-boss job + the `ProposedAction` row, not this map. |

### Files to DROP / REBUILD (do not lift)

| Source | Reason |
|---|---|
| `dispatch/claimed-run.ts` | The Run / skill-spec execution core (`getSkillSpec`, `spec.recipe`, `compileToolsForRun`, `assembleSystemPrompt`, `verifyCompletion`). Wrong shape: discrete task vs continuous loop. REBUILD as the thin `sense -> derive -> propose` body. |
| `tools/compile.ts` | Skill-spec -> toolset resolution. The loop's toolset is the F6 bus's read-side query tools, not a per-skill compiled candidate set. DROP. |
| `legacy skill catalog` (+ `skill-packs`) | The whole skill-spec catalog is a pivot casualty (PLAN.md section 3.5). DROP. |
| Run / RunStep / Issue / RunCancellation / RunArtifact models and their side effects | The discrete-task data model. The loop's durable state is `pg-boss` jobs + `Insight` / `ProposedAction` / `ActionLedgerEntry` (ERD.md sections 4.14-4.16). DROP. |

## Target files in connectai

New app `apps/loop-svc` (`@connectai/loop-svc`). A plain Node worker process (no HTTP surface required for the thin slice; a tiny Fastify `/healthz` is acceptable for liveness probes). Consumes `packages/tool-bus` (F6), the F7 proposal / approval service, `packages/inference` (F3), and `packages/database` (F1 scoping + ALS `$extends`).

| Target file | Lifted from | Responsibility |
|---|---|---|
| `apps/loop-svc/src/index.ts` | `apps/api/src/index.ts` boot + `cron/in-process-timer.ts` | Process entrypoint: start pg-boss, start the loop-tick timer, register SIGINT / SIGTERM -> drain. |
| `apps/loop-svc/src/loop/claim.ts` | `dispatcher/dispatcher.ts` `claimRun` | Per-workspace single-flight claim: CAS a `WorkspaceLoopClaim` row (or use a pg-boss singleton job whose concurrency key = `workspaceId`). Returns `{ ok }` / `{ ok:false, reason: 'WORKSPACE_BUSY' | 'WORKSPACE_GONE' }`. |
| `apps/loop-svc/src/loop/tick.ts` | `dispatcher/cron-tick.ts` `runCronTick` | Advisory-lock-guarded tick (`pg_try_advisory_xact_lock(hashtext('loop-tick'))`): select due workspaces, enqueue a pass per workspace into pg-boss, drain the enqueue outside the lock. Thin slice: one workspace at a time. |
| `apps/loop-svc/src/loop/pass.ts` | REBUILD (replaces `dispatch/claimed-run.ts`) | The durable pass body: `sense()` -> `derive()` -> `propose()`. Each is a pg-boss job step so a crash resumes from the last committed step, not from scratch. |
| `apps/loop-svc/src/loop/sense.ts` | NEW (uses F6 bus) | Query the brain via the F6 tool/query bus (read-side tools). No mutation. Returns the context bundle the derive step reasons over. |
| `apps/loop-svc/src/loop/derive.ts` | NEW (uses F3 chokepoint) | One `dispatchLLMCall` through the F3 chokepoint, budget-gated on `Workspace.tokenBudget` / `dailySynthesisBudget`. Produces a candidate insight + drafted action payload. |
| `apps/loop-svc/src/loop/propose.ts` | NEW (uses F7 service) | Write `Insight` + `ProposedAction(state=PENDING)` through the F7 proposal service. Idempotent on a per-pass dedupe key so a pg-boss retry does not double-propose. Hands off to the F7 gate; does NOT execute. |
| `apps/loop-svc/src/loop/registry.ts` | `runtime/cancel-registry.ts` | In-memory `Map<workspacePassId, AbortController>`; `register` / `abort` / `clear`. Crash-blows-it-away; durable truth is pg-boss + the row. |
| `apps/loop-svc/src/loop/concurrency.ts` | `dispatcher/run-executor.ts` `_activeExecutors` + `MAX_CONCURRENT_EXECUTORS` + `drainActiveExecutors` | Per-replica in-flight-pass cap + the SIGTERM drain set. |
| `apps/loop-svc/src/loop/timers.ts` | `cron/in-process-timer.ts` | `safeFire` + `.unref()` + the drift-free self-rescheduling loop-tick; `LOOP_TICK_ENABLED` toggle. |
| `apps/loop-svc/src/pgboss.ts` | NEW | pg-boss client init + queue registration (`loop.sense`, `loop.derive`, `loop.propose`, or one `loop.pass` job with internal steps), retry / backoff policy, graceful `stop()`. |
| `packages/database` (extend) | NEW migration | `WorkspaceLoopClaim` (or equivalent claim-lease row): `{ workspaceId @unique, claimedAt, leaseExpiresAt, replicaId }` for per-workspace single-flight + fencing. Reuses existing `Insight` / `ProposedAction` / `ActionLedgerEntry` / `Workspace.tokenBudget` columns (no new tables for those). |
| `apps/loop-svc/test/loop/*.test.ts` | mirrors `dispatcher/__tests__` discipline | Claim single-flight, idempotent re-propose, SIGTERM drain, budget-gate, tenant isolation (workspace A pass cannot touch workspace B). |

## Implementation steps

1. **Scaffold `apps/loop-svc`** as a workspace package (`@connectai/loop-svc`), plain Node worker, wired into the turborepo (`turbo run typecheck`/`lint`/`build` green across workspaces). Add `pg-boss` as a dependency. Add `/healthz` only if a liveness probe is needed.
2. **pg-boss init** (`pgboss.ts`): boot pg-boss against the same Postgres, register the loop queue(s), set retry / backoff (lift the spirit of the dispatcher's exponential backoff). Graceful `stop()` on SIGTERM.
3. **Per-workspace claim** (`claim.ts`): port `claimRun`'s CAS discipline. Add the `WorkspaceLoopClaim` migration. The claim CAS is `UPDATE WorkspaceLoopClaim SET claimedAt=now, leaseExpiresAt=..., replicaId=... WHERE workspaceId=$1 AND (claimedAt IS NULL OR leaseExpiresAt < now)` returning the affected count, OR a pg-boss singleton-job concurrency key of `workspaceId`. Pick ONE and document why (the claim-row CAS is the closer lift; the pg-boss key is the more durable). Loser gets `WORKSPACE_BUSY`.
4. **Loop tick** (`tick.ts` + `timers.ts`): port `runCronTick`'s `pg_try_advisory_xact_lock(hashtext('loop-tick'))` so two replicas serialize the "select due workspaces" scan. For the thin slice, "due" can be "the one configured demo workspace" or "any workspace not claimed in the last N minutes." Enqueue a pass per due workspace into pg-boss OUTSIDE the lock (lift the cron-tick drain-outside-lock pattern). Wire the in-process self-rescheduling timer from `timers.ts`.
5. **Durable pass** (`pass.ts`): model the pass as a pg-boss job (or three chained jobs `sense -> derive -> propose`). Each step commits its output so a crash resumes from the last committed step. Register an `AbortController` in `registry.ts` and add the pass promise to `concurrency.ts`'s drain set, honoring `MAX_CONCURRENT_PASSES`.
6. **Sense** (`sense.ts`): call the F6 bus read-side tools to assemble the brain context bundle for the workspace. Read-only. The bus envelope is keyed `workspaceId`; no `proposedActionId` yet.
7. **Derive** (`derive.ts`): check the budget gate (`Workspace.tokenBudget` / `dailySynthesisBudget`); if exhausted, terminate the pass cleanly (no proposal, log + release claim). Otherwise one `dispatchLLMCall` through the F3 chokepoint to produce a candidate insight + drafted action payload. The lint rule (F3) blocks any direct SDK import here.
8. **Propose** (`propose.ts`): through the F7 proposal service, write `Insight` + `ProposedAction(state=PENDING)`. Use a per-pass idempotency key so a pg-boss retry of the propose step does not create a duplicate proposal. Do NOT call the connector / `act()`: hand off to the F7 approval gate. The loop's responsibility ends at `PENDING`.
9. **Terminal transition + claim release**: port the count-gated idempotent terminal transition. On pass completion (proposed, or budget-exhausted, or no-insight), release the `WorkspaceLoopClaim` (CAS WHERE replicaId = self so a re-claim by another replica is never clobbered), clear the `AbortController`, drop the pass from the drain set.
10. **SIGTERM drain** (`index.ts`): on SIGTERM, stop the loop-tick timer (`stopInProcessCronTimers` analog), stop claiming new workspaces, await `drainActivePasses()` (lift `drainActiveExecutors`), let pg-boss finish in-flight jobs, then exit. A pass interrupted mid-step is recoverable: pg-boss re-delivers from the last committed step on the next boot.
11. **Boot recovery**: on start, rebuild `AbortController` state for any in-flight pg-boss jobs (the `restoreCancelControllersOnBoot` analog) and release any stale `WorkspaceLoopClaim` leases (where `leaseExpiresAt < now`). The durable truth is the pg-boss job + the proposal row; the in-memory registry is rebuilt, not relied on across a crash.
12. **Tests + validation**: per-workspace single-flight (two concurrent claims, one wins), idempotent re-propose (retry the propose step, exactly one `ProposedAction`), SIGTERM drain (in-flight pass finishes or checkpoints), budget gate (exhausted budget -> no proposal), tenant isolation (a pass for A cannot read/write B). Validate per EXECUTION_PLAN.md: `npm install` clean, `db:generate`, `turbo typecheck`/`lint` green, migration on a throwaway `pgvector/pgvector:pg16` container, tear down all containers.

## Adaptation / coupling to sever

- **Worker -> workspace re-key (the central adaptation).** Every "Worker" in the lifted scaffolding becomes a "workspace." `Worker.currentRunId @unique` (predecessor's one-in-flight-run-per-worker invariant) becomes one-in-flight-pass-per-workspace, enforced by a `WorkspaceLoopClaim` CAS row or a pg-boss concurrency key = `workspaceId`. The single-flight unit shifts from "a worker" to "a workspace."
- **Discrete Run -> continuous pass.** predecessor dispatches a discrete `Run` per trigger and terminates it. connectai runs a continuous per-workspace loop. The thin slice does ONE pass, but the data model and claim are shaped for a recurring cadence (`leaseExpiresAt`, re-sync interval), not a one-shot run.
- **Heartbeat-reap -> durable steps (the D2 sever).** DROP predecessor's `WorkerHeartbeat` stall-reaper as the recovery mechanism. It can only reap a stalled run to a terminal failure: it cannot resume mid-step, so it loses the work. Replace with pg-boss step durability (resume from the last committed step) + the `ProposedAction` state machine for the act boundary. Keep at most the single-statement status-gated upsert PATTERN as a claim-lease liveness marker, not as a reaper.
- **Skill-spec core -> sense/derive/propose.** DROP `claimed-run.ts`, `compile.ts`, `legacy skill catalog`, `verifyCompletion`, the 12-section system-prompt assembly, RunArtifacts, and the chat-fallback machinery. The loop's reasoning is one `dispatchLLMCall` over a brain context bundle, producing an insight + a drafted action, full stop.
- **Cron schedule polling -> due-workspace selection.** `runCronTick`'s cron-string schedule polling (`isCronDue`, `resolveSkillSpecForRun`, the issue-backstop) becomes "select workspaces due for a re-sync pass." Thin slice: one workspace, on demand.
- **Privacy coupling (binding, `.claude/rules/database.md`).** The loop reads the DERIVED brain (facts, summaries, chunks of derived text), never raw provider bodies. Sense goes through the F6 bus, which returns derived content + breadcrumbs. The `ProposedAction.draftPayload` and any `ActionLedgerEntry.inputSummary` for customer-comm sends carry the redacted sentinel, never a real body. The loop never persists a raw body.
- **The loop never executes.** The strongest coupling to sever from "agent runtime" intuition: predecessor's executor RUNS the action. connectai's loop PROPOSES and stops. `act()` happens only behind the F7 owner-approval gate. Nothing mutating leaves the loop without an owner tap (CLAUDE.md, ERD.md section 5, engineering.md SR-4).

## Acceptance criteria

- **The loop claims a workspace, derives an insight, and produces a `ProposedAction` through the F7 path.** A single pass against a seeded brain: claim workspace -> sense via F6 bus -> derive one insight via F3 chokepoint -> write `Insight` + `ProposedAction(state=PENDING)` via the F7 proposal service. The proposal lands in the take-action feed in `PENDING`; the loop does not execute it.
- **Per-workspace single-flight holds.** Two concurrent claim attempts for the same workspace: exactly one wins (`ok`), the other gets `WORKSPACE_BUSY`. No two passes run for one workspace at once. Verified by a concurrent-claim test.
- **SIGTERM drains.** On SIGTERM the service stops claiming, the in-flight pass finishes (or checkpoints via pg-boss), the claim lease releases, and the process exits cleanly. No proposal is half-written; a re-propose after restart is idempotent (exactly one `ProposedAction` per pass).
- **Budget gate enforced.** A workspace with exhausted `tokenBudget` / `dailySynthesisBudget` produces no proposal and releases its claim cleanly (no error, no LLM spend).
- **Tenant isolation holds.** A pass for workspace A never reads or writes workspace B (scoped ports + ALS `$extends`); the tenancy regression discipline from F1 extends to the loop.
- **Validation green:** `npm install`, `db:generate`, `turbo typecheck`/`lint`/`build` across workspaces; the new migration applies on a throwaway pgvector container; no leftover containers / processes.

## Review focus

- **Concurrency / fairness / isolation:** the per-workspace claim CAS is genuinely single-flight (no TOCTOU between select-due and claim); the advisory-lock-per-tick serializes the due-workspace scan across replicas; the per-replica pass cap is honored; a pass is strictly tenant-bound. Fairness across many workspaces is NEW and out of scope for the thin slice (one-workspace-at-a-time is acceptable) but the claim / tick shape must not foreclose round-robin / budget-weighted scheduling later.
- **Durability / resume:** pg-boss step durability actually resumes from the last committed step (not from scratch); the propose step is idempotent under retry; the claim lease + fencing prevents a stale-lease replica from running a second pass; boot recovery releases stale leases and rebuilds in-memory state correctly.
- **Correctness:** the loop goes through the F6 bus (no raw-repository bypass) and the F3 chokepoint (lint blocks direct SDK import); it produces `PENDING` and never executes; the budget gate is checked BEFORE the LLM call; the privacy posture holds (derived only, redacted sentinels, no raw bodies persisted).

## The rebuild's hard parts

- **Durable-execution on pg-boss.** predecessor never had a durable-step engine: its recovery was heartbeat-reap-to-terminal-failure, which loses work. The hard part is shaping the pass as pg-boss steps so a crash mid-derive resumes at derive (not re-sense) and a crash mid-propose resumes at propose without double-writing. This is the load-bearing D2 bet (ERD.md section 6: "if pause/resume plumbing on pg-boss gets heavy, Inngest is the documented pivot"). Get the step boundaries + idempotency keys right, or the durability is illusory.
- **Per-workspace fairness.** The thin slice does one workspace at a time, which is fine for a single demo workspace but does not scale. Real fairness across many workspaces (round-robin, or budget-weighted via `Workspace.tokenBudget`) is NEW: neither reference repo has it (predecessor's fairness unit was a worker, and it was unbounded cross-worker). The claim / tick / lease shape must leave room for a scheduler without a rewrite. Note it; do not build it in F8.
- **Pause-for-approval resume.** The pass produces a `PENDING` proposal and STOPS. The continuation (owner approves -> F7 gate executes -> `EXECUTED` + ledger -> LearningSignal -> brain write) is a SEPARATE durable thread that wakes on the approval event, not a paused-and-resumed loop pass. The hard part is keeping that boundary clean: the loop must not hold a pg-boss job open waiting for a human (jobs are not the place to park for an unbounded human-latency approval). The `ProposedAction` row IS the durable parking spot; F7 owns the resume. F8 must hand off cleanly and let go.

## Risks / open questions

- **Claim mechanism choice (claim-row CAS vs pg-boss concurrency key).** Two valid lifts of the single-flight invariant. The claim-row CAS is the closer port of `claimRun` and gives an explicit lease / fencing row; the pg-boss concurrency key is more durable but couples single-flight to the job engine. Resolve in step 3 and document. Risk: picking the CAS row but forgetting fencing, so a stale-lease replica double-runs.
- **D2 durability depth.** If pg-boss step durability + the `ProposedAction` parking spot get heavy (e.g. the pause-for-approval resume needs richer orchestration state), Inngest is the documented pivot (PLAN.md section 6, ERD.md section 6). Keep the loop-orchestration state engine-agnostic where cheap so the pivot stays contained.
- **Fairness is deferred but shapes the schema.** One-workspace-at-a-time is acceptable for the thin slice, but `WorkspaceLoopClaim` / the tick query should carry enough (last-pass timestamp, budget) that adding a fair scheduler later is additive, not a migration + rewrite.
- **F6 / F7 contracts are upstream and may shift.** F8 depends on the exact shape of the F6 bus read-side tool surface and the F7 proposal-service create API. If F6 / F7 land with different signatures than assumed here, the sense / propose adapters absorb the delta. Open question: does F7 expose a single `createProposal({ insight, action })` entry, or separate `Insight` + `ProposedAction` writes? Assume the former; confirm against the merged F7 doc.
- **Re-sync cadence is undefined for the thin slice.** "Due" is hand-waved to "the demo workspace / not-claimed-recently." The real continuous re-sync cadence (INGESTION.md) is post-MVP-0. Risk: over-building the cadence in F8; keep it trivial and gated behind `LOOP_TICK_ENABLED`.
- **Loop initiator identity in the ledger.** A loop-produced proposal that gets approved writes an `ActionLedgerEntry` whose `actor` is "loop pass id + approving user id." Confirm the F7 ledger write accepts a SYSTEM-initiated proposal with the approver attached at approval time (ERD.md section 4.16: `actor` = loop-pass id plus the approving user id).

## Implementer subagent brief

> Paste this into the implementer subagent. You work ONLY in your assigned worktree. Do NOT run git (the orchestrator handles branch / commit / push / PR). Reference repos under `/home/thor/repos/crew-workforce` are READ-ONLY; never modify them.

**Context:** This is F8, the post-MVP-0 first slice of connectai's continuous per-workspace loop engine (the REBUILD). It depends on F6 (tool/query bus) and F7 (approval gate + hashed ledger) being merged into `epic/foundation-lift`. Decision D2: durable execution = pg-boss + the existing `ProposedAction` state machine, NOT Inngest. You are lifting predecessor's dispatcher SCAFFOLDING (concurrency / durability / drain patterns), re-keying it from per-Worker to per-WORKSPACE, and DROPPING the Run / skill-spec execution core (the wrong shape for a continuous loop).

**Build `apps/loop-svc` (`@connectai/loop-svc`)**, a standalone Node worker (optional `/healthz`), that runs ONE thin durable pass: claim a workspace (per-workspace single-flight) -> sense (F6 bus read-side tools, derived brain only) -> derive (one `dispatchLLMCall` through the F3 chokepoint, budget-gated on `Workspace.tokenBudget` / `dailySynthesisBudget`) -> propose (`Insight` + `ProposedAction(state=PENDING)` through the F7 proposal service). The loop NEVER executes the action: `act()` is the F7 owner-approval gate. SIGTERM drains cleanly.

**Lift (LA, re-key per-Worker -> per-workspace) from `crew-workforce/agent-runtime-service/apps/api/src/`:**
- `dispatcher/dispatcher.ts`: `claimRun` CAS, the count-gated idempotent terminal transition, the `FOR UPDATE SKIP LOCKED` claim, the re-entrancy guard, recursive `setTimeout` + exponential backoff, `start`/`stop` drain.
- `dispatcher/run-executor.ts`: `MAX_CONCURRENT_EXECUTORS` per-replica cap, `_activeExecutors` Map + `promise.finally` cleanup, `drainActiveExecutors`, the launch-outcome discriminators. REBUILD the executor BODY as `sense/derive/propose`.
- `dispatcher/cron-tick.ts`: `pg_try_advisory_xact_lock(hashtext('loop-tick'))` per-tick lock + drain-outside-the-lock pattern.
- `cron/in-process-timer.ts`: `safeFire` + `.unref()` + the drift-free self-rescheduling timer; `LOOP_TICK_ENABLED` toggle.
- `runtime/cancel-registry.ts`: in-memory `AbortController` map, re-keyed per workspace-pass.
- `runtime/heartbeat.ts`: lift ONLY the single-statement status-gated upsert PATTERN as a claim-lease liveness marker if needed. Do NOT lift the reaper-as-recovery model (D2 replaces it).

**DROP / do not lift:** `dispatch/claimed-run.ts`, `tools/compile.ts`, `legacy skill catalog` / `skill-packs`, `verifyCompletion`, RunArtifacts, the 12-section system-prompt assembly, the chat-fallback machinery, and the Run / RunStep / Issue / RunCancellation models.

**New durable pieces:** pg-boss client + queue(s) (`loop.pass` or `loop.sense`/`loop.derive`/`loop.propose`), a `WorkspaceLoopClaim` migration (`{ workspaceId @unique, claimedAt, leaseExpiresAt, replicaId }`) for per-workspace single-flight + fencing. Reuse the existing `Insight` / `ProposedAction` / `ActionLedgerEntry` / `Workspace.tokenBudget` columns (no new tables for those).

**Hard constraints:**
- Single-flight per workspace (claim CAS or pg-boss concurrency key = `workspaceId`); pick one, document why; the loser gets `WORKSPACE_BUSY`.
- Durable steps: a crash mid-pass resumes from the last committed step (pg-boss), not from scratch. The propose step is idempotent under retry (per-pass dedupe key -> exactly one `ProposedAction`).
- The loop produces `PENDING` and STOPS; it never calls `act()` / the connector. Hand off to F7. Do not park a pg-boss job waiting for human approval: the `ProposedAction` row is the durable parking spot.
- Every query goes through the F6 bus; every LLM call through the F3 chokepoint (lint blocks direct SDK imports). Budget gate is checked BEFORE the LLM call.
- Privacy (binding, `.claude/rules/database.md`): derived brain only, never raw provider bodies; redacted sentinel for customer-comm bodies; nothing raw persisted.
- Every read / write is `workspaceId`-scoped (F1 scoped ports + ALS `$extends`); a pass for A must never touch B.
- No em dashes in prose / comments (CLAUDE.md).

**Tests:** per-workspace single-flight (concurrent claim, one wins), idempotent re-propose (retry -> one proposal), SIGTERM drain (in-flight pass finishes / checkpoints, no half-write), budget gate (exhausted -> no proposal, no spend), tenant isolation (A cannot touch B).

**Self-validate with real commands** (do NOT run git): `npm install` clean; `npm run db:generate -w @connectai/database`; `npx turbo run typecheck` + `lint` + `build` green across workspaces; apply the migration on a throwaway `pgvector/pgvector:pg16` container and run the loop-svc tests; tear down every container you start (`docker rm -f`), free ports, leave no stray processes. Report the exact commands and their output.
