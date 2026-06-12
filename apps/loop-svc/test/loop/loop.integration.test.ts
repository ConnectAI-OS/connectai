// Integration test for the LoopOrchestrator wired to the REAL PgBossStepEngine (CON-9 / T2), via a
// fake boss that captures handlers/sends/schedules. This proves the end-to-end path the success
// criteria asks for: a loop.run job actually drives reason -> propose through the adapter's step
// machinery, and BOTH triggers (new_data + tick) reach the same per-workspace loop.run with the
// idempotency singletonKey. Stages are faked (the orchestrator/engine contract is what is under
// test, not the M4 insight bodies); prisma is unused because the fake stages are injected.
//
// No em dashes (CLAUDE.md).

import { describe, expect, it } from "vitest";
import type PgBoss from "pg-boss";
import type { PrismaClient } from "@connectai/database";
import { buildLoopOrchestrator } from "../../src/loop/index.js";
import type { LoopStages } from "../../src/loop/stages.js";
import { QUEUE_LOOP_RUN, QUEUE_LOOP_TICK } from "../../src/pgboss.js";
import { InMemoryStepLedger } from "./fake-step-ledger.js";

type WorkHandler = (jobs: unknown) => Promise<unknown>;

function fakeBoss(): {
  boss: PgBoss;
  handlers: Map<string, WorkHandler>;
  sent: Array<{ name: string; data: { workspaceId: string; cause: string }; opts: Record<string, unknown> }>;
  scheduled: Array<{ name: string; cron: string }>;
} {
  const handlers = new Map<string, WorkHandler>();
  const sent: Array<{ name: string; data: { workspaceId: string; cause: string }; opts: Record<string, unknown> }> = [];
  const scheduled: Array<{ name: string; cron: string }> = [];
  const boss = {
    work: (name: string, handler: WorkHandler) => handlers.set(name, handler),
    send: async (name: string, data: { workspaceId: string; cause: string }, opts: Record<string, unknown>) => {
      sent.push({ name, data, opts });
    },
    schedule: async (name: string, cron: string) => {
      scheduled.push({ name, cron });
    },
  } as unknown as PgBoss;
  return { boss, handlers, sent, scheduled };
}

function recordingStages(): { stages: LoopStages; calls: string[] } {
  const calls: string[] = [];
  const stages: LoopStages = {
    dueWorkspaces: async () => ["ws-a", "ws-b"],
    reason: async (input) => {
      calls.push(`reason:${input.workspaceId}:${input.cause}`);
      return { shouldPropose: true, note: "ok" };
    },
    propose: async (input) => {
      calls.push(`propose:${input.workspaceId}:${input.cause}`);
      return { proposalsCreated: 1, proposalsSkippedDuplicate: 0, byType: { UNANSWERED_EMAIL: 1 } };
    },
  };
  return { stages, calls };
}

describe("LoopOrchestrator + PgBossStepEngine integration", () => {
  it("a loop.run job drives reason -> propose through the real adapter, recording the run in the ledger", async () => {
    const { boss, handlers } = fakeBoss();
    const { stages, calls } = recordingStages();
    const ledger = new InMemoryStepLedger();
    const orch = buildLoopOrchestrator({
      boss,
      prisma: {} as PrismaClient,
      stages,
      ledger,
      log: () => undefined,
    });
    await orch.scheduleTick("5 * * * *");
    await orch.start();

    const runHandler = handlers.get(QUEUE_LOOP_RUN);
    if (!runHandler) throw new Error("loop.run handler not registered");
    await runHandler([{ id: "job-1", data: { workspaceId: "ws-a", cause: "new_data" } }]);

    expect(calls).toEqual(["reason:ws-a:new_data", "propose:ws-a:new_data"]);
    // CON-27: the durable ledger captured the run + both steps for observability.
    const run = ledger.runs.get("job-1");
    expect(run).toMatchObject({ workspaceId: "ws-a", cause: "new_data", status: "SUCCEEDED" });
    const recorded = await ledger.recentRuns({ workspaceId: "ws-a", limit: 5 });
    expect(recorded[0]?.steps.map((s) => s.name)).toEqual(["reason", "propose"]);
  });

  it("onNewData and the tick both enqueue the same per-workspace loop.run (idempotency key)", async () => {
    const { boss, handlers, sent, scheduled } = fakeBoss();
    const { stages } = recordingStages();
    const orch = buildLoopOrchestrator({ boss, prisma: {} as PrismaClient, stages, ledger: null, log: () => undefined });
    await orch.scheduleTick("5 * * * *");
    await orch.start();

    // new_data trigger
    await orch.onNewData("ws-a");
    // periodic tick fan-out
    const tickHandler = handlers.get(QUEUE_LOOP_TICK);
    if (!tickHandler) throw new Error("loop.tick handler not registered");
    await tickHandler([{}]);

    expect(scheduled).toContainEqual({ name: QUEUE_LOOP_TICK, cron: "5 * * * *" });
    const runsForWsA = sent.filter((s) => s.name === QUEUE_LOOP_RUN && s.data.workspaceId === "ws-a");
    // one from new_data, one from the tick fan-out; both carry the SAME singletonKey so pg-boss
    // collapses them to a single in-flight run.
    expect(runsForWsA).toHaveLength(2);
    expect(runsForWsA.map((s) => s.data.cause)).toEqual(["new_data", "tick"]);
    expect(new Set(runsForWsA.map((s) => s.opts["singletonKey"]))).toEqual(new Set(["loop:ws-a"]));
  });

  it("does not propose when reason short-circuits (no regression of the M4 read-only contract)", async () => {
    const { boss, handlers } = fakeBoss();
    const calls: string[] = [];
    const stages: LoopStages = {
      dueWorkspaces: async () => [],
      reason: async () => {
        calls.push("reason");
        return { shouldPropose: false, note: "no signal" };
      },
      propose: async () => {
        calls.push("propose");
        return { proposalsCreated: 0, proposalsSkippedDuplicate: 0, byType: {} };
      },
    };
    const orch = buildLoopOrchestrator({ boss, prisma: {} as PrismaClient, stages, ledger: null, log: () => undefined });
    await orch.start();

    const runHandler = handlers.get(QUEUE_LOOP_RUN);
    if (!runHandler) throw new Error("loop.run handler not registered");
    await runHandler([{ id: "j", data: { workspaceId: "ws-x", cause: "tick" } }]);

    expect(calls).toEqual(["reason"]);
  });
});
