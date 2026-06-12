// The STEP-ENGINE PORT (CON-9 / T2). This is the thin interface the LoopOrchestrator talks to, and
// the ONLY swap seam between the continuous loop and its durable execution substrate.
//
// SUBSTRATE DECISION (CEO call on CON-7): the loop runs on pg-boss (the durable queue/retry infra we
// already host in apps/loop-svc), NOT a new vendor. The orchestrator depends on THIS interface, never
// on pg-boss directly, so a later swap to Inngest (or anything else) is a new adapter behind this
// port, not a rewrite of the loop. Revisit Inngest only if step-durability/observability becomes a
// MEASURED bottleneck.
//
// DURABILITY MODEL (what "durable step" means on the pg-boss adapter): a loop run is a durable pg-boss
// job, retried with backoff (JOB_RETRY_POLICY) on failure. A `step()` is a named, structured-logged
// unit of work inside that run; if it throws, the run fails and pg-boss re-delivers it, re-executing
// the steps. Steps MUST therefore be idempotent (the orchestrator's stages persist via dedupe-keyed
// upserts, so a re-run never duplicates). Cross-retry step memoization (skip already-completed steps
// on re-delivery) is NOT provided by the pg-boss adapter and is not needed for the idempotent
// reason/propose stages; it is exactly the kind of capability a future Inngest adapter would add
// behind this same interface. Naming steps here keeps that upgrade a drop-in.
//
// PRIVACY: a trigger / job payload carries only orchestration ids (workspaceId, cause). No body /
// subject / address ever rides on a loop job (mirrors the M3 sync jobs; .claude/rules/database.md).

/** Why a loop run was triggered. Drives the hybrid-trigger semantics and is logged for observability. */
export type LoopCause = "new_data" | "tick" | "manual";

/** The minimal identity of a loop run: which workspace, and why it fired. */
export interface LoopRunInput {
  readonly workspaceId: string;
  readonly cause: LoopCause;
}

/**
 * The context one loop run executes in. The orchestrator's runner receives this and drives its stages
 * through `step()`. `runId` is the underlying durable job id (pg-boss job id), surfaced for log
 * correlation.
 */
export interface LoopStepContext extends LoopRunInput {
  readonly runId: string;
  /**
   * Run a named step. At-least-once with retry/backoff on failure (the adapter rethrows a step error
   * so the whole run fails and is re-delivered). Steps must be idempotent.
   */
  step<T>(name: string, fn: () => Promise<T>): Promise<T>;
  /** Structured, NO-PII log line scoped to this run. */
  log(message: string): void;
}

/** The per-run handler the orchestrator registers via {@link StepEngine.defineLoop}. */
export type LoopRunner = (ctx: LoopStepContext) => Promise<void>;

/** Source of the workspaces a periodic tick should fan a run out over (the safety-net trigger). */
export type DueWorkspaces = () => Promise<readonly string[]>;

/**
 * The durable step engine the loop runs on. An adapter (pg-boss today) implements this; the
 * orchestrator depends only on it.
 */
export interface StepEngine {
  /** Register the function that executes one loop run. Call once before {@link start}. */
  defineLoop(runner: LoopRunner): void;

  /**
   * Durably trigger one loop run for a workspace. Idempotent per workspace while a run is in flight
   * (the pg-boss adapter uses a per-workspace singletonKey), so a new-data trigger and a tick fan-out
   * landing together never double-run a workspace.
   */
  trigger(input: LoopRunInput): Promise<void>;

  /**
   * Register the periodic tick (the safety-net trigger). On each fire the engine resolves the due
   * workspaces and triggers a `cause: "tick"` run for each. Call once before {@link start}.
   */
  scheduleTick(cron: string, dueWorkspaces: DueWorkspaces): Promise<void>;

  /** Wire the engine's handlers and schedules onto the underlying runtime. Idempotent. */
  start(): Promise<void>;
}
