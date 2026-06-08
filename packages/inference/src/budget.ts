// Per-workspace budget gate. connectai adds this on top of predecessor's
// chokepoint: before any spend, read the workspace's budget columns and
// refuse the call (structured BUDGET_EXCEEDED, statusHint 429) when over
// budget. Called inside dispatchLLMCall BEFORE the audit hook and BEFORE
// any SDK call, so an over-budget workspace cannot spend.
//
// Privacy: this gate reads only the workspace's integer budget columns.
// It persists nothing, and never touches prompt bodies (database.md).

import { prisma } from "@connectai/database";
import { err, ok, type AppResult } from "./result.js";

/**
 * The call kind, so the gate enforces the right ceiling:
 *   - 'synthesis': derive / synthesize calls, gated by dailySynthesisBudget.
 *   - 'embedding': embedding calls (the dense-retrieval vector over derived
 *     text). They are part of the derive cost, so they are gated by
 *     dailySynthesisBudget alongside 'synthesis' (M1 decision: embeddings
 *     count against the synthesis budget so the backfill circuit bounds them).
 *   - 'query':     intent-query answering, gated by tokenBudget only.
 * All kinds are additionally subject to tokenBudget (total token spend).
 */
export type BudgetKind = "synthesis" | "embedding" | "query";

export const BUDGET_ERROR_CODE = "BUDGET_EXCEEDED";

export interface CheckWorkspaceBudgetOptions {
  /**
   * Optional pre-call token estimate for this request. When supplied and
   * the workspace has a tokenBudget configured, the gate denies a call
   * whose estimate alone would exceed the ceiling. Approximate by design
   * (pre-call estimation cannot know the completion length); post-call
   * reconciliation is a separate accounting concern, left to the
   * consumer / a future usage table.
   */
  readonly estimatedTokens?: number;
}

/**
 * Read the workspace budget and decide allow / deny.
 *
 * Budget columns (packages/database/prisma/schema.prisma):
 *   - tokenBudget Int?          a total token ceiling. null = no limit.
 *   - dailySynthesisBudget Int? a per-day synthesis-call ceiling. null = no limit.
 *
 * A null column means "no limit configured" and never blocks.
 *
 * NOTE on the F1 tenancy backstop: `Workspace` is the tenant root and is
 * listed in NON_TENANT_MODELS (packages/database/src/index.ts), so a
 * `findFirst({ where: { id: workspaceId } })` on Workspace is exempt from
 * the workspaceId-scope assertion and is allowed under an ALS context.
 *
 * TODO (daily-synthesis enforcement): dailySynthesisBudget needs a
 * "synthesis calls so far today" counter. At F3 that counter source does
 * not exist yet (no usage table; the synthesis pipeline lands later). Per
 * the F3 spec we enforce tokenBudget now and leave dailySynthesisBudget
 * enforcement as a documented TODO, wired when the synthesis pipeline
 * provides the dated counter. The budget column is still READ here so the
 * shape is in place; we simply do not have a count to compare it against.
 */
export async function checkWorkspaceBudget(
  workspaceId: string,
  kind: BudgetKind,
  options: CheckWorkspaceBudgetOptions = {},
): Promise<AppResult<{ tokenBudget: number | null; dailySynthesisBudget: number | null }>> {
  const workspace = await prisma.workspace.findFirst({
    where: { id: workspaceId },
    select: { tokenBudget: true, dailySynthesisBudget: true },
  });

  if (!workspace) {
    // No workspace row: refuse rather than spend on an unknown tenant.
    return err({
      code: BUDGET_ERROR_CODE,
      message: `workspace ${JSON.stringify(workspaceId)} not found; refusing inference spend`,
      statusHint: 429,
      details: { workspaceId, kind },
    });
  }

  const { tokenBudget, dailySynthesisBudget } = workspace;

  // tokenBudget gate (applies to all kinds). A null budget = no limit.
  if (tokenBudget !== null) {
    // A configured ceiling of 0 (or negative) means "no spend allowed".
    if (tokenBudget <= 0) {
      return err({
        code: BUDGET_ERROR_CODE,
        message: `workspace ${JSON.stringify(workspaceId)} tokenBudget is exhausted (${tokenBudget})`,
        statusHint: 429,
        details: { workspaceId, kind, tokenBudget },
      });
    }
    // When the caller supplies a pre-call estimate, deny a single request
    // whose estimate alone exceeds the ceiling.
    if (
      typeof options.estimatedTokens === "number" &&
      options.estimatedTokens > tokenBudget
    ) {
      return err({
        code: BUDGET_ERROR_CODE,
        message:
          `workspace ${JSON.stringify(workspaceId)} estimated request tokens ` +
          `(${options.estimatedTokens}) exceed tokenBudget (${tokenBudget})`,
        statusHint: 429,
        details: {
          workspaceId,
          kind,
          tokenBudget,
          estimatedTokens: options.estimatedTokens,
        },
      });
    }
  }

  // dailySynthesisBudget gate: TODO. See the function doc. The counter
  // source is undefined at F3, so a configured ceiling of 0 is the only
  // case we can honor today (0 = no synthesis permitted at all). Embeddings
  // are a derive cost (M1) and share the synthesis ceiling.
  if (
    (kind === "synthesis" || kind === "embedding") &&
    dailySynthesisBudget !== null &&
    dailySynthesisBudget <= 0
  ) {
    return err({
      code: BUDGET_ERROR_CODE,
      message: `workspace ${JSON.stringify(workspaceId)} dailySynthesisBudget is exhausted (${dailySynthesisBudget})`,
      statusHint: 429,
      details: { workspaceId, kind, dailySynthesisBudget },
    });
  }

  return ok({ tokenBudget, dailySynthesisBudget });
}
