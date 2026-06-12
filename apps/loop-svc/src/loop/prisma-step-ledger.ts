// The Prisma adapter for the StepLedger port (CON-27). Persists a loop run + its steps to the
// LoopRun / LoopRunStep tables (the execution ledger). This is the ONLY file that talks to those
// tables; the engine depends on the StepLedger interface.
//
// NO ALS CONTEXT BY DESIGN: the ledger writes run OUTSIDE runWithWorkspace (the engine's run/step
// wrappers are the global orchestration path; the stages establish their own per-workspace context
// internally). With no ambient tenant context the Prisma $extends tenancy backstop is exempt (the
// same path the sync-claim writes and the dueWorkspaces scan take), and workspaceId is always set
// explicitly on the row. The ledger never reads or writes brain rows, so it needs no workspace scope.
//
// IDEMPOTENCY: beginRun upserts on the run id (the pg-boss job id), so a retried delivery re-opens
// the same row and bumps attempt; beginStep upserts on (runId, name). A re-delivery therefore reuses
// the run and its already-SUCCEEDED steps rather than duplicating them.
//
// PRIVACY (database.md, BINDING): NO-PII. See step-ledger.ts. result holds the stage summary only.

import { Prisma, type PrismaClient } from "@connectai/database";
import type {
  CompletedStep,
  LedgerRunRecord,
  LedgerStatus,
  LedgerStepRecord,
  StepLedger,
} from "./step-ledger.js";

/** Coerce a possibly-undefined step result into a Prisma JSON input (undefined -> JSON null). */
function toJsonInput(result: unknown): Prisma.InputJsonValue | typeof Prisma.JsonNull {
  return result === undefined ? Prisma.JsonNull : (result as Prisma.InputJsonValue);
}

export class PrismaStepLedger implements StepLedger {
  private readonly prisma: PrismaClient;

  constructor(prisma: PrismaClient) {
    this.prisma = prisma;
  }

  async beginRun(input: {
    runId: string;
    workspaceId: string;
    cause: string;
  }): Promise<{ attempt: number }> {
    const row = await this.prisma.loopRun.upsert({
      where: { id: input.runId },
      create: {
        id: input.runId,
        workspaceId: input.workspaceId,
        cause: input.cause,
        status: "RUNNING",
        attempt: 0,
      },
      // Re-delivery (pg-boss retry): re-open the SAME run row, bump attempt, clear prior terminal
      // state. workspaceId / cause are immutable for a given job id, so they are left untouched.
      update: { status: "RUNNING", attempt: { increment: 1 }, error: null, finishedAt: null },
      select: { attempt: true },
    });
    return { attempt: row.attempt };
  }

  async finishRun(input: {
    runId: string;
    status: "SUCCEEDED" | "FAILED";
    error?: string;
  }): Promise<void> {
    await this.prisma.loopRun.update({
      where: { id: input.runId },
      data: { status: input.status, error: input.error ?? null, finishedAt: new Date() },
    });
  }

  async completedStep(runId: string, name: string): Promise<CompletedStep | null> {
    const row = await this.prisma.loopRunStep.findUnique({
      where: { loopRunId_name: { loopRunId: runId, name } },
      select: { status: true, result: true },
    });
    if (!row || row.status !== "SUCCEEDED") return null;
    return { name, result: row.result };
  }

  async beginStep(input: { runId: string; workspaceId: string; name: string }): Promise<void> {
    await this.prisma.loopRunStep.upsert({
      where: { loopRunId_name: { loopRunId: input.runId, name: input.name } },
      create: {
        loopRunId: input.runId,
        workspaceId: input.workspaceId,
        name: input.name,
        status: "RUNNING",
      },
      // Retry of a previously FAILED step: reset it to RUNNING and re-stamp the start.
      update: { status: "RUNNING", error: null, finishedAt: null, startedAt: new Date() },
    });
  }

  async finishStep(input: {
    runId: string;
    name: string;
    status: "SUCCEEDED" | "FAILED";
    result?: unknown;
    error?: string;
  }): Promise<void> {
    await this.prisma.loopRunStep.update({
      where: { loopRunId_name: { loopRunId: input.runId, name: input.name } },
      data: {
        status: input.status,
        result: toJsonInput(input.result),
        error: input.error ?? null,
        finishedAt: new Date(),
      },
    });
  }

  async recentRuns(input: {
    workspaceId?: string;
    limit: number;
  }): Promise<ReadonlyArray<LedgerRunRecord>> {
    const rows = await this.prisma.loopRun.findMany({
      where: input.workspaceId ? { workspaceId: input.workspaceId } : {},
      orderBy: { startedAt: "desc" },
      take: input.limit,
      include: { steps: { orderBy: { startedAt: "asc" } } },
    });
    return rows.map((r) => ({
      id: r.id,
      workspaceId: r.workspaceId,
      cause: r.cause,
      status: r.status as LedgerStatus,
      attempt: r.attempt,
      error: r.error,
      startedAt: r.startedAt,
      finishedAt: r.finishedAt,
      steps: r.steps.map(
        (s): LedgerStepRecord => ({
          name: s.name,
          status: s.status as LedgerStatus,
          result: s.result,
          error: s.error,
          startedAt: s.startedAt,
          finishedAt: s.finishedAt,
        }),
      ),
    }));
  }
}
