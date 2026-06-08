// enforceApprovalGate (F7). Ported from predecessor's withRequiresApprovalGate
// decision-branch ladder, remapped onto connectai's ProposedAction state machine
// and stripped of the Run/RunStep coupling.
//
// The gate is:
//   - idempotent on the ProposedAction id (the natural key; predecessor's runStepId);
//   - fail-CLOSED: any read/predicate error returns AWAITING (never fail-open,
//     never throws out of the gate);
//   - cross-tenant-checked: the proposal's workspaceId MUST equal the session
//     workspace (SR-1/SR-3); a mismatch is a hard reject, logged;
//   - state-branched: APPROVED/EDITED -> proceed; REJECTED -> terminal reject;
//     EXECUTED -> idempotent no-op (already done); PENDING -> AWAITING.
//
// predecessor dropped: the Run flip, the FK quartet over Run+RunStep, the
// APPROVAL_GATE_BYPASS env hatch, the empty-runStepId DISPATCH_INFRA guard.

import { ok, err, type AppResult } from "@connectai/result";
import {
  type PrismaClient,
  ProposedActionState,
} from "@connectai/database";
import {
  RUNTIME_ERROR_AWAITING_APPROVAL,
  RUNTIME_ERROR_APPROVAL_REJECTED,
  RUNTIME_ERROR_CROSS_WORKSPACE_DENIED,
} from "./constants.js";

/** The gate verdict for an approved-and-proceed proposal. */
export interface GateProceed {
  readonly proposedActionId: string;
  readonly state: ProposedActionState;
}

/**
 * Evaluate the approval gate for one ProposedAction. Returns `ok` ONLY when the
 * proposal is APPROVED or EDITED (proceed) or already EXECUTED (idempotent
 * no-op). PENDING returns AWAITING, REJECTED returns APPROVAL_REJECTED, a
 * missing proposal or a cross-tenant proposal returns a hard reject.
 *
 * Fail-closed: a thrown read error returns AWAITING (gate held), never proceeds.
 */
export async function enforceApprovalGate(
  prisma: PrismaClient,
  args: { proposedActionId: string; sessionWorkspaceId: string },
): Promise<AppResult<GateProceed>> {
  let proposal:
    | { id: string; workspaceId: string; state: ProposedActionState }
    | null;
  try {
    proposal = await prisma.proposedAction.findFirst({
      where: {
        id: args.proposedActionId,
        // Cross-tenant scoping is enforced in the WHERE (the $extends backstop
        // also asserts it under an ALS context); a foreign proposal simply
        // does not match and falls to the not-found / AWAITING path below.
        workspaceId: args.sessionWorkspaceId,
      },
      select: { id: true, workspaceId: true, state: true },
    });
  } catch (e) {
    // Fail-CLOSED: hold the gate on any read error rather than letting a
    // destructive action through.
    console.error("[approval/gate] read failed; gate stays closed", {
      proposedActionId: args.proposedActionId,
      error: e instanceof Error ? e.message : e,
    });
    return err({
      code: RUNTIME_ERROR_AWAITING_APPROVAL,
      message: "Proposal is awaiting approval (gate fail-closed on read error)",
      statusHint: 202,
    });
  }

  if (!proposal) {
    // Either no such proposal in this workspace, or a cross-tenant id. Both are
    // a hard reject with no existence leak (SR-2). We disambiguate the message
    // by a second scoped existence probe ONLY when an explicit cross-tenant
    // log entry is wanted; for the gate we keep it a uniform AWAITING-style
    // closed result so a cross-tenant caller learns nothing.
    return err({
      code: RUNTIME_ERROR_CROSS_WORKSPACE_DENIED,
      message: "No such proposal in this workspace.",
      statusHint: 404,
    });
  }

  switch (proposal.state) {
    case ProposedActionState.APPROVED:
    case ProposedActionState.EDITED:
      return ok({ proposedActionId: proposal.id, state: proposal.state });
    case ProposedActionState.EXECUTED:
      // Idempotent: already executed. Proceeding callers treat this as a no-op.
      return ok({ proposedActionId: proposal.id, state: proposal.state });
    case ProposedActionState.REJECTED:
      return err({
        code: RUNTIME_ERROR_APPROVAL_REJECTED,
        message: "Proposal was rejected; it will not execute.",
        statusHint: 403,
      });
    case ProposedActionState.PENDING:
    default:
      return err({
        code: RUNTIME_ERROR_AWAITING_APPROVAL,
        message: "Proposal is awaiting owner approval.",
        statusHint: 202,
      });
  }
}
