// The loop module composition root (CON-9 / T2). buildLoopOrchestrator wires the concrete pg-boss
// step engine to the default (M4-preserving) stages and returns a registered LoopOrchestrator. The
// loop-svc entrypoint (src/index.ts) and the sync handlers (src/handlers.ts) depend only on the
// orchestrator returned here, never on the engine/stages directly.

import type PgBoss from "pg-boss";
import type { PrismaClient } from "@connectai/database";
import { LoopOrchestrator } from "./orchestrator.js";
import { PgBossStepEngine } from "./pgboss-step-engine.js";
import { PrismaStepLedger } from "./prisma-step-ledger.js";
import { insightLoopStages, type LoopStages } from "./stages.js";
import type { StepLedger } from "./step-ledger.js";

export { LoopOrchestrator } from "./orchestrator.js";
export type { LoopOrchestratorDeps } from "./orchestrator.js";
export { PgBossStepEngine } from "./pgboss-step-engine.js";
export type { LoopRunJob, PgBossStepEngineDeps } from "./pgboss-step-engine.js";
export { PrismaStepLedger } from "./prisma-step-ledger.js";
export { toLedgerError } from "./step-ledger.js";
export type {
  StepLedger,
  CompletedStep,
  LedgerStatus,
  LedgerRunRecord,
  LedgerStepRecord,
} from "./step-ledger.js";
export { insightLoopStages } from "./stages.js";
export type { LoopStages, ReasonResult, ProposeResult } from "./stages.js";
export type {
  LoopCause,
  LoopRunInput,
  LoopRunner,
  LoopStepContext,
  StepEngine,
  DueWorkspaces,
} from "./step-engine.js";

export interface BuildLoopOrchestratorDeps {
  readonly boss: PgBoss;
  readonly prisma: PrismaClient;
  /** Override the stages (tests inject fakes; defaults to the M4-preserving insight stages). */
  readonly stages?: LoopStages;
  /**
   * Override the execution ledger (CON-27). Default (`undefined`) wires a PrismaStepLedger over
   * `prisma` so production records every run + step. Pass an explicit ledger (tests inject an
   * in-memory fake) to use that, or `null` to disable the ledger entirely (the CON-9 behavior).
   */
  readonly ledger?: StepLedger | null;
  /** Log sink for the engine (NO-PII). */
  readonly log?: (message: string) => void;
}

/**
 * Build a LoopOrchestrator backed by the pg-boss step engine, the durable execution ledger, and the
 * default stages, with its run handler registered. The caller still drives scheduleTick(cron) +
 * start() (so the cadence stays configurable at the entrypoint).
 */
export function buildLoopOrchestrator(deps: BuildLoopOrchestratorDeps): LoopOrchestrator {
  const ledger =
    deps.ledger === undefined ? new PrismaStepLedger(deps.prisma) : deps.ledger ?? undefined;
  const engine = new PgBossStepEngine({
    boss: deps.boss,
    ...(ledger ? { ledger } : {}),
    ...(deps.log ? { log: deps.log } : {}),
  });
  const stages = deps.stages ?? insightLoopStages(deps.prisma);
  const orchestrator = new LoopOrchestrator({ engine, stages });
  orchestrator.register();
  return orchestrator;
}
