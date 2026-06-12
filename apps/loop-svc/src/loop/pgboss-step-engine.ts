// The pg-boss adapter for the StepEngine port (CON-9 / T2). This is the ONLY file in the loop module
// that imports pg-boss; the orchestrator depends on the StepEngine interface, so swapping the
// substrate (e.g. to Inngest) means a sibling adapter, not an orchestrator change.
//
// MAPPING:
//   - defineLoop(runner)  -> stored; on start(), bound to a boss.work(loop.run) handler that builds
//                            a LoopStepContext from the job and invokes the runner.
//   - trigger(input)      -> boss.send(loop.run, { workspaceId, cause }, { ...retry, singletonKey }).
//                            The per-workspace singletonKey makes concurrent triggers (new_data + tick)
//                            collapse to one in-flight run per workspace.
//   - scheduleTick(cron)  -> stored; on start(), bound to a boss.work(loop.tick) handler that fans a
//                            "tick" trigger out per due workspace, plus boss.schedule(loop.tick, cron).
//   - step(name, fn)      -> runs fn inside the run; structured NO-PII logging around it; rethrows on
//                            failure so the loop.run job fails and pg-boss retries with backoff. Steps
//                            must be idempotent (see step-engine.ts durability model).
//
// PRIVACY: job payloads and logs carry only { workspaceId, cause } and step names. No body.

import type PgBoss from "pg-boss";
import {
  QUEUE_LOOP_RUN,
  QUEUE_LOOP_TICK,
  JOB_RETRY_POLICY,
} from "../pgboss.js";
import type {
  DueWorkspaces,
  LoopCause,
  LoopRunInput,
  LoopRunner,
  LoopStepContext,
  StepEngine,
} from "./step-engine.js";

/** The orchestration-only payload carried on a loop.run job. */
export interface LoopRunJob {
  readonly workspaceId: string;
  readonly cause: LoopCause;
}

export interface PgBossStepEngineDeps {
  readonly boss: PgBoss;
  /** Override the loop.run queue (default {@link QUEUE_LOOP_RUN}). */
  readonly runQueue?: string;
  /** Override the loop.tick queue (default {@link QUEUE_LOOP_TICK}). */
  readonly tickQueue?: string;
  /** Override the per-job retry/backoff policy (default {@link JOB_RETRY_POLICY}). */
  readonly retryPolicy?: Record<string, unknown>;
  /** Log sink (default console.log with the loop-svc prefix). NO-PII. */
  readonly log?: (message: string) => void;
}

/** Per-workspace singleton key so a new_data trigger and a tick fan-out collapse to one in-flight run. */
function loopSingletonKey(workspaceId: string): string {
  return `loop:${workspaceId}`;
}

export class PgBossStepEngine implements StepEngine {
  private readonly boss: PgBoss;
  private readonly runQueue: string;
  private readonly tickQueue: string;
  private readonly retryPolicy: Record<string, unknown>;
  private readonly log: (message: string) => void;

  private runner: LoopRunner | null = null;
  private tick: { cron: string; dueWorkspaces: DueWorkspaces } | null = null;
  private started = false;

  constructor(deps: PgBossStepEngineDeps) {
    this.boss = deps.boss;
    this.runQueue = deps.runQueue ?? QUEUE_LOOP_RUN;
    this.tickQueue = deps.tickQueue ?? QUEUE_LOOP_TICK;
    this.retryPolicy = deps.retryPolicy ?? (JOB_RETRY_POLICY as Record<string, unknown>);
    this.log = deps.log ?? ((m) => console.log(`[loop-svc] ${m}`));
  }

  defineLoop(runner: LoopRunner): void {
    this.runner = runner;
  }

  async trigger(input: LoopRunInput): Promise<void> {
    await this.boss.send(
      this.runQueue,
      { workspaceId: input.workspaceId, cause: input.cause } satisfies LoopRunJob,
      { ...this.retryPolicy, singletonKey: loopSingletonKey(input.workspaceId) },
    );
  }

  async scheduleTick(cron: string, dueWorkspaces: DueWorkspaces): Promise<void> {
    this.tick = { cron, dueWorkspaces };
  }

  async start(): Promise<void> {
    if (this.started) return;
    if (!this.runner) {
      throw new Error("PgBossStepEngine.start: defineLoop must be called before start");
    }
    this.started = true;

    const runner = this.runner;

    // loop.run: execute ONE workspace's reason->propose loop run.
    this.boss.work<LoopRunJob>(this.runQueue, async ([job]) => {
      const { workspaceId, cause } = job.data;
      const runId = job.id;
      const ctx: LoopStepContext = {
        workspaceId,
        cause,
        runId,
        step: async <T>(name: string, fn: () => Promise<T>): Promise<T> => {
          this.log(`loop.run ${workspaceId} (cause=${cause}) step:${name} start`);
          try {
            const out = await fn();
            this.log(`loop.run ${workspaceId} step:${name} ok`);
            return out;
          } catch (e) {
            // Rethrow so the WHOLE loop.run job fails and pg-boss retries it with backoff. Steps are
            // idempotent, so a re-delivery that re-runs earlier steps never duplicates work.
            this.log(
              `loop.run ${workspaceId} step:${name} FAILED: ${e instanceof Error ? e.message : String(e)}`,
            );
            throw e;
          }
        },
        log: (message: string) => this.log(`loop.run ${workspaceId}: ${message}`),
      };
      await runner(ctx);
    });

    // loop.tick: the periodic safety-net fan-out. Resolve due workspaces, trigger a "tick" run each.
    if (this.tick) {
      const { cron, dueWorkspaces } = this.tick;
      this.boss.work<unknown>(this.tickQueue, async () => {
        const workspaceIds = await dueWorkspaces();
        this.log(`loop.tick due workspaces: ${workspaceIds.length}`);
        for (const workspaceId of workspaceIds) {
          await this.trigger({ workspaceId, cause: "tick" });
        }
      });
      await this.boss.schedule(this.tickQueue, cron);
    }
  }
}
