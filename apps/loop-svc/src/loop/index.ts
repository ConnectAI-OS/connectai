// The loop module composition root (CON-9 / T2). buildLoopOrchestrator wires the concrete pg-boss
// step engine to the default (M4-preserving) stages and returns a registered LoopOrchestrator. The
// loop-svc entrypoint (src/index.ts) and the sync handlers (src/handlers.ts) depend only on the
// orchestrator returned here, never on the engine/stages directly.

import type PgBoss from "pg-boss";
import type { PrismaClient } from "@connectai/database";
import { LoopOrchestrator } from "./orchestrator.js";
import { PgBossStepEngine } from "./pgboss-step-engine.js";
import { insightLoopStages, type LoopStages } from "./stages.js";

export { LoopOrchestrator } from "./orchestrator.js";
export type { LoopOrchestratorDeps } from "./orchestrator.js";
export { PgBossStepEngine } from "./pgboss-step-engine.js";
export type { LoopRunJob, PgBossStepEngineDeps } from "./pgboss-step-engine.js";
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
  /** Log sink for the engine (NO-PII). */
  readonly log?: (message: string) => void;
}

/**
 * Build a LoopOrchestrator backed by the pg-boss step engine and the default stages, with its run
 * handler registered. The caller still drives scheduleTick(cron) + start() (so the cadence stays
 * configurable at the entrypoint).
 */
export function buildLoopOrchestrator(deps: BuildLoopOrchestratorDeps): LoopOrchestrator {
  const engine = new PgBossStepEngine({ boss: deps.boss, ...(deps.log ? { log: deps.log } : {}) });
  const stages = deps.stages ?? insightLoopStages(deps.prisma);
  const orchestrator = new LoopOrchestrator({ engine, stages });
  orchestrator.register();
  return orchestrator;
}
