// Unit tests for the pg-boss StepEngine adapter (CON-9 / T2). A fake boss captures work handlers,
// sends, and schedules so the adapter's mapping is asserted without a real pg-boss / DB:
//   - trigger -> loop.run send with the per-workspace singletonKey (idempotency seam).
//   - scheduleTick + start -> loop.tick handler registered + cron scheduled; tick fans out a "tick"
//     trigger per due workspace.
//   - the loop.run handler builds a ctx (workspaceId/cause/runId) and runs steps in order.
//   - a failing step RETHROWS so the loop.run job fails and pg-boss retries it.
//   - start() before defineLoop throws; start() is idempotent.
//
// No em dashes (CLAUDE.md).

import { describe, expect, it, vi } from "vitest";
import type PgBoss from "pg-boss";
import { PgBossStepEngine, type LoopRunJob } from "../../src/loop/pgboss-step-engine.js";
import { QUEUE_LOOP_RUN, QUEUE_LOOP_TICK } from "../../src/pgboss.js";
import type { LoopStepContext } from "../../src/loop/step-engine.js";

type WorkHandler = (jobs: unknown) => Promise<unknown>;

function fakeBoss(): {
  boss: PgBoss;
  handlers: Map<string, WorkHandler>;
  sent: Array<{ name: string; data: unknown; opts: Record<string, unknown> }>;
  scheduled: Array<{ name: string; cron: string }>;
} {
  const handlers = new Map<string, WorkHandler>();
  const sent: Array<{ name: string; data: unknown; opts: Record<string, unknown> }> = [];
  const scheduled: Array<{ name: string; cron: string }> = [];
  const boss = {
    work: (name: string, handler: WorkHandler) => {
      handlers.set(name, handler);
    },
    send: async (name: string, data: unknown, opts: Record<string, unknown>) => {
      sent.push({ name, data, opts });
    },
    schedule: async (name: string, cron: string) => {
      scheduled.push({ name, cron });
    },
  } as unknown as PgBoss;
  return { boss, handlers, sent, scheduled };
}

const noLog = (): void => undefined;

describe("PgBossStepEngine.trigger", () => {
  it("sends a loop.run job with the orchestration payload and per-workspace singletonKey", async () => {
    const { boss, sent } = fakeBoss();
    const engine = new PgBossStepEngine({ boss, log: noLog });

    await engine.trigger({ workspaceId: "ws-1", cause: "new_data" });

    expect(sent).toHaveLength(1);
    expect(sent[0]?.name).toBe(QUEUE_LOOP_RUN);
    expect(sent[0]?.data).toEqual({ workspaceId: "ws-1", cause: "new_data" } satisfies LoopRunJob);
    expect(sent[0]?.opts).toMatchObject({ singletonKey: "loop:ws-1" });
  });
});

describe("PgBossStepEngine.start wiring", () => {
  it("throws if defineLoop was not called", async () => {
    const { boss } = fakeBoss();
    const engine = new PgBossStepEngine({ boss, log: noLog });
    await expect(engine.start()).rejects.toThrow(/defineLoop/);
  });

  it("registers the loop.run handler and (when a tick is scheduled) the loop.tick handler + cron", async () => {
    const { boss, handlers, scheduled } = fakeBoss();
    const engine = new PgBossStepEngine({ boss, log: noLog });
    engine.defineLoop(async () => undefined);
    await engine.scheduleTick("5,20,35,50 * * * *", async () => []);

    await engine.start();

    expect(handlers.has(QUEUE_LOOP_RUN)).toBe(true);
    expect(handlers.has(QUEUE_LOOP_TICK)).toBe(true);
    expect(scheduled).toContainEqual({ name: QUEUE_LOOP_TICK, cron: "5,20,35,50 * * * *" });
  });

  it("does NOT register or schedule loop.tick when no tick was scheduled", async () => {
    const { boss, handlers, scheduled } = fakeBoss();
    const engine = new PgBossStepEngine({ boss, log: noLog });
    engine.defineLoop(async () => undefined);

    await engine.start();

    expect(handlers.has(QUEUE_LOOP_RUN)).toBe(true);
    expect(handlers.has(QUEUE_LOOP_TICK)).toBe(false);
    expect(scheduled).toHaveLength(0);
  });

  it("is idempotent: a second start does not re-register handlers", async () => {
    const { boss } = fakeBoss();
    const workSpy = vi.spyOn(boss, "work");
    const engine = new PgBossStepEngine({ boss, log: noLog });
    engine.defineLoop(async () => undefined);

    await engine.start();
    const afterFirst = workSpy.mock.calls.length;
    await engine.start();

    expect(workSpy.mock.calls.length).toBe(afterFirst);
  });
});

describe("PgBossStepEngine loop.run handler", () => {
  async function runJob(
    engine: PgBossStepEngine,
    handlers: Map<string, WorkHandler>,
    job: { id: string; data: LoopRunJob },
  ): Promise<unknown> {
    await engine.start();
    const handler = handlers.get(QUEUE_LOOP_RUN);
    if (!handler) throw new Error("loop.run handler not registered");
    return handler([job]);
  }

  it("builds a ctx (workspaceId/cause/runId) and runs steps in order, returning step results", async () => {
    const { boss, handlers } = fakeBoss();
    const engine = new PgBossStepEngine({ boss, log: noLog });
    const order: string[] = [];
    let seen: { workspaceId: string; cause: string; runId: string } | null = null;

    engine.defineLoop(async (ctx: LoopStepContext) => {
      seen = { workspaceId: ctx.workspaceId, cause: ctx.cause, runId: ctx.runId };
      const r = await ctx.step("reason", async () => {
        order.push("reason");
        return 7;
      });
      expect(r).toBe(7);
      await ctx.step("propose", async () => {
        order.push("propose");
      });
    });

    await runJob(engine, handlers, { id: "job-1", data: { workspaceId: "ws-1", cause: "tick" } });

    expect(seen).toEqual({ workspaceId: "ws-1", cause: "tick", runId: "job-1" });
    expect(order).toEqual(["reason", "propose"]);
  });

  it("RETHROWS a failing step so the loop.run job fails and pg-boss retries with backoff", async () => {
    const { boss, handlers } = fakeBoss();
    const engine = new PgBossStepEngine({ boss, log: noLog });
    engine.defineLoop(async (ctx: LoopStepContext) => {
      await ctx.step("boom", async () => {
        throw new Error("step exploded");
      });
    });

    await expect(
      runJob(engine, handlers, { id: "job-2", data: { workspaceId: "ws-2", cause: "manual" } }),
    ).rejects.toThrow("step exploded");
  });
});

describe("PgBossStepEngine loop.tick handler", () => {
  it("fans out one 'tick' trigger per due workspace", async () => {
    const { boss, handlers, sent } = fakeBoss();
    const engine = new PgBossStepEngine({ boss, log: noLog });
    const due = vi.fn(async () => ["ws-a", "ws-b", "ws-c"] as const);
    engine.defineLoop(async () => undefined);
    await engine.scheduleTick("5 * * * *", due);
    await engine.start();

    const tickHandler = handlers.get(QUEUE_LOOP_TICK);
    if (!tickHandler) throw new Error("loop.tick handler not registered");
    await tickHandler([{}]);

    expect(due).toHaveBeenCalledTimes(1);
    const runs = sent.filter((s) => s.name === QUEUE_LOOP_RUN);
    expect(runs.map((s) => (s.data as LoopRunJob).workspaceId)).toEqual(["ws-a", "ws-b", "ws-c"]);
    expect(runs.every((s) => (s.data as LoopRunJob).cause === "tick")).toBe(true);
    expect(runs.map((s) => s.opts["singletonKey"])).toEqual(["loop:ws-a", "loop:ws-b", "loop:ws-c"]);
  });
});
