// resumeExecution (F7). Cobrain-first-class resume: the owner's decision drives
// the F5 act step EXACTLY once, then writes the hash-chained ActionLedgerEntry
// row and flips the proposal to EXECUTED, ALL IN ONE transaction.
//
// Exactly-once is the EXECUTED CAS: the act call + appendLedgerEntry + the
// `APPROVED|EDITED -> EXECUTED` updateMany live in one tx. A second concurrent
// decision that lost the APPROVED CAS never gets here; one that somehow re-enters
// loses the EXECUTED CAS (count===0) and the whole tx rolls back (no second act,
// no second ledger row). The act runs INSIDE the tx so a rollback also unwinds
// the EXECUTED flip if the ledger write fails.
//
// The act side-effect is injected as a ConnectorActPort so the exactly-once
// guarantee is unit-testable without the live vault / Gmail. The live boot wires
// the real F5 connector act.
//
// Finalize-on-throw / on-failure: if the act returns a FAILED AppResult we still
// append a FAILED ledger row (the chain records the attempt) but DO NOT flip to
// EXECUTED (the proposal stays APPROVED/EDITED so a retry is possible), and we
// surface the act error.

import { ok, err, type AppResult } from "@cobrain/result";
import {
  type PrismaClient,
  type Prisma,
  ProposedActionState,
  ActionOutcome,
  appendLedgerEntry,
} from "@cobrain/database";
import { redactToolInputForPersistence } from "@cobrain/tool-bus";
import { RUNTIME_ERROR_ACT_FAILED } from "./constants.js";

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
 * runs the act, REDACTS the payload before any ledger write (BINDING,
 * .claude/rules/database.md section 4), appends the hashed ledger row under the
 * per-workspace advisory lock, and CAS-flips the proposal to EXECUTED, all in
 * one tx. Returns the new ledger entry id on success.
 */
export async function resumeExecution(
  prisma: PrismaClient,
  actPort: ConnectorActPort,
  proposal: ResumeProposal,
): Promise<AppResult<{ ledgerEntryId: string; alreadyExecuted: boolean }>> {
  const useEdited = proposal.state === ProposedActionState.EDITED;
  const payload = useEdited ? proposal.editedPayload : proposal.draftPayload;

  // REDACT BEFORE HASH: the inputSummary / bodySnapshot are the redacted
  // sentinel; the raw comms body never reaches the ledger or the hash.
  const inputSummary = redactToolInputForPersistence(
    proposal.actionType,
    payload,
  );
  const bodySnapshot = bodySentinel(inputSummary);
  const actorString = `USER:${proposal.approvedByUserId}`;

  try {
    return await prisma.$transaction(async (tx) => {
      // Drive the act EXACTLY once. The act runs inside the tx so a ledger /
      // CAS failure unwinds it. (At MVP single-user volume holding the
      // advisory lock for the send's duration is acceptable; F7 spec Risks.)
      const acted = await actPort.act({
        workspaceId: proposal.workspaceId,
        connectionId: proposal.connectionId,
        actionType: proposal.actionType,
        payload,
      });

      if (!acted.ok) {
        // Finalize-on-failure: write a FAILED ledger row (the chain records the
        // attempt) but leave the proposal APPROVED/EDITED so a retry is
        // possible. Surface the act error.
        await appendLedgerEntry(tx, {
          workspaceId: proposal.workspaceId,
          connectionId: proposal.connectionId,
          proposedActionId: proposal.id,
          approvedByUserId: proposal.approvedByUserId,
          actor: actorString,
          actionType: proposal.actionType,
          inputSummary: (inputSummary ?? null) as Prisma.InputJsonValue,
          bodySnapshot,
          outcome: ActionOutcome.FAILED,
          outcomeDetail: { errorCode: acted.error.code },
        });
        return err({
          code: RUNTIME_ERROR_ACT_FAILED,
          message: acted.error.message,
          statusHint: acted.error.statusHint ?? 502,
          details: { errorCode: acted.error.code },
        });
      }

      const outcome = OUTCOME_MAP[acted.data.outcome];
      const appended = await appendLedgerEntry(tx, {
        workspaceId: proposal.workspaceId,
        connectionId: proposal.connectionId,
        proposedActionId: proposal.id,
        approvedByUserId: proposal.approvedByUserId,
        actor: actorString,
        actionType: proposal.actionType,
        inputSummary: (inputSummary ?? null) as Prisma.InputJsonValue,
        bodySnapshot,
        outcome,
        outcomeDetail: acted.data.externalEntityId
          ? { externalEntityId: acted.data.externalEntityId }
          : null,
      });

      // EXECUTED CAS: only flip a still-APPROVED/EDITED proposal. A concurrent
      // decision that already executed leaves count===0 here; we throw to roll
      // the whole tx back (unwinding this act + this ledger row) so the FIRST
      // winner's single EXECUTED + single ledger row stand.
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
      const existing = await prisma.proposedAction.findUnique({
        where: { id: proposal.id },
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
