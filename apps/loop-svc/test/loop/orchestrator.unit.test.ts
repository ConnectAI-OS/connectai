// Unit tests for the LoopOrchestrator (CON-9 / T2), isolated from pg-boss via a fake StepEngine that
// captures the runner / triggers / tick and can drive one loop run with a trivial ctx (step = run fn).
// Asserts the reason -> propose shape:
//   - reason runs first; propose runs only when reason.shouldPropose is true, and receives the reason.
//   - a "skip" reason short-circuits before propose.
//   - onNewData triggers a "new_data" run; scheduleTick wires the stages' dueWorkspaces source.
//   - a stage error propagates out of the run (so the engine fails the job).
//
// No em dashes (CLAUDE.md).

import { describe, expect, it, vi } from "vitest";
import { LoopOrchestrator } from "../../src/loop/orchestrator.js";
import type { LoopStages, ProposeResult, ReasonResult } from "../../src/loop/stages.js";
import type {
  DueWorkspaces,
  LoopRunInput,
  LoopRunner,
  LoopStepContext,
  StepEngine,
} from "../../src/loop/step-engine.js";

/** A StepEngine test double: records wiring and can execute the registered runner once. */
class FakeStepEngine implements StepEngine {
  runner: LoopRunner | null = null;
  triggers: LoopRunInput[] = [];
  tick: { cron: string; dueWorkspaces: DueWorkspaces } | null = null;
  started = false;

  defineLoop(runner: LoopRunner): void {
    this.runner = runner;
  }
  async trigger(input: LoopRunInput): Promise<void> {
    this.triggers.push(input);
  }
  async scheduleTick(cron: string, dueWorkspaces: DueWorkspaces): Promise<void> {
    this.tick = { cron, dueWorkspaces };
  }
  async start(): Promise<void> {
    this.started = true;
  }

  /** Drive one loop run with a ctx whose `step` simply runs the fn (no durability layer under test). */
  async runOnce(input: LoopRunInput): Promise<void> {
    if (!this.runner) throw new Error("no runner registered");
    const ctx: LoopStepContext = {
      ...input,
      runId: "fake-run",
      step: async <T>(_name: string, fn: () => Promise<T>): Promise<T> => fn(),
      log: () => undefined,
    };
    await this.runner(ctx);
  }
}

function makeStages(overrides: Partial<LoopStages> = {}): LoopStages {
  return {
    dueWorkspaces: vi.fn(async () => ["ws-a", "ws-b"]),
    reason: vi.fn(async (): Promise<ReasonResult> => ({ shouldPropose: true, note: "ok" })),
    propose: vi.fn(
      async (): Promise<ProposeResult> => ({
        proposalsCreated: 2,
        proposalsSkippedDuplicate: 1,
        byType: { UNANSWERED_EMAIL: 2 },
      }),
    ),
    ...overrides,
  };
}

describe("LoopOrchestrator run shape", () => {
  it("runs reason then propose, passing the reason result to propose", async () => {
    const engine = new FakeStepEngine();
    const stages = makeStages();
    new LoopOrchestrator({ engine, stages }).register();

    await engine.runOnce({ workspaceId: "ws-1", cause: "new_data" });

    expect(stages.reason).toHaveBeenCalledTimes(1);
    expect(stages.propose).toHaveBeenCalledTimes(1);
    // propose receives (ctx, reason); ctx extends the run input, so assert the carried fields.
    const proposeArgs = vi.mocked(stages.propose).mock.calls[0];
    expect(proposeArgs?.[0]).toMatchObject({ workspaceId: "ws-1", cause: "new_data" });
    expect(proposeArgs?.[1]).toEqual({ shouldPropose: true, note: "ok" });
  });

  it("skips propose when reason says shouldPropose=false", async () => {
    const engine = new FakeStepEngine();
    const stages = makeStages({
      reason: vi.fn(async () => ({ shouldPropose: false, note: "no signal" })),
    });
    new LoopOrchestrator({ engine, stages }).register();

    await engine.runOnce({ workspaceId: "ws-1", cause: "tick" });

    expect(stages.reason).toHaveBeenCalledTimes(1);
    expect(stages.propose).not.toHaveBeenCalled();
  });

  it("propagates a reason-stage error out of the run (so the engine fails the job)", async () => {
    const engine = new FakeStepEngine();
    const stages = makeStages({
      reason: vi.fn(async () => {
        throw new Error("reason failed");
      }),
    });
    new LoopOrchestrator({ engine, stages }).register();

    await expect(engine.runOnce({ workspaceId: "ws-1", cause: "manual" })).rejects.toThrow(
      "reason failed",
    );
    expect(stages.propose).not.toHaveBeenCalled();
  });
});

describe("LoopOrchestrator triggers", () => {
  it("onNewData triggers a 'new_data' run for the workspace", async () => {
    const engine = new FakeStepEngine();
    const orch = new LoopOrchestrator({ engine, stages: makeStages() });

    await orch.onNewData("ws-9");

    expect(engine.triggers).toEqual([{ workspaceId: "ws-9", cause: "new_data" }]);
  });

  it("scheduleTick wires the stages' dueWorkspaces as the tick fan-out source", async () => {
    const engine = new FakeStepEngine();
    const stages = makeStages();
    const orch = new LoopOrchestrator({ engine, stages });

    await orch.scheduleTick("5 * * * *");

    expect(engine.tick?.cron).toBe("5 * * * *");
    const ids = await engine.tick?.dueWorkspaces();
    expect(ids).toEqual(["ws-a", "ws-b"]);
    expect(stages.dueWorkspaces).toHaveBeenCalledTimes(1);
  });

  it("start() delegates to the engine", async () => {
    const engine = new FakeStepEngine();
    const orch = new LoopOrchestrator({ engine, stages: makeStages() });
    await orch.start();
    expect(engine.started).toBe(true);
  });
});
