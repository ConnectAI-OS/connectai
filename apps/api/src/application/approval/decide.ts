// decideProposal (F7). The decision endpoint: the sole driver of the act path.
//
// Idempotency key = ProposedAction.id. Flow:
//   - cross-tenant check (proposal.workspaceId == session workspace, SR-1/SR-3);
//   - APPROVE / EDIT: CAS `PENDING -> APPROVED|EDITED` (updateMany count-checked),
//     stamping approvedByUserId (session-bound) + decidedAt (and editedPayload on
//     EDIT). A winning CAS drives the act EXACTLY once via resumeExecution
//     (act runs OUTSIDE the DB tx, then a SHORT tx appends the ledger row +
//     CAS-flips to EXECUTED under the advisory lock; cc-2). A lost CAS no-ops:
//     re-read the current state and return its terminal result (do NOT execute
//     again). All proposal/ledger re-reads are workspace-scoped (fs-0) so they
//     pass the F1 tenancy backstop under the live ALS context.
//   - REJECT: CAS `PENDING -> REJECTED` + decidedAt; NO act, NO ledger row;
//     terminal. A lost CAS no-ops.
//
// Fail-CLOSED on read errors (a failed pre-read returns AWAITING via the gate).
// `userId` is bound from the verified session by the caller (SR-1), never from
// the request body.

import { z } from "zod";
import { ok, err, type AppResult } from "@connectai/result";
import {
  type PrismaClient,
  type Prisma,
  ProposedActionState,
} from "@connectai/database";
import { getToolMetadata } from "@connectai/tool-bus";
import {
  RUNTIME_ERROR_APPROVAL_REJECTED,
  RUNTIME_ERROR_CROSS_WORKSPACE_DENIED,
  RUNTIME_ERROR_PROPOSAL_NOT_FOUND,
  RUNTIME_ERROR_EDIT_PAYLOAD_REQUIRED,
  RUNTIME_ERROR_EDIT_NOT_SUPPORTED,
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
        actionType: string;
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
        actionType: true,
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

  // fs-1: an EDIT MUST carry a non-empty editedPayload (the transport schema
  // already 400s this, but decideProposal is also called directly; defend in
  // depth so an EDIT never acts on a null payload). Reject BEFORE the CAS so the
  // proposal stays PENDING and re-decidable.
  if (input.decision === "EDIT" && isEmptyPayload(input.editedPayload)) {
    return err({
      code: RUNTIME_ERROR_EDIT_PAYLOAD_REQUIRED,
      message: "EDIT requires a non-empty editedPayload.",
      statusHint: 400,
    });
  }

  // FAIL CLOSED (review-82): an EDIT is only legal for an action that declares an
  // editable surface (`editableDraft`). Without one we have no allowlist to merge
  // against, so the old code stored the raw client payload verbatim, a fail-OPEN
  // path: a registered action that self-sends or carries attendees but is missing
  // its descriptor (boot-order, a future action, a dropped descriptor) would let a
  // client-supplied recipient/attendee reach the act. We refuse the EDIT instead
  // (approve or reject the draft as-is). The merge allowlist is the SOLE guard for
  // calendar attendees (no act-boundary re-pin), so this must not fall open.
  if (input.decision === "EDIT" && !hasEditableDraft(current.actionType)) {
    return err({
      code: RUNTIME_ERROR_EDIT_NOT_SUPPORTED,
      message:
        "This action has no editable fields; approve or reject it as drafted.",
      statusHint: 400,
    });
  }

  // fs-3 (BLOCKING security fix), generalized for A1: MERGE the edit over the
  // stored server-composed draft using the action's declared editable-field
  // allowlist, BEFORE validation. The EDIT path otherwise stores `editedPayload`
  // verbatim, and resume/act read the payload straight off it, so an authed
  // client (or the agent-native path) could EDIT a server-composed field (a
  // self-send `to: ["attacker@evil.com"]`, swapped calendar `attendees`) and
  // either exfiltrate the derived reply or rewrite the action. The API is the
  // trust boundary (the SPA-only self-send invariant is not enough). For ANY
  // action that declares an `editableDraft`, we therefore overlay ONLY the
  // allowlisted editable keys (e.g. {subject, body} for email;
  // {operation,title,start,end,description} for calendar) onto the stored draft:
  // every other field (recipients, attendees, ids) is taken from the
  // server-composed draftPayload, never the client. The merge runs BEFORE
  // validation so the merged payload (which carries the draft's required
  // server-composed fields, e.g. the email `to`) is what we validate: the FE only
  // ever sends the editable subset, so validating the raw client edit would
  // reject a legitimate {subject, body} edit for missing `to`. We need the
  // draftPayload to merge over, so read it here (only for actions with a declared
  // editable surface; an action with no descriptor keeps the verbatim path).
  // Defense in depth: connector-act-port also re-resolves the executing mailbox.
  let pinnedEditedPayload: unknown = input.editedPayload;
  if (input.decision === "EDIT" && hasEditableDraft(current.actionType)) {
    let storedDraft: { draftPayload: unknown } | null;
    try {
      storedDraft = await prisma.proposedAction.findFirst({
        where: { id: input.proposedActionId, workspaceId: input.workspaceId },
        select: { draftPayload: true },
      });
    } catch (e) {
      return err({
        code: RUNTIME_ERROR_PROPOSAL_NOT_FOUND,
        message: "Failed to read the proposal draft for the editable-field merge.",
        statusHint: 500,
        details: { error: e instanceof Error ? e.message : String(e) },
      });
    }
    if (!storedDraft) {
      return err({
        code: RUNTIME_ERROR_CROSS_WORKSPACE_DENIED,
        message: "No such proposal in this workspace.",
        statusHint: 404,
      });
    }
    // An EDIT must touch at least one declared editable field; an edit that
    // supplies only non-editable / unknown keys overlays nothing (it equals the
    // draft) and is indistinguishable from an APPROVE. Reject it 400 so a
    // malformed edit never silently becomes a no-op send (and the proposal stays
    // PENDING / re-decidable).
    if (!editsAnEditableField(current.actionType, input.editedPayload)) {
      return err({
        code: RUNTIME_ERROR_EDIT_PAYLOAD_REQUIRED,
        message:
          "EDIT must change at least one editable field; approve to send as drafted.",
        statusHint: 400,
      });
    }
    pinnedEditedPayload = mergeEditableFields(
      current.actionType,
      storedDraft.draftPayload,
      input.editedPayload,
    );
  }

  // fs-2: validate the (merged) payload against the action's registered input
  // schema BEFORE the CAS, so a malformed edit is a 400 and never reaches the act
  // path. We validate `pinnedEditedPayload` (the merge result), not the raw
  // client edit, so the draft's server-composed required fields count toward
  // validation. (No registered schema -> skip; the act-port mapper degrades.)
  if (input.decision === "EDIT") {
    const schemaError = validateEditedPayload(
      current.actionType,
      pinnedEditedPayload,
    );
    if (schemaError) return err(schemaError);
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
    // fs-3 / A1: persist the MERGED edited payload, not the raw client input. For
    // an action with an editable surface this is the allowlisted edit merged over
    // the server-composed draft (recipients/attendees/ids taken from the draft,
    // never the client), so a foreign recipient or swapped attendee never reaches
    // the durable row OR the act path.
    data.editedPayload = (pinnedEditedPayload ?? null) as Prisma.InputJsonValue;
  }

  let won: { count: number };
  try {
    won = await prisma.proposedAction.updateMany({
      // workspace-scoped (fs-0): the CAS runs under the live ALS context, so the
      // tenancy backstop requires a workspaceId predicate on the updateMany.
      where: {
        id: input.proposedActionId,
        workspaceId: input.workspaceId,
        state: ProposedActionState.PENDING,
      },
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
  // the (now-decided) state. SCOPED to the session workspace (fs-0): a bare
  // findUnique({where:{id}}) under the live auth-hook ALS context throws the F1
  // tenancy backstop ("Tenancy violation"), 500-ing the happy path. The
  // workspaceId is the session-bound one we already cross-checked above.
  const decided = await prisma.proposedAction.findFirst({
    where: { id: input.proposedActionId, workspaceId: input.workspaceId },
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
    // The act failed: a FAILED (redacted) ledger row was written and the
    // proposal is LEFT APPROVED/EDITED (not rolled back to PENDING, which would
    // risk a double-send given the at-least-once act). Surface the act error.
    // Auto-retry of an APPROVED-but-not-EXECUTED proposal is OUT of MVP scope
    // (a manual / F8 concern); nothing re-drives it for now (cc-1).
    return err(resumed.error);
  }

  return ok({
    proposedActionId: decided.id,
    state: ProposedActionState.EXECUTED,
    ledgerEntryId: resumed.data.ledgerEntryId || null,
    noop: resumed.data.alreadyExecuted,
  });
}

/**
 * An editedPayload is "empty" when it is undefined, null, or an object with no
 * own keys. fs-1: an EDIT with an empty payload would act on null, so we reject
 * it (the transport schema also 400s this; this is the defense-in-depth guard
 * for direct callers).
 */
function isEmptyPayload(payload: unknown): boolean {
  if (payload === undefined || payload === null) return true;
  if (typeof payload === "object" && Object.keys(payload as object).length === 0)
    return true;
  return false;
}

/**
 * fs-2: validate `editedPayload` against the action's registered tool
 * `inputSchema` (a zod raw shape held by the tool-bus registry). Returns an
 * AppError (400) on a mismatch, or null when valid (or when the tool declares
 * no schema, in which case we cannot validate and defer to the act-port mapper).
 */
function validateEditedPayload(
  actionType: string,
  editedPayload: unknown,
): { code: string; message: string; statusHint: number; details?: unknown } | null {
  const meta = getToolMetadata(actionType);
  const shape = meta?.inputSchema;
  if (!shape) return null; // no registered schema: nothing to validate against
  const parsed = z.object(shape).safeParse(editedPayload);
  if (parsed.success) return null;
  return {
    code: RUNTIME_ERROR_EDIT_PAYLOAD_REQUIRED,
    message: "editedPayload does not match the action's input schema.",
    statusHint: 400,
    details: {
      issues: parsed.error.issues.map((i) => ({
        path: i.path.join("."),
        message: i.message,
      })),
    },
  };
}

/**
 * A1: does the action declare an editable surface? When it does, EDIT overlays
 * only the declared editable keys onto the server-composed draft (the merge
 * below); when it does not, EDIT stores the client payload verbatim (the legacy
 * path for an action that ships before its `editableDraft` descriptor). The
 * descriptor lives in the tool-bus next to the tool's `inputSchema`, so the EDIT
 * allowlist, the projection, and the FE schema surface all derive from one
 * declared source and cannot drift.
 */
function hasEditableDraft(actionType: string): boolean {
  return Boolean(getToolMetadata(actionType)?.editableDraft);
}

/**
 * A1 (review-82): the action's declared editable-field allowlist, derived from
 * the single source of truth (the tool-bus `editableDraft.fields`). This is THE
 * security allowlist: `editsAnEditableField` (the EDIT-must-touch-a-field guard)
 * and `mergeEditableFields` (the overlay) MUST key off the identical set, so they
 * both call this one helper rather than re-deriving the list.
 */
function editableKeysFor(actionType: string): string[] {
  return (getToolMetadata(actionType)?.editableDraft?.fields ?? []).map((f) => f.key);
}

/**
 * A1: does the client edit supply at least one of the action's declared editable
 * keys? An edit that touches no editable field overlays nothing (it equals the
 * draft) and is rejected as malformed (see decideProposal). Caller ensures the
 * action has a descriptor (`hasEditableDraft`).
 */
function editsAnEditableField(actionType: string, editedPayload: unknown): boolean {
  const editableKeys = editableKeysFor(actionType);
  const edit =
    editedPayload && typeof editedPayload === "object"
      ? (editedPayload as Record<string, unknown>)
      : {};
  return editableKeys.some((k) => k in edit);
}

/**
 * A1 (subsumes fs-3): merge ONLY the action's declared editable fields of the
 * client edit over the server-composed draft. Every NON-editable field
 * (recipients to/cc/bcc, attendees, eventId, location, ids) is ALWAYS taken from
 * the draft, never the client, so a foreign `to` or a swapped `attendees` in the
 * client edit is ignored. The allowlist is the tool's `editableDraft.fields`
 * keys; an action with no descriptor never reaches here (`hasEditableDraft`).
 */
function mergeEditableFields(
  actionType: string,
  draftPayload: unknown,
  editedPayload: unknown,
): Record<string, unknown> {
  const editableKeys = editableKeysFor(actionType);
  const draft =
    draftPayload && typeof draftPayload === "object"
      ? (draftPayload as Record<string, unknown>)
      : {};
  const edit =
    editedPayload && typeof editedPayload === "object"
      ? (editedPayload as Record<string, unknown>)
      : {};
  // Start from the server-composed draft (carries the pinned recipients /
  // attendees / ids), then overlay only the allowlisted editable keys.
  const merged: Record<string, unknown> = { ...draft };
  for (const field of editableKeys) {
    if (field in edit) merged[field] = edit[field];
  }
  return merged;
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
      // workspace-scoped (fs-0) for the ALS tenancy backstop.
      where: {
        id: input.proposedActionId,
        workspaceId: input.workspaceId,
        state: ProposedActionState.PENDING,
      },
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
  // SCOPED to the session workspace (fs-0): a bare findUnique({where:{id}})
  // under the live ALS context throws the F1 tenancy backstop.
  const row = await prisma.proposedAction.findFirst({
    where: { id: input.proposedActionId, workspaceId: input.workspaceId },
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
