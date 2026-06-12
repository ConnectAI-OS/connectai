// The loop STAGES (CON-9 / T2). The LoopOrchestrator drives a workspace through reason -> propose; the
// concrete work behind each stage lives here, behind the LoopStages interface so the orchestrator and
// the step engine stay free of brain/insight specifics.
//
// SKELETON SCOPE (T2): the default stages preserve M4 behavior so the loop does not regress the
// existing proffered-insight cards:
//   - reason:  a cheap, idempotent gate. Confirm the workspace still carries the EMAIL_THREAD
//              direction signal the detectors need (guards a stale "new_data" trigger), and decide
//              whether the propose stage should run.
//   - propose: run runInsightPass for the workspace (the M4 read-only deterministic detectors,
//              persisting Insight cards via dedupe-keyed upserts). Idempotent.
//   - dueWorkspaces: the tick fan-out source (workspaces with the direction signal).
//
// T3 (CON-13, blocked on this) re-hosts the unanswered-email / quiet-thread detectors as the loop's
// own reason stage and turns the findings into proposed actions in the propose stage; runInsightPass
// is left untouched here so that move is clean. The orchestrator and step engine do not change.
//
// PRIVACY: dueWorkspaces / the reason gate read only Episode orchestration columns (workspaceId, kind,
// lastMessageDirection). runInsightPass runs inside runWithWorkspace and persists only derived card
// text. No body / subject / address is read or logged.

import type { PrismaClient } from "@connectai/database";
import { runWithWorkspace } from "@connectai/database";
import { runInsightPass } from "../../../api/src/application/insights/run-insight-pass.js";
import type { LoopRunInput } from "./step-engine.js";

/** Outcome of the reason stage: whether the propose stage should run, with a NO-PII reason. */
export interface ReasonResult {
  readonly shouldPropose: boolean;
  /** Short, NO-PII explanation for the decision (logged). */
  readonly note: string;
}

/** Outcome of the propose stage: what the loop produced this run. */
export interface ProposeResult {
  readonly proposalsCreated: number;
  readonly proposalsSkippedDuplicate: number;
  readonly byType: Record<string, number>;
}

/**
 * The reason -> propose stages plus the tick fan-out source. The orchestrator depends only on this
 * interface, so the stage bodies (M4 insight pass today; full detector reasoning + proposed actions
 * in T3) can change without touching the orchestrator or the step engine.
 */
export interface LoopStages {
  /** Workspaces the periodic tick should fan a run out over. */
  dueWorkspaces(): Promise<readonly string[]>;
  /** Sense-making gate over the (just-synced) brain. Cheap and idempotent. */
  reason(input: LoopRunInput): Promise<ReasonResult>;
  /** Turn the reasoning into owner-facing proposals. Idempotent. Only called when reason allows it. */
  propose(input: LoopRunInput, reason: ReasonResult): Promise<ProposeResult>;
}

/**
 * Does this workspace still carry the EMAIL_THREAD direction signal the detectors reason over? A
 * single indexed existence check; the reason gate uses it to short-circuit a stale trigger.
 */
async function hasDirectionSignal(prisma: PrismaClient, workspaceId: string): Promise<boolean> {
  return runWithWorkspace(workspaceId, async () => {
    const row = await prisma.episode.findFirst({
      where: { workspaceId, kind: "EMAIL_THREAD", lastMessageDirection: { not: null } },
      select: { id: true },
    });
    return row !== null;
  });
}

/**
 * The default, M4-preserving stages. `propose` runs the existing insight pass so the loop produces the
 * same proffered-insight cards it did before becoming the driver (no regression). Replaced piecewise
 * by T3.
 */
export function insightLoopStages(prisma: PrismaClient): LoopStages {
  return {
    async dueWorkspaces(): Promise<readonly string[]> {
      // Global system scan (across workspaces): reads only the non-sensitive Episode.workspaceId for
      // workspaces with the direction signal. Runs WITHOUT an ALS context (mirrors the M3 sync tick
      // and the prior M4 fan-out); each triggered loop.run then reasons inside its own workspace.
      const rows = await prisma.episode.findMany({
        where: { kind: "EMAIL_THREAD", lastMessageDirection: { not: null } },
        distinct: ["workspaceId"],
        select: { workspaceId: true },
      });
      return rows.map((r) => r.workspaceId);
    },

    async reason(input: LoopRunInput): Promise<ReasonResult> {
      const signal = await hasDirectionSignal(prisma, input.workspaceId);
      return signal
        ? { shouldPropose: true, note: "direction signal present" }
        : { shouldPropose: false, note: "no EMAIL_THREAD direction signal; nothing to reason over" };
    },

    async propose(input: LoopRunInput): Promise<ProposeResult> {
      const result = await runInsightPass({ workspaceId: input.workspaceId, deps: { prisma } });
      return {
        proposalsCreated: result.insightsCreated,
        proposalsSkippedDuplicate: result.insightsSkippedDuplicate,
        byType: result.byType,
      };
    },
  };
}
