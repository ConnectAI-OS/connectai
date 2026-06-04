// resumeExecution (F7). ConnectAI-first-class resume: the owner's decision drives
// the F5 act step EXACTLY once, then writes the hash-chained ActionLedgerEntry
// row and flips the proposal to EXECUTED.
//
// EXACTLY-ONCE + ACT-OUTSIDE-TX (cc-2). The connector act is a live network
// call; running it INSIDE prisma.$transaction while holding the per-workspace
// advisory lock, under Prisma's default 5s interactive-tx timeout, would hold
// the lock across the send and risk a timeout mid-send. So the flow is:
//
//   1. CAS the proposal PENDING -> APPROVED|EDITED (owned by the caller,
//      decide.ts): the SOLE actor is the CAS winner.
//   2. Perform the connector act OUTSIDE any DB transaction (here).
//   3. In a SHORT tx (acquiring the advisory lock): append the ledger row +
//      CAS APPROVED|EDITED -> EXECUTED. The EXECUTED CAS is the exactly-once
//      gate for the EXECUTED flip + the success ledger row.
//   4. On act failure: a SHORT tx appends a FAILED (redacted) ledger row and
//      the proposal is LEFT APPROVED/EDITED (cc-1: NOT rolled back, which would
//      risk a double-send given the at-least-once act). Auto-retry is OUT of
//      MVP scope (a manual / F8 concern).
//
// AT-LEAST-ONCE (documented, inherent, acceptable). Because the external send
// happens before the ledger commit, a crash between the send and the
// ledger/EXECUTED commit means the side effect HAPPENED without an EXECUTED
// flip. This is at-least-once and inherent to a non-transactional external
// system; the CAS prevents double-acting on the happy path (the lost-CAS path
// never re-sends). A concurrent decision that lost the APPROVED CAS never gets
// here; one that somehow re-enters loses the EXECUTED CAS and no second ledger
// row is written.
//
// REDACTION FAILS CLOSED (cc-0). If the resolved tool has NO persistence.input
// redactor, redactToolInputForPersistence returns the REDACTION_UNAVAILABLE
// sentinel. We REFUSE to write the ledger (no raw payload is ever hashed or
// stored) and return a structured error. We additionally assert the derived
// bodySnapshot is a redaction sentinel (matches /^\[REDACTED/ or is null)
// before storing; if not, we refuse.
//
// The act side-effect is injected as a ConnectorActPort so the exactly-once
// guarantee is unit-testable without the live vault / Gmail. The live boot
// wires the real F5 connector act.

import { ok, err, type AppResult } from "@connectai/result";
import {
  type PrismaClient,
  type Prisma,
  ProposedActionState,
  ActionOutcome,
  appendLedgerEntry,
} from "@connectai/database";
import {
  redactToolInputForPersistence,
  REDACTION_UNAVAILABLE,
} from "@connectai/tool-bus";
import {
  RUNTIME_ERROR_ACT_FAILED,
  RUNTIME_ERROR_REDACTION_UNAVAILABLE,
} from "./constants.js";

/** The outcome of a single F5 act call. */
export interface ActResult {
  readonly outcome: "SUCCESS" | "FAILED" | "PARTIAL";
  /** External entity id (provider message/event id), when known. */
  readonly externalEntityId?: string | null;
  /** Redacted detail on failure (error code). */
  readonly errorCode?: string;
}

/**
 * The F5 act surface, injected so resume is testable without the live vault.
 * The live binding routes to the connector factory's act() for the proposal's
 * connection. The payload handed in is the EXECUTED payload (draftPayload for
 * APPROVED, editedPayload for EDITED). The port MUST NOT throw; it returns an
 * AppResult so resume can finalize-on-failure deterministically.
 */
export interface ConnectorActPort {
  act(input: {
    workspaceId: string;
    connectionId: string;
    actionType: string;
    payload: unknown;
  }): Promise<AppResult<ActResult>>;
}

/** The proposal fields resume needs (read by decide before the CAS). */
export interface ResumeProposal {
  readonly id: string;
  readonly workspaceId: string;
  readonly connectionId: string;
  readonly actionType: string;
  readonly draftPayload: unknown;
  readonly editedPayload: unknown;
  /** APPROVED or EDITED (the winning CAS target). */
  readonly state: ProposedActionState;
  /** Session-bound approver (SR-1). */
  readonly approvedByUserId: string;
}

const OUTCOME_MAP: Record<ActResult["outcome"], ActionOutcome> = {
  SUCCESS: ActionOutcome.SUCCESS,
  FAILED: ActionOutcome.FAILED,
  PARTIAL: ActionOutcome.PARTIAL,
};

/** A bodySnapshot is storable iff it is null or a redaction sentinel. */
function isRedactionSentinel(bodySnapshot: string | null): boolean {
  return bodySnapshot === null || /^\[REDACTED/.test(bodySnapshot);
}

/** Derive the redacted comms-body sentinel from the redacted input summary. */
function bodySentinel(inputSummary: unknown): string | null {
  if (inputSummary && typeof inputSummary === "object") {
    const body = (inputSummary as Record<string, unknown>)["body"];
    if (typeof body === "string") return body;
  }
  return null;
}

/**
 * Re-drive the act for an APPROVED/EDITED proposal exactly once and finalize.
 *
 * Picks the payload off `state` (EDITED -> editedPayload, else draftPayload),
 * REDACTS the payload FAIL-CLOSED (cc-0) before any ledger write, runs the act
 * OUTSIDE any DB tx (cc-2), then appends the hashed ledger row under the
 * per-workspace advisory lock and CAS-flips the proposal to EXECUTED in a SHORT
 * tx. Returns the new ledger entry id on success.
 */
export async function resumeExecution(
  prisma: PrismaClient,
  actPort: ConnectorActPort,
  proposal: ResumeProposal,
): Promise<AppResult<{ ledgerEntryId: string; alreadyExecuted: boolean }>> {
  const useEdited = proposal.state === ProposedActionState.EDITED;
  const payload = useEdited ? proposal.editedPayload : proposal.draftPayload;

  // REDACT BEFORE HASH, FAIL CLOSED (cc-0). If the tool has no persistence.input
  // redactor, redactToolInputForPersistence returns the REDACTION_UNAVAILABLE
  // sentinel; refuse to write the ledger rather than hash/store the raw payload.
  // (The FAILED path below is reachable for an ACT_KIND_UNSUPPORTED actionType,
  // so this guard must fire BEFORE either the success or the FAILED append.)
  const inputSummary = redactToolInputForPersistence(
    proposal.actionType,
    payload,
  );
  if (inputSummary === REDACTION_UNAVAILABLE) {
    return err({
      code: RUNTIME_ERROR_REDACTION_UNAVAILABLE,
      message: `No persistence redactor for actionType '${proposal.actionType}'; refusing to write the ledger.`,
      statusHint: 500,
      details: { actionType: proposal.actionType },
    });
  }

  const bodySnapshot = bodySentinel(inputSummary);
  // Defense in depth: never store a body that is not a redaction sentinel.
  if (!isRedactionSentinel(bodySnapshot)) {
    return err({
      code: RUNTIME_ERROR_REDACTION_UNAVAILABLE,
      message: `Refusing to write a non-redacted bodySnapshot for actionType '${proposal.actionType}'.`,
      statusHint: 500,
      details: { actionType: proposal.actionType },
    });
  }

  const actorString = `USER:${proposal.approvedByUserId}`;
  const redactedInput = inputSummary as Prisma.InputJsonValue;

  // STEP 2 (cc-2): drive the act OUTSIDE any DB transaction. The CAS winner
  // (decide.ts already won PENDING -> APPROVED|EDITED) is the sole actor here.
  // AT-LEAST-ONCE: a crash after this send but before the ledger commit means
  // the side effect happened without an EXECUTED flip; inherent and acceptable.
  const acted = await actPort.act({
    workspaceId: proposal.workspaceId,
    connectionId: proposal.connectionId,
    actionType: proposal.actionType,
    payload,
  });

  if (!acted.ok) {
    // STEP 4 (cc-1): act failed. Append a FAILED (redacted) ledger row in a
    // SHORT tx and LEAVE the proposal APPROVED/EDITED (do NOT roll back to
    // PENDING, which would risk a double-send). Auto-retry is OUT of MVP scope.
    await prisma.$transaction(async (tx) => {
      await appendLedgerEntry(tx, {
        workspaceId: proposal.workspaceId,
        connectionId: proposal.connectionId,
        proposedActionId: proposal.id,
        approvedByUserId: proposal.approvedByUserId,
        actor: actorString,
        actionType: proposal.actionType,
        inputSummary: redactedInput,
        bodySnapshot,
        outcome: ActionOutcome.FAILED,
        outcomeDetail: { errorCode: acted.error.code },
      });
    });
    return err({
      code: RUNTIME_ERROR_ACT_FAILED,
      message: acted.error.message,
      statusHint: acted.error.statusHint ?? 502,
      details: { errorCode: acted.error.code },
    });
  }

  // STEP 3 (cc-2): the send succeeded. In a SHORT tx, append the success ledger
  // row under the advisory lock and CAS-flip the proposal to EXECUTED.
  const outcome = OUTCOME_MAP[acted.data.outcome];
  const externalEntityId = acted.data.externalEntityId ?? null;

  try {
    return await prisma.$transaction(async (tx) => {
      const appended = await appendLedgerEntry(tx, {
        workspaceId: proposal.workspaceId,
        connectionId: proposal.connectionId,
        proposedActionId: proposal.id,
        approvedByUserId: proposal.approvedByUserId,
        actor: actorString,
        actionType: proposal.actionType,
        inputSummary: redactedInput,
        bodySnapshot,
        outcome,
        outcomeDetail: externalEntityId ? { externalEntityId } : null,
      });

      // EXECUTED CAS: only flip a still-APPROVED/EDITED proposal. A concurrent
      // decision that already executed leaves count===0 here; we throw to roll
      // THIS short tx back (unwinding this ledger row) so the FIRST winner's
      // single EXECUTED + single ledger row stand. (The act already happened
      // for both; at-least-once. The CAS prevents a SECOND ledger/EXECUTED.)
      // Unchecked variant so the scalar FK `actionLedgerEntryId` is settable in
      // updateMany.
      const executedData: Prisma.ProposedActionUncheckedUpdateManyInput = {
        state: ProposedActionState.EXECUTED,
        executedAt: new Date(),
        actionLedgerEntryId: appended.id,
      };
      const flipped = await tx.proposedAction.updateMany({
        where: {
          id: proposal.id,
          // workspace-scoped (fs-0) for the ALS tenancy backstop.
          workspaceId: proposal.workspaceId,
          state: {
            in: [ProposedActionState.APPROVED, ProposedActionState.EDITED],
          },
        },
        data: executedData,
      });
      if (flipped.count === 0) {
        throw new ExecutedCasLost(proposal.id);
      }

      return ok({ ledgerEntryId: appended.id, alreadyExecuted: false });
    });
  } catch (e) {
    if (e instanceof ExecutedCasLost) {
      // The tx rolled back: another decision already executed this proposal.
      // Read the committed ledger entry id and report an idempotent no-op.
      // SCOPED to the workspace (fs-0): a bare findUnique under the live ALS
      // context would throw the F1 tenancy backstop.
      const existing = await prisma.proposedAction.findFirst({
        where: { id: proposal.id, workspaceId: proposal.workspaceId },
        select: { actionLedgerEntryId: true },
      });
      return ok({
        ledgerEntryId: existing?.actionLedgerEntryId ?? "",
        alreadyExecuted: true,
      });
    }
    throw e;
  }
}

/** Internal signal: the EXECUTED CAS lost; the tx must roll back. */
class ExecutedCasLost extends Error {
  constructor(proposedActionId: string) {
    super(`EXECUTED CAS lost for proposal ${proposedActionId}`);
    this.name = "ExecutedCasLost";
  }
}
