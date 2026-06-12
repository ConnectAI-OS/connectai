// Unit tests for the Prisma StepLedger adapter (CON-27). A fake Prisma client captures the
// loopRun / loopRunStep calls so the adapter's mapping is asserted without a real DB:
//   - beginRun upserts on the run id and returns the (incrementing) attempt.
//   - completedStep returns a memoized result ONLY for a SUCCEEDED step (else null).
//   - finishStep maps an undefined result to a JSON null (Prisma.JsonNull), a value verbatim.
//   - recentRuns maps rows + steps and forwards the optional workspace filter + limit.
//
// No em dashes (CLAUDE.md).

import { describe, expect, it } from "vitest";
import { Prisma } from "@connectai/database";
import type { PrismaClient } from "@connectai/database";
import { PrismaStepLedger } from "../../src/loop/prisma-step-ledger.js";

interface Recorded {
  loopRunUpsert: unknown[];
  loopRunUpdate: unknown[];
  loopRunFindMany: unknown[];
  stepUpsert: unknown[];
  stepUpdate: unknown[];
  stepFindUnique: unknown[];
}

function fakePrisma(overrides: {
  upsertRun?: () => unknown;
  findUniqueStep?: () => unknown;
  findManyRuns?: () => unknown;
}): { prisma: PrismaClient; rec: Recorded } {
  const rec: Recorded = {
    loopRunUpsert: [],
    loopRunUpdate: [],
    loopRunFindMany: [],
    stepUpsert: [],
    stepUpdate: [],
    stepFindUnique: [],
  };
  const prisma = {
    loopRun: {
      upsert: async (args: unknown) => {
        rec.loopRunUpsert.push(args);
        return overrides.upsertRun ? overrides.upsertRun() : { attempt: 0 };
      },
      update: async (args: unknown) => {
        rec.loopRunUpdate.push(args);
        return {};
      },
      findMany: async (args: unknown) => {
        rec.loopRunFindMany.push(args);
        return overrides.findManyRuns ? overrides.findManyRuns() : [];
      },
    },
    loopRunStep: {
      upsert: async (args: unknown) => {
        rec.stepUpsert.push(args);
        return {};
      },
      update: async (args: unknown) => {
        rec.stepUpdate.push(args);
        return {};
      },
      findUnique: async (args: unknown) => {
        rec.stepFindUnique.push(args);
        return overrides.findUniqueStep ? overrides.findUniqueStep() : null;
      },
    },
  } as unknown as PrismaClient;
  return { prisma, rec };
}

describe("PrismaStepLedger.beginRun", () => {
  it("upserts on the run id (create RUNNING/attempt 0; update increments attempt) and returns attempt", async () => {
    const { prisma, rec } = fakePrisma({ upsertRun: () => ({ attempt: 3 }) });
    const ledger = new PrismaStepLedger(prisma);

    const out = await ledger.beginRun({ runId: "job-1", workspaceId: "ws-1", cause: "new_data" });

    expect(out).toEqual({ attempt: 3 });
    expect(rec.loopRunUpsert).toHaveLength(1);
    expect(rec.loopRunUpsert[0]).toMatchObject({
      where: { id: "job-1" },
      create: { id: "job-1", workspaceId: "ws-1", cause: "new_data", status: "RUNNING", attempt: 0 },
      update: { status: "RUNNING", attempt: { increment: 1 }, error: null, finishedAt: null },
    });
  });
});

describe("PrismaStepLedger.completedStep", () => {
  it("returns the memoized result for a SUCCEEDED step", async () => {
    const { prisma } = fakePrisma({
      findUniqueStep: () => ({ status: "SUCCEEDED", result: { shouldPropose: true, note: "ok" } }),
    });
    const ledger = new PrismaStepLedger(prisma);

    const out = await ledger.completedStep("job-1", "reason");

    expect(out).toEqual({ name: "reason", result: { shouldPropose: true, note: "ok" } });
  });

  it("returns null for a RUNNING / FAILED / missing step (so the engine re-runs it)", async () => {
    const running = new PrismaStepLedger(
      fakePrisma({ findUniqueStep: () => ({ status: "RUNNING", result: null }) }).prisma,
    );
    const failed = new PrismaStepLedger(
      fakePrisma({ findUniqueStep: () => ({ status: "FAILED", result: null }) }).prisma,
    );
    const missing = new PrismaStepLedger(fakePrisma({ findUniqueStep: () => null }).prisma);

    expect(await running.completedStep("j", "propose")).toBeNull();
    expect(await failed.completedStep("j", "propose")).toBeNull();
    expect(await missing.completedStep("j", "propose")).toBeNull();
  });
});

describe("PrismaStepLedger.finishStep", () => {
  it("persists a value result verbatim", async () => {
    const { prisma, rec } = fakePrisma({});
    const ledger = new PrismaStepLedger(prisma);

    await ledger.finishStep({
      runId: "job-1",
      name: "propose",
      status: "SUCCEEDED",
      result: { proposalsCreated: 2 },
    });

    expect(rec.stepUpdate).toHaveLength(1);
    expect(rec.stepUpdate[0]).toMatchObject({
      where: { loopRunId_name: { loopRunId: "job-1", name: "propose" } },
      data: { status: "SUCCEEDED", result: { proposalsCreated: 2 }, error: null },
    });
  });

  it("maps an undefined result to a JSON null (Prisma.JsonNull)", async () => {
    const { prisma, rec } = fakePrisma({});
    const ledger = new PrismaStepLedger(prisma);

    await ledger.finishStep({ runId: "job-1", name: "propose", status: "SUCCEEDED" });

    const data = (rec.stepUpdate[0] as { data: { result: unknown } }).data;
    expect(data.result).toBe(Prisma.JsonNull);
  });
});

describe("PrismaStepLedger.recentRuns", () => {
  it("forwards the workspace filter + limit and maps rows + steps newest-first", async () => {
    const startedAt = new Date("2026-06-12T10:00:00.000Z");
    const { prisma, rec } = fakePrisma({
      findManyRuns: () => [
        {
          id: "job-1",
          workspaceId: "ws-1",
          cause: "tick",
          status: "SUCCEEDED",
          attempt: 0,
          error: null,
          startedAt,
          finishedAt: startedAt,
          steps: [
            {
              name: "reason",
              status: "SUCCEEDED",
              result: { shouldPropose: true },
              error: null,
              startedAt,
              finishedAt: startedAt,
            },
          ],
        },
      ],
    });
    const ledger = new PrismaStepLedger(prisma);

    const runs = await ledger.recentRuns({ workspaceId: "ws-1", limit: 5 });

    expect(rec.loopRunFindMany[0]).toMatchObject({
      where: { workspaceId: "ws-1" },
      orderBy: { startedAt: "desc" },
      take: 5,
      include: { steps: { orderBy: { startedAt: "asc" } } },
    });
    expect(runs).toHaveLength(1);
    expect(runs[0]).toMatchObject({ id: "job-1", workspaceId: "ws-1", status: "SUCCEEDED" });
    expect(runs[0]?.steps[0]).toMatchObject({ name: "reason", status: "SUCCEEDED" });
  });

  it("omits the where filter when no workspaceId is given", async () => {
    const { prisma, rec } = fakePrisma({ findManyRuns: () => [] });
    const ledger = new PrismaStepLedger(prisma);

    await ledger.recentRuns({ limit: 10 });

    expect((rec.loopRunFindMany[0] as { where: unknown }).where).toEqual({});
  });
});
