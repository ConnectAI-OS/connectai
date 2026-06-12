// The LoopOrchestrator (CON-9 / T2). The per-workspace continuous loop that replaces the M4 scheduled
// pass as the driver. It owns the reason -> propose shape of a loop run and the hybrid trigger wiring;
// it talks ONLY to the StepEngine port and the LoopStages port, so neither the durable substrate
// (pg-boss today) nor the stage bodies (M4 insight pass today; detectors + proposed actions in T3)
// leak into it.
//
// HYBRID TRIGGER (gap-audit §6 T2):
//   - new_data: onNewData(workspaceId), called from the sync.connection success path (handlers.ts),
//     so the loop reasons over the JUST-SYNCED brain. This is the primary, freshness-guaranteeing route.
//   - tick: scheduleTick(cron) registers the periodic safety-net fan-out, so a workspace that did not
//     sync this window (or whose chained trigger was lost) still gets a periodic run.
//   Both collapse to one in-flight run per workspace via the engine's per-workspace singletonKey.
//
// PRIVACY: drives orchestration only; the stages own all reads/writes. Logs carry no body.

import type { LoopStages, ProposeResult, ReasonResult } from "./stages.js";
import type { LoopStepContext, StepEngine } from "./step-engine.js";

export interface LoopOrchestratorDeps {
  readonly engine: StepEngine;
  readonly stages: LoopStages;
}

export class LoopOrchestrator {
  private readonly engine: StepEngine;
  private readonly stages: LoopStages;

  constructor(deps: LoopOrchestratorDeps) {
    this.engine = deps.engine;
    this.stages = deps.stages;
  }

  /**
   * Register the per-run handler with the step engine. One loop run = reason, then (if reason allows)
   * propose, each a durable, retryable step.
   */
  register(): void {
    this.engine.defineLoop(async (ctx: LoopStepContext) => {
      const reason: ReasonResult = await ctx.step("reason", () => this.stages.reason(ctx));
      if (!reason.shouldPropose) {
        ctx.log(`reason: skipping propose (${reason.note})`);
        return;
      }
      const propose: ProposeResult = await ctx.step("propose", () =>
        this.stages.propose(ctx, reason),
      );
      ctx.log(
        `propose: ${propose.proposalsCreated} created, ` +
          `${propose.proposalsSkippedDuplicate} duplicate ` +
          `(${Object.entries(propose.byType).map(([t, n]) => `${t}=${n}`).join(", ") || "none"})`,
      );
    });
  }

  /**
   * Hybrid trigger A (new_data): trigger a loop run for a workspace that just ingested new data.
   * Called from the sync.connection success path. Idempotent per workspace via the engine.
   */
  async onNewData(workspaceId: string): Promise<void> {
    await this.engine.trigger({ workspaceId, cause: "new_data" });
  }

  /** Hybrid trigger B (tick): register the periodic safety-net fan-out over due workspaces. */
  async scheduleTick(cron: string): Promise<void> {
    await this.engine.scheduleTick(cron, () => this.stages.dueWorkspaces());
  }

  /** Wire the loop's handlers + schedules onto the underlying runtime. */
  async start(): Promise<void> {
    await this.engine.start();
  }
}
