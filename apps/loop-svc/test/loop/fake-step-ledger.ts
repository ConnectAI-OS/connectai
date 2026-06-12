// An in-memory StepLedger for the loop tests (CON-27). It implements the REAL ledger semantics
// (idempotent beginRun that bumps attempt on re-delivery; completedStep returning only SUCCEEDED
// steps; beginStep/finishStep keyed on (runId, name)), so a test can drive the engine through a
// failure + retry and assert that a completed step is replayed rather than re-run. No DB, no Prisma.
//
// No em dashes (CLAUDE.md).

import type {
  CompletedStep,
  LedgerRunRecord,
  LedgerStatus,
  StepLedger,
} from "../../src/loop/step-ledger.js";

interface RunRow {
  id: string;
  workspaceId: string;
  cause: string;
  status: LedgerStatus;
  attempt: number;
  error: string | null;
  startedAt: Date;
  finishedAt: Date | null;
}

interface StepRow {
  runId: string;
  workspaceId: string;
  name: string;
  status: LedgerStatus;
  result: unknown;
  error: string | null;
  startedAt: Date;
  finishedAt: Date | null;
}

export class InMemoryStepLedger implements StepLedger {
  readonly runs = new Map<string, RunRow>();
  readonly steps = new Map<string, StepRow>();

  private stepKey(runId: string, name: string): string {
    return `${runId}::${name}`;
  }

  async beginRun(input: {
    runId: string;
    workspaceId: string;
    cause: string;
  }): Promise<{ attempt: number }> {
    const existing = this.runs.get(input.runId);
    if (existing) {
      existing.status = "RUNNING";
      existing.attempt += 1;
      existing.error = null;
      existing.finishedAt = null;
      return { attempt: existing.attempt };
    }
    this.runs.set(input.runId, {
      id: input.runId,
      workspaceId: input.workspaceId,
      cause: input.cause,
      status: "RUNNING",
      attempt: 0,
      error: null,
      startedAt: new Date(),
      finishedAt: null,
    });
    return { attempt: 0 };
  }

  async finishRun(input: {
    runId: string;
    status: "SUCCEEDED" | "FAILED";
    error?: string;
  }): Promise<void> {
    const r = this.runs.get(input.runId);
    if (r) {
      r.status = input.status;
      r.error = input.error ?? null;
      r.finishedAt = new Date();
    }
  }

  async completedStep(runId: string, name: string): Promise<CompletedStep | null> {
    const s = this.steps.get(this.stepKey(runId, name));
    return s && s.status === "SUCCEEDED" ? { name, result: s.result } : null;
  }

  async beginStep(input: { runId: string; workspaceId: string; name: string }): Promise<void> {
    const key = this.stepKey(input.runId, input.name);
    const existing = this.steps.get(key);
    if (existing) {
      existing.status = "RUNNING";
      existing.error = null;
      existing.finishedAt = null;
      existing.startedAt = new Date();
      return;
    }
    this.steps.set(key, {
      runId: input.runId,
      workspaceId: input.workspaceId,
      name: input.name,
      status: "RUNNING",
      result: null,
      error: null,
      startedAt: new Date(),
      finishedAt: null,
    });
  }

  async finishStep(input: {
    runId: string;
    name: string;
    status: "SUCCEEDED" | "FAILED";
    result?: unknown;
    error?: string;
  }): Promise<void> {
    const s = this.steps.get(this.stepKey(input.runId, input.name));
    if (s) {
      s.status = input.status;
      s.result = input.result === undefined ? null : input.result;
      s.error = input.error ?? null;
      s.finishedAt = new Date();
    }
  }

  async recentRuns(input: {
    workspaceId?: string;
    limit: number;
  }): Promise<ReadonlyArray<LedgerRunRecord>> {
    const runs = [...this.runs.values()]
      .filter((r) => !input.workspaceId || r.workspaceId === input.workspaceId)
      .sort((a, b) => b.startedAt.getTime() - a.startedAt.getTime())
      .slice(0, input.limit);
    return runs.map((r) => ({
      id: r.id,
      workspaceId: r.workspaceId,
      cause: r.cause,
      status: r.status,
      attempt: r.attempt,
      error: r.error,
      startedAt: r.startedAt,
      finishedAt: r.finishedAt,
      steps: [...this.steps.values()]
        .filter((s) => s.runId === r.id)
        .map((s) => ({
          name: s.name,
          status: s.status,
          result: s.result,
          error: s.error,
          startedAt: s.startedAt,
          finishedAt: s.finishedAt,
        })),
    }));
  }
}
