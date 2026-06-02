// decideProposal (F7). The decision endpoint: the sole driver of the act path.
//
// Idempotency key = ProposedAction.id. Flow:
//   - cross-tenant check (proposal.workspaceId == session workspace, SR-1/SR-3);
//   - APPROVE / EDIT: CAS `PENDING -> APPROVED|EDITED` (updateMany count-checked),
//     stamping approvedByUserId (session-bound) + decidedAt (and editedPayload on
//     EDIT). A winning CAS drives the act EXACTLY once via resumeExecution
//     (act + ledger append + EXECUTED flip in one tx). A lost CAS no-ops:
//     re-read the current state and return its terminal result (do NOT execute
//     again).
//   - REJECT: CAS `PENDING -> REJECTED` + decidedAt; NO act, NO ledger row;
//     terminal. A lost CAS no-ops.
//
// Fail-CLOSED on read errors (a failed pre-read returns AWAITING via the gate).
// `userId` is bound from the verified session by the caller (SR-1), never from
// the request body.

import { ok, err, type AppResult } from "@cobrain/result";
import {
  type PrismaClient,
  type Prisma,
  ProposedActionState,
} from "@cobrain/database";
import {
  RUNTIME_ERROR_APPROVAL_REJECTED,
  RUNTIME_ERROR_CROSS_WORKSPACE_DENIED,
  RUNTIME_ERROR_PROPOSAL_NOT_FOUND,
} from "./constants.js";
import { resumeExecution, type ConnectorActPort } from "./resume.js";

export type Decision = "APPROVE" | "EDIT" | "REJECT";

export interface DecideProposalInput {
  readonly proposedActionId: string;
  readonly decision: Decision;
  readonly editedPayload?: unknown;
  /** Session-bound (SR-1); never from the request body. */
  readonly userId: string;
  /** Session-bound tenant (SR-1); the cross-tenant check is against this. */
  readonly workspaceId: string;
}

export interface DecideProposalResult {
  readonly proposedActionId: string;
  readonly state: ProposedActionState;
  readonly ledgerEntryId: string | null;
  /** True when the call was an idempotent no-op (already decided/executed). */
  readonly noop: boolean;
}

/**
 * Decide a ProposedAction. The single legal driver of the F5 act path; idempotent
 * on the proposal id, status-guarded by CAS, cross-tenant-checked.
 */
export async function decideProposal(
  prisma: PrismaClient,
  actPort: ConnectorActPort,
  input: DecideProposalInput,
): Promise<AppResult<DecideProposalResult>> {
  // Cross-tenant + existence check (SR-1/SR-3). Scoped to the session workspace;
  // a foreign or missing proposal does not match.
  let current:
    | {
        id: string;
        workspaceId: string;
        state: ProposedActionState;
        actionLedgerEntryId: string | null;
      }
    | null;
  try {
    current = await prisma.proposedAction.findFirst({
      where: { id: input.proposedActionId, workspaceId: input.workspaceId },
      select: {
        id: true,
        workspaceId: true,
        state: true,
        actionLedgerEntryId: true,
      },
    });
  } catch (e) {
    return err({
      code: RUNTIME_ERROR_PROPOSAL_NOT_FOUND,
      message: "Failed to read the proposal.",
      statusHint: 500,
      details: { error: e instanceof Error ? e.message : String(e) },
    });
  }

  if (!current) {
    return err({
      code: RUNTIME_ERROR_CROSS_WORKSPACE_DENIED,
      message: "No such proposal in this workspace.",
      statusHint: 404,
    });
  }

  if (input.decision === "REJECT") {
    return rejectProposal(prisma, input, current.state);
  }

  // APPROVE / EDIT: CAS PENDING -> APPROVED|EDITED, stamping the approver.
  const targetState =
    input.decision === "EDIT"
      ? ProposedActionState.EDITED
      : ProposedActionState.APPROVED;

  // Unchecked variant so the scalar FK `approvedByUserId` is settable in
  // updateMany (the checked variant routes FKs through nested relation writes,
  // which updateMany does not support).
  const data: Prisma.ProposedActionUncheckedUpdateManyInput = {
    state: targetState,
    approvedByUserId: input.userId,
    decidedAt: new Date(),
  };
  if (input.decision === "EDIT") {
    data.editedPayload = (input.editedPayload ?? null) as Prisma.InputJsonValue;
  }

  let won: { count: number };
  try {
    won = await prisma.proposedAction.updateMany({
      where: { id: input.proposedActionId, state: ProposedActionState.PENDING },
      data,
    });
  } catch (e) {
    return err({
      code: RUNTIME_ERROR_PROPOSAL_NOT_FOUND,
      message: "Failed to record the decision.",
      statusHint: 500,
      details: { error: e instanceof Error ? e.message : String(e) },
    });
  }

  if (won.count === 0) {
    // Lost the CAS: the proposal was already decided/swept. Re-enter
    // idempotently: return the current terminal result, do NOT execute again.
    return idempotentRead(prisma, input);
  }

  // Winning CAS: drive the act exactly once. Re-read the proposal payloads under
  // the (now-decided) state.
  const decided = await prisma.proposedAction.findUnique({
    where: { id: input.proposedActionId },
    select: {
      id: true,
      workspaceId: true,
      connectionId: true,
      actionType: true,
      draftPayload: true,
      editedPayload: true,
      state: true,
      approvedByUserId: true,
    },
  });
  if (!decided || decided.approvedByUserId === null) {
    return err({
      code: RUNTIME_ERROR_PROPOSAL_NOT_FOUND,
      message: "Proposal vanished after the decision CAS.",
      statusHint: 500,
    });
  }

  const resumed = await resumeExecution(prisma, actPort, {
    id: decided.id,
    workspaceId: decided.workspaceId,
    connectionId: decided.connectionId,
    actionType: decided.actionType,
    draftPayload: decided.draftPayload,
    editedPayload: decided.editedPayload,
    state: decided.state,
    approvedByUserId: decided.approvedByUserId,
  });

  if (!resumed.ok) {
    // The act failed (a FAILED ledger row was written; the proposal stays
    // APPROVED/EDITED for retry). Surface the act error + the current state.
    return err(resumed.error);
  }

  return ok({
    proposedActionId: decided.id,
    state: ProposedActionState.EXECUTED,
    ledgerEntryId: resumed.data.ledgerEntryId || null,
    noop: resumed.data.alreadyExecuted,
  });
}

/** REJECT path: CAS PENDING -> REJECTED; no act, no ledger row; terminal. */
async function rejectProposal(
  prisma: PrismaClient,
  input: DecideProposalInput,
  currentState: ProposedActionState,
): Promise<AppResult<DecideProposalResult>> {
  let won: { count: number };
  try {
    const rejectData: Prisma.ProposedActionUncheckedUpdateManyInput = {
      state: ProposedActionState.REJECTED,
      approvedByUserId: input.userId,
      decidedAt: new Date(),
    };
    won = await prisma.proposedAction.updateMany({
      where: { id: input.proposedActionId, state: ProposedActionState.PENDING },
      data: rejectData,
    });
  } catch (e) {
    return err({
      code: RUNTIME_ERROR_PROPOSAL_NOT_FOUND,
      message: "Failed to record the rejection.",
      statusHint: 500,
      details: { error: e instanceof Error ? e.message : String(e) },
    });
  }

  if (won.count === 0) {
    // Already decided: idempotent no-op. If it was already REJECTED, report
    // REJECTED; otherwise return the current terminal state.
    if (currentState === ProposedActionState.REJECTED) {
      return ok({
        proposedActionId: input.proposedActionId,
        state: ProposedActionState.REJECTED,
        ledgerEntryId: null,
        noop: true,
      });
    }
    return idempotentRead(prisma, input);
  }

  return ok({
    proposedActionId: input.proposedActionId,
    state: ProposedActionState.REJECTED,
    ledgerEntryId: null,
    noop: false,
  });
}

/**
 * Re-read the current terminal state for an already-decided proposal and return
 * it as an idempotent no-op (or an APPROVAL_REJECTED error for a REJECTED one).
 */
async function idempotentRead(
  prisma: PrismaClient,
  input: DecideProposalInput,
): Promise<AppResult<DecideProposalResult>> {
  const row = await prisma.proposedAction.findUnique({
    where: { id: input.proposedActionId },
    select: { id: true, state: true, actionLedgerEntryId: true },
  });
  if (!row) {
    return err({
      code: RUNTIME_ERROR_PROPOSAL_NOT_FOUND,
      message: "No such proposal.",
      statusHint: 404,
    });
  }
  if (row.state === ProposedActionState.REJECTED) {
    return err({
      code: RUNTIME_ERROR_APPROVAL_REJECTED,
      message: "Proposal was already rejected.",
      statusHint: 403,
    });
  }
  return ok({
    proposedActionId: row.id,
    state: row.state,
    ledgerEntryId: row.actionLedgerEntryId,
    noop: true,
  });
}
