// The STEP-LEDGER PORT (CON-27). The observability + resumability substrate the pg-boss StepEngine
// writes a loop run through. It is a SEPARATE port from the StepEngine: the engine owns "run this
// step durably / retry on failure"; the ledger owns "record what happened and let a retry skip a
// completed step". Keeping them separate means the ledger is OPTIONAL (an engine built without one
// behaves exactly as the CON-9 skeleton did) and SWAPPABLE (a future Inngest adapter that has native
// step memoization can supply a no-op ledger, or none).
//
// RESUMABILITY (the capability CON-9 deferred): completedStep() is the cross-retry memoization
// lookup. Before running a step, the engine asks the ledger whether that (runId, name) already
// SUCCEEDED; if so it replays the stored result instead of re-running the body. This is exactly the
// "skip already-completed steps on re-delivery" CON-9's step-engine.ts notes a later adapter would
// add behind the same interface.
//
// PRIVACY (database.md, BINDING): NO-PII. The ledger persists only orchestration ids, the step name,
// status, timing, the stage's NO-PII result summary (ReasonResult / ProposeResult), and a truncated
// orchestration error string. A step body that wants to memoize a result MUST return a NO-PII value
// (the loop's reason/propose results are counts + notes; they satisfy this by contract).

/** Terminal + in-flight states a run or step can be in (mirrors the LoopRun / LoopRunStep columns). */
export type LedgerStatus = "RUNNING" | "SUCCEEDED" | "FAILED";

/** A SUCCEEDED step's memoized outcome, returned by {@link StepLedger.completedStep}. */
export interface CompletedStep {
  readonly name: string;
  /** The step body's persisted NO-PII return value, replayed verbatim on resume. */
  readonly result: unknown;
}

/** One persisted step within a run, for the observability read. */
export interface LedgerStepRecord {
  readonly name: string;
  readonly status: LedgerStatus;
  readonly result: unknown;
  readonly error: string | null;
  readonly startedAt: Date;
  readonly finishedAt: Date | null;
}

/** One persisted loop run plus its steps, newest-first from {@link StepLedger.recentRuns}. */
export interface LedgerRunRecord {
  readonly id: string;
  readonly workspaceId: string;
  readonly cause: string;
  readonly status: LedgerStatus;
  readonly attempt: number;
  readonly error: string | null;
  readonly startedAt: Date;
  readonly finishedAt: Date | null;
  readonly steps: ReadonlyArray<LedgerStepRecord>;
}

/**
 * The durable ledger a loop run is recorded through. The pg-boss engine calls beginRun -> (per step:
 * completedStep | beginStep -> finishStep) -> finishRun. Every method is idempotent on its keys so a
 * re-delivered job re-opens the same run row and reuses its completed steps.
 */
export interface StepLedger {
  /**
   * Open (first delivery) or re-open (retry) the run row keyed by the pg-boss job id. Idempotent:
   * a re-delivery increments {@link LedgerRunRecord.attempt} and clears the prior terminal state.
   * Returns the attempt number for this delivery (0 on the first), for observability + logging.
   */
  beginRun(input: { runId: string; workspaceId: string; cause: string }): Promise<{ attempt: number }>;

  /** Finalize the run row with a terminal status and (on failure) a truncated NO-PII error. */
  finishRun(input: { runId: string; status: "SUCCEEDED" | "FAILED"; error?: string }): Promise<void>;

  /**
   * The resumability lookup: a SUCCEEDED step's memoized result for (runId, name), or null if the
   * step has not completed yet. A FAILED or RUNNING step returns null so the engine re-runs it.
   */
  completedStep(runId: string, name: string): Promise<CompletedStep | null>;

  /** Mark a step RUNNING (idempotent on (runId, name); resets a prior FAILED step to RUNNING). */
  beginStep(input: { runId: string; workspaceId: string; name: string }): Promise<void>;

  /** Finalize a step with a terminal status, its NO-PII result (on success) or NO-PII error. */
  finishStep(input: {
    runId: string;
    name: string;
    status: "SUCCEEDED" | "FAILED";
    result?: unknown;
    error?: string;
  }): Promise<void>;

  /**
   * Observability read: the most recent runs (optionally for one workspace), newest first, each
   * with its steps. Powers the worker's internal /loop/runs surface and operator inspection.
   */
  recentRuns(input: { workspaceId?: string; limit: number }): Promise<ReadonlyArray<LedgerRunRecord>>;
}

/**
 * Collapse any thrown value to a bounded, NO-PII orchestration error string for the ledger. The
 * loop's stages are NO-PII by contract, so a stage error is an orchestration error (a DB blip, a
 * provider throttle), never a raw body. Truncated so a pathological message cannot bloat a row.
 */
export function toLedgerError(e: unknown, maxLen = 500): string {
  const name = e instanceof Error ? e.name : "Error";
  const message = e instanceof Error ? e.message : String(e);
  return `${name}: ${message}`.slice(0, maxLen);
}
