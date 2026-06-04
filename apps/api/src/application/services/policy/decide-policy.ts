// decidePolicy (M10, AC-7). The policy/preference LEARNING thread: the owner
// confirms, edits, or rejects a DERIVED PROPOSED ProceduralRecord draft, which is
// what makes lookup_policy answer (SR-5) and what the next derivation defers to
// (the visible self-improving loop on one slice).
//
// THE SHARED SERVICE (UI/agent parity, PLAN.md section 2): BOTH the
// POST /policies/:id/decision route AND the decide_policy tool-bus path call this
// one service, so the agent loop can confirm a policy exactly as the UI does;
// there is no UI-only learning state.
//
//   - CONFIRM: the PROPOSED draft becomes the authoritative current version
//     (status APPROVED, isCurrent true). Any prior APPROVED current for the same
//     procedureKey is CLOSED first (close-first: exactly one isCurrent+APPROVED
//     per procedureKey, mirroring the BrainFact supersession discipline).
//   - EDIT: a NEW APPROVED current row carrying the owner's editedStatement (the
//     authoritative wording, stripEmails-guarded) is created, superseding the
//     PROPOSED draft (and any prior current). The draft is closed.
//   - REJECT: the draft is marked REJECTED and not current. No authoritative
//     version is produced.
//
// THE LEARNING RECORD: the ProceduralRecord supersession chain (the APPROVED
// version superseding the PROPOSED draft, attributable via the breadcrumb +
// timestamped via validFrom/supersededAt) IS the visible learning record. NOTE:
// the existing LearningSignal model is rigidly insight+proposedAction-keyed and
// does not fit policy confirmation, so it is intentionally NOT used here;
// LearningSignal remains the action-surface (approve/edit/reject a drafted send)
// model.
//
// TENANCY (SR-1 / SR-3): the workspaceId is the session-bound tenant (never an
// argument from the body); every read/write carries it explicitly and runs under
// runWithWorkspace so the $extends backstop sees the context. A workspace can only
// decide ITS OWN policy: a draft id not in the active workspace returns
// POLICY_NOT_FOUND (a cross-workspace attempt finds nothing in scope, denied).
//
// PRIVACY (.claude/rules/database.md): the editedStatement is the owner's wording,
// stripEmails-guarded before it can become durable; the title carries forward; the
// breadcrumb carries forward so the authoritative version stays grounded.
//
// No em dashes (CLAUDE.md).

import { ok, err, type AppResult } from "@connectai/result";
import {
  BrainStatus,
  type PrismaClient,
  runWithWorkspace,
} from "@connectai/database";
import { stripEmails } from "../ingest/gmail-synthesize.js";
import { categoryFromKey } from "../../brain/procedure-category.js";

export type PolicyDecision = "CONFIRM" | "EDIT" | "REJECT" | "REVERT";

export const POLICY_NOT_FOUND = "POLICY_NOT_FOUND";
export const POLICY_EDIT_STATEMENT_REQUIRED = "POLICY_EDIT_STATEMENT_REQUIRED";
export const POLICY_NOT_DECIDABLE = "POLICY_NOT_DECIDABLE";
export const POLICY_DECISION_FAILED = "POLICY_DECISION_FAILED";

export interface DecidePolicyInput {
  readonly procedureId: string;
  readonly decision: PolicyDecision;
  /** Required only when decision === 'EDIT': the owner's authoritative wording. */
  readonly editedStatement?: string;
  /** Session-bound tenant (SR-1); the cross-tenant check is against this. */
  readonly workspaceId: string;
}

export interface DecidePolicyResult {
  readonly procedureId: string;
  /** The id of the authoritative current row after the decision (the same id on
   *  CONFIRM, a NEW id on EDIT, the draft id on REJECT). null only on REVERT of a
   *  first confirmation, where no prior version remains to be current. */
  readonly currentId: string | null;
  readonly status: "APPROVED" | "REJECTED" | "REVERTED";
  readonly procedureKey: string;
  readonly title: string;
  readonly statement: string;
}

/**
 * Decide a ProceduralRecord draft (the AC-7 learning thread). Idempotent-ish on
 * the draft id + status guard; cross-tenant-checked; close-first supersession so
 * exactly one isCurrent+APPROVED row exists per procedureKey after a CONFIRM/EDIT.
 */
export async function decidePolicy(
  prisma: PrismaClient,
  input: DecidePolicyInput,
): Promise<AppResult<DecidePolicyResult>> {
  // fs: an EDIT MUST carry a non-empty editedStatement (the transport schema also
  // 400s this; defend in depth for direct/tool-bus callers). Guard BEFORE the read.
  if (input.decision === "EDIT") {
    const trimmed = (input.editedStatement ?? "").trim();
    if (trimmed.length === 0) {
      return err({
        code: POLICY_EDIT_STATEMENT_REQUIRED,
        message: "EDIT requires a non-empty editedStatement.",
        statusHint: 400,
      });
    }
  }

  return runWithWorkspace(input.workspaceId, async () => {
    // Cross-tenant + existence check (SR-1/SR-3). Scoped to the session workspace;
    // a foreign or missing draft does not match.
    let draft:
      | {
          id: string;
          workspaceId: string;
          procedureKey: string;
          title: string;
          statement: string;
          status: BrainStatus;
          isCurrent: boolean;
          validFrom: Date;
          breadcrumb: unknown;
          supersedesId: string | null;
        }
      | null;
    try {
      draft = await prisma.proceduralRecord.findFirst({
        where: { id: input.procedureId, workspaceId: input.workspaceId },
        select: {
          id: true,
          workspaceId: true,
          procedureKey: true,
          title: true,
          statement: true,
          status: true,
          isCurrent: true,
          validFrom: true,
          breadcrumb: true,
          supersedesId: true,
        },
      });
    } catch (e) {
      return err({
        code: POLICY_DECISION_FAILED,
        message: "Failed to read the policy draft.",
        statusHint: 500,
        details: { error: e instanceof Error ? e.message : String(e) },
      });
    }

    if (!draft) {
      return err({
        code: POLICY_NOT_FOUND,
        message: "No such policy in this workspace.",
        statusHint: 404,
      });
    }

    // B5: REVERT undoes a CONFIRMED (APPROVED, current) learning. It is the
    // inverse of CONFIRM/EDIT/REJECT (which act on PROPOSED drafts), so it is
    // handled BEFORE the PROPOSED guard below.
    if (input.decision === "REVERT") {
      return revertApproved(prisma, input.workspaceId, draft);
    }

    // Only a PROPOSED, current draft is decidable. An already-APPROVED current row
    // is the authoritative version (nothing to confirm); a REJECTED / superseded
    // row is terminal. This keeps the decision an explicit one-time promotion.
    if (draft.status !== BrainStatus.PROPOSED || !draft.isCurrent) {
      return err({
        code: POLICY_NOT_DECIDABLE,
        message:
          "Only a current PROPOSED policy draft can be confirmed, edited, or rejected.",
        statusHint: 409,
      });
    }

    if (input.decision === "REJECT") {
      return rejectDraft(prisma, input.workspaceId, draft);
    }

    // CONFIRM / EDIT: produce the authoritative APPROVED current version. The
    // close-first supersession + the promote/insert run in a SINGLE transaction so
    // the store never shows two isCurrent rows for the key (the partial unique
    // index proceduralrecord_one_current_per_key is the HARD backstop).
    try {
      const result = await prisma.$transaction(async (tx) => {
        // Close any prior APPROVED current for this key FIRST (there is at most one
        // by the invariant). The PROPOSED draft being decided is the current row,
        // so a separate prior-APPROVED only exists in the carry-forward re-derive
        // case; close it defensively so the invariant holds.
        const priorApproved = await tx.proceduralRecord.findFirst({
          where: {
            workspaceId: input.workspaceId,
            procedureKey: draft.procedureKey,
            isCurrent: true,
            status: BrainStatus.APPROVED,
            id: { not: draft.id },
          },
          select: { id: true },
        });
        if (priorApproved) {
          await tx.proceduralRecord.updateMany({
            where: { id: priorApproved.id, workspaceId: input.workspaceId },
            data: { isCurrent: false, supersededAt: new Date(), validTo: new Date() },
          });
        }

        if (input.decision === "CONFIRM") {
          // Promote the draft IN PLACE to APPROVED current. Confirming the owner's
          // wording verbatim (no new statement), so the draft id stays the
          // authoritative id. Stamp supersedesId to the prior approved (if any) so
          // the learning chain is visible.
          await tx.proceduralRecord.updateMany({
            where: { id: draft.id, workspaceId: input.workspaceId },
            data: {
              status: BrainStatus.APPROVED,
              isCurrent: true,
              ...(priorApproved ? { supersedesId: priorApproved.id } : {}),
            },
          });
          return {
            currentId: draft.id,
            status: "APPROVED" as const,
            title: draft.title,
            statement: draft.statement,
          };
        }

        // EDIT: close the PROPOSED draft and create a NEW APPROVED current row that
        // carries the owner's edited statement (stripEmails-guarded). It supersedes
        // the draft (the owner's authoritative wording replaces the derived one).
        const editedStatement = stripEmails(input.editedStatement ?? "").trim();
        await tx.proceduralRecord.updateMany({
          where: { id: draft.id, workspaceId: input.workspaceId },
          data: { isCurrent: false, supersededAt: new Date(), validTo: new Date() },
        });
        const created = await tx.proceduralRecord.create({
          data: {
            workspaceId: input.workspaceId,
            procedureKey: draft.procedureKey,
            title: draft.title,
            statement: editedStatement,
            // B3: stamp the category on this new post-B3 row (derived from the
            // carried-forward procedureKey) so storage stays consistent with the
            // ingest write-path, not reliant on the read-path fallback.
            category: categoryFromKey(draft.procedureKey),
            status: BrainStatus.APPROVED,
            isCurrent: true,
            validFrom: draft.validFrom,
            validTo: null,
            breadcrumb: draft.breadcrumb as object,
            supersedesId: draft.id,
          },
          select: { id: true },
        });
        return {
          currentId: created.id,
          status: "APPROVED" as const,
          title: draft.title,
          statement: editedStatement,
        };
      });

      return ok({
        procedureId: input.procedureId,
        currentId: result.currentId,
        status: result.status,
        procedureKey: draft.procedureKey,
        title: result.title,
        statement: result.statement,
      });
    } catch (e) {
      return err({
        code: POLICY_DECISION_FAILED,
        message: "Failed to record the policy decision.",
        statusHint: 500,
        details: { error: e instanceof Error ? e.message : String(e) },
      });
    }
  });
}

/**
 * B5 REVERT path: undo a CONFIRMED learning (the kit's one-tap revert; the brain
 * is "not a black box"). Requires an APPROVED + current record. Closes it
 * (isCurrent:false, supersededAt/validTo stamped) and, if it superseded a prior
 * version, REACTIVATES that predecessor as current so the brain falls back to the
 * known-good prior wording. Close-first then reactivate, in one transaction, so the
 * one-current-per-key invariant never breaks. Agent-parity: reached via the same
 * decidePolicy path the SPA uses (decision: "REVERT").
 */
async function revertApproved(
  prisma: PrismaClient,
  workspaceId: string,
  draft: {
    id: string;
    procedureKey: string;
    title: string;
    statement: string;
    status: BrainStatus;
    isCurrent: boolean;
    supersedesId: string | null;
  },
): Promise<AppResult<DecidePolicyResult>> {
  if (draft.status !== BrainStatus.APPROVED || !draft.isCurrent) {
    return err({
      code: POLICY_NOT_DECIDABLE,
      message: "Only a current APPROVED learning can be reverted.",
      statusHint: 409,
    });
  }
  try {
    type RevertOutcome =
      | { kind: "STALE" }
      | { kind: "RESTORED"; currentId: string; statement: string }
      | { kind: "REMOVED"; currentId: null; statement: string };
    const outcome: RevertOutcome = await prisma.$transaction(async (tx) => {
      const now = new Date();
      // Close the reverted record first (frees the one-current slot for the key).
      // The WHERE RE-CHECKS status:APPROVED + isCurrent INSIDE the transaction (the
      // outer guard read draft outside it): a concurrent ingest that already
      // superseded this record makes count 0, so we honestly 409 instead of
      // reporting a misleading "removed" while a freshly-derived draft is current.
      // Also NULL supersedesId: `ProceduralRecord.supersedesId` is @unique, so
      // leaving R -> P linked would collide with the NEXT ingest's
      // insert(... supersedesId: P.id) once P is reactivated, permanently breaking
      // re-derivation for this procedureKey. Releasing the link frees P's id again.
      const closed = await tx.proceduralRecord.updateMany({
        where: { id: draft.id, workspaceId, status: BrainStatus.APPROVED, isCurrent: true },
        data: { isCurrent: false, supersededAt: now, validTo: now, supersedesId: null },
      });
      if (closed.count === 0) {
        return { kind: "STALE" };
      }
      // Reactivate the immediate predecessor ONLY if it was a prior APPROVED
      // version (the known-good wording to fall back to). A PROPOSED/REJECTED
      // predecessor is not restored: reverting a first confirmation simply removes
      // the learning (no current version remains).
      if (draft.supersedesId) {
        const prior = await tx.proceduralRecord.findFirst({
          where: {
            id: draft.supersedesId,
            workspaceId,
            status: BrainStatus.APPROVED,
          },
          select: { id: true, statement: true },
        });
        if (prior) {
          await tx.proceduralRecord.updateMany({
            where: { id: prior.id, workspaceId },
            data: { isCurrent: true, supersededAt: null, validTo: null },
          });
          return { kind: "RESTORED", currentId: prior.id, statement: prior.statement };
        }
      }
      // No prior APPROVED version to fall back to: reverting a first confirmation
      // removes the learning outright. currentId is null (no current row remains);
      // the closed draft's wording is echoed back only for the response message.
      return { kind: "REMOVED", currentId: null, statement: draft.statement };
    });
    if (outcome.kind === "STALE") {
      return err({
        code: POLICY_NOT_DECIDABLE,
        message: "This learning was changed concurrently and is no longer the current version.",
        statusHint: 409,
      });
    }
    return ok({
      procedureId: draft.id,
      currentId: outcome.currentId,
      status: "REVERTED",
      procedureKey: draft.procedureKey,
      title: draft.title,
      statement: outcome.statement,
    });
  } catch (e) {
    return err({
      code: POLICY_DECISION_FAILED,
      message: "Failed to revert the learning.",
      statusHint: 500,
      details: { error: e instanceof Error ? e.message : String(e) },
    });
  }
}

/** REJECT path: mark the draft REJECTED + not current. Terminal; no authoritative version. */
async function rejectDraft(
  prisma: PrismaClient,
  workspaceId: string,
  draft: { id: string; procedureKey: string; title: string; statement: string },
): Promise<AppResult<DecidePolicyResult>> {
  try {
    await prisma.proceduralRecord.updateMany({
      where: { id: draft.id, workspaceId },
      data: { status: BrainStatus.REJECTED, isCurrent: false, supersededAt: new Date(), validTo: new Date() },
    });
  } catch (e) {
    return err({
      code: POLICY_DECISION_FAILED,
      message: "Failed to record the policy rejection.",
      statusHint: 500,
      details: { error: e instanceof Error ? e.message : String(e) },
    });
  }
  return ok({
    procedureId: draft.id,
    currentId: draft.id,
    status: "REJECTED",
    procedureKey: draft.procedureKey,
    title: draft.title,
    statement: draft.statement,
  });
}
