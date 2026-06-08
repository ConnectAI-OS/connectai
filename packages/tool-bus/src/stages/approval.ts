// withApprovalGate: second stage of the dispatch pipeline (F6 stub + F7 seam).
//
// Lifted from predecessor's dispatch/approval.ts, reduced to the SLOT and the
// decider-resolution shape only. The full gate (a ProposedAction PENDING
// insert, the status-guarded approve-and-execute flip, the ReviewItem state
// machine) is F7 / ERD section 4.15. F6 lands a fail-closed pass-through
// stub:
//
//   - resolve `requiresApproval` (static boolean or ApprovalDecider(envelope)).
//   - a resolved `false` passes through to the next stage.
//   - a resolved `true` returns the reserved AWAITING_APPROVAL AppResult
//     (fail-closed, spec R3): no write action executes without approval from
//     F6 onward. F7 replaces this branch with the real ProposedAction gate
//     (an APPROVED proposal passes through; PENDING holds; REJECTED returns
//     APPROVAL_REJECTED).
//   - a predicate that throws also fails closed (AWAITING_APPROVAL).
//
// The reserved error codes (AWAITING_APPROVAL / APPROVAL_REJECTED) are part
// of the F7 contract and are exported here so F7 can reuse them.

import { err, type AppResult } from "@connectai/result";
import { getToolMetadata } from "../registry.js";
import type { ToolHandler, ToolMiddleware } from "../pipeline.js";

export const RUNTIME_ERROR_AWAITING_APPROVAL = "AWAITING_APPROVAL";
export const RUNTIME_ERROR_APPROVAL_REJECTED = "APPROVAL_REJECTED";

export const withApprovalGate: ToolMiddleware = <T>(
  next: ToolHandler<T>,
): ToolHandler<T> => {
  return async (envelope) => {
    const meta = getToolMetadata(envelope.toolName);
    if (!meta) return next(envelope);

    // F7 SEAM: when F7 lands, an already-APPROVED ProposedAction (carried on
    // envelope.extras.approvedByProposedActionId) short-circuits here and
    // passes through. F6 has no proposal store, so approval is always
    // unresolved and the gate stays closed for requiresApproval tools.
    if (envelope.extras.approvedByProposedActionId) {
      return next(envelope);
    }

    let needsApproval: boolean;
    try {
      needsApproval =
        typeof meta.requiresApproval === "function"
          ? await meta.requiresApproval(envelope)
          : meta.requiresApproval;
    } catch {
      // Fail-closed on a predicate error: hold the gate rather than letting
      // a destructive tool through (mirrors predecessor's fail-closed posture).
      return err({
        code: RUNTIME_ERROR_AWAITING_APPROVAL,
        message: `Tool ${meta.name} requires owner approval (gate fail-closed on predicate error)`,
        statusHint: 202,
      }) as AppResult<T>;
    }

    if (!needsApproval) return next(envelope);

    // F6 fail-closed stub: a tool that requires approval cannot execute
    // until F7's ProposedAction gate records an explicit owner approval. The
    // model observes AWAITING_APPROVAL; nothing mutating runs.
    const prompt = meta.renderApprovalPrompt
      ? meta.renderApprovalPrompt(envelope.input)
      : { summary: meta.name, details: "" };
    return err({
      code: RUNTIME_ERROR_AWAITING_APPROVAL,
      message: `Tool ${meta.name} requires owner approval: ${prompt.summary}`,
      statusHint: 202,
      details: { promptSummary: prompt.summary, promptDetails: prompt.details },
    }) as AppResult<T>;
  };
};
