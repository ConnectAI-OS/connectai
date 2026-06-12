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

import { z } from 'zod';
import { ok, err, type AppResult } from '@connectai/result';
import { type PrismaClient, type Prisma, ProposedActionState } from '@connectai/database';
import { getToolMetadata } from '@connectai/tool-bus';
import { dispatchLLMCall } from '@connectai/inference';
import {
  RUNTIME_ERROR_APPROVAL_REJECTED,
  RUNTIME_ERROR_CROSS_WORKSPACE_DENIED,
  RUNTIME_ERROR_PROPOSAL_NOT_FOUND,
  RUNTIME_ERROR_EDIT_PAYLOAD_REQUIRED,
} from './constants.js';
import { resumeExecution, type ConnectorActPort } from './resume.js';
import {
  inferDraftPreferencesLLM,
  type PreferenceInferenceLLM,
} from '../learning/infer-preferences-llm.js';
import { commitEditLearning } from '../learning/commit-learning.js';

/**
 * Optional injected dependencies for decideProposal. `dispatchLLM` backs the CON-28
 * LLM-based preference inference (defaults to the production dispatchLLMCall
 * chokepoint); tests inject a deterministic stub so the learn step is hermetic.
 */
export interface DecideProposalDeps {
  readonly dispatchLLM: PreferenceInferenceLLM;
}

const defaultDecideDeps: DecideProposalDeps = { dispatchLLM: dispatchLLMCall };

export type Decision = 'APPROVE' | 'EDIT' | 'REJECT';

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
  deps: DecideProposalDeps = defaultDecideDeps,
): Promise<AppResult<DecideProposalResult>> {
  // Cross-tenant + existence check (SR-1/SR-3). Scoped to the session workspace;
  // a foreign or missing proposal does not match.
  let current: {
    id: string;
    workspaceId: string;
    state: ProposedActionState;
    actionType: string;
    actionLedgerEntryId: string | null;
  } | null;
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
      message: 'Failed to read the proposal.',
      statusHint: 500,
      details: { error: e instanceof Error ? e.message : String(e) },
    });
  }

  if (!current) {
    return err({
      code: RUNTIME_ERROR_CROSS_WORKSPACE_DENIED,
      message: 'No such proposal in this workspace.',
      statusHint: 404,
    });
  }

  if (input.decision === 'REJECT') {
    return rejectProposal(prisma, input, current.state);
  }

  // fs-1: an EDIT MUST carry a non-empty editedPayload (the transport schema
  // already 400s this, but decideProposal is also called directly; defend in
  // depth so an EDIT never acts on a null payload). Reject BEFORE the CAS so the
  // proposal stays PENDING and re-decidable.
  if (input.decision === 'EDIT' && isEmptyPayload(input.editedPayload)) {
    return err({
      code: RUNTIME_ERROR_EDIT_PAYLOAD_REQUIRED,
      message: 'EDIT requires a non-empty editedPayload.',
      statusHint: 400,
    });
  }

  // fs-2: validate editedPayload against the action's registered input schema
  // BEFORE the CAS, so a malformed edit is a 400 and never reaches the act path.
  // The tool-bus registry holds the zod raw-shape inputSchema for the proposal's
  // actionType. (No registered schema -> skip; the act-port mapper degrades.)
  if (input.decision === 'EDIT') {
    const schemaError = validateEditedPayload(current.actionType, input.editedPayload);
    if (schemaError) return err(schemaError);
  }

  // fs-3 (BLOCKING security fix): RE-PIN the send recipient. For a self-send
  // action the recipient is composed server-side from the owner's OWN mailbox
  // (insights.controller draft path) and is NEVER client-editable. The EDIT path
  // otherwise stores `editedPayload` verbatim, and resume/act read `payload.to[0]`
  // straight off it, so an authed client (or the agent-native path) could EDIT
  // `to: ["attacker@evil.com"]` and exfiltrate the derived reply to an arbitrary
  // external address. The API is the trust boundary (the SPA-only self-send
  // invariant is not enough). We therefore restrict the editable surface for a
  // recipient-pinned action to {subject, body}: any client-supplied to/cc/bcc is
  // IGNORED and the recipient is taken from the stored server-composed
  // draftPayload. We need the draftPayload to merge over, so read it here (only
  // for the recipient-pinned actions; other action types are untouched). Defense
  // in depth: connector-act-port also resolves the executing mailbox itself.
  let pinnedEditedPayload: unknown = input.editedPayload;
  if (input.decision === 'EDIT' && isRecipientPinnedAction(current.actionType)) {
    let storedDraft: { draftPayload: unknown } | null;
    try {
      storedDraft = await prisma.proposedAction.findFirst({
        where: { id: input.proposedActionId, workspaceId: input.workspaceId },
        select: { draftPayload: true },
      });
    } catch (e) {
      return err({
        code: RUNTIME_ERROR_PROPOSAL_NOT_FOUND,
        message: 'Failed to read the proposal draft for recipient pinning.',
        statusHint: 500,
        details: { error: e instanceof Error ? e.message : String(e) },
      });
    }
    if (!storedDraft) {
      return err({
        code: RUNTIME_ERROR_CROSS_WORKSPACE_DENIED,
        message: 'No such proposal in this workspace.',
        statusHint: 404,
      });
    }
    pinnedEditedPayload = mergeRecipientPinnedEdit(storedDraft.draftPayload, input.editedPayload);
  }

  // APPROVE / EDIT: CAS PENDING -> APPROVED|EDITED, stamping the approver.
  const targetState =
    input.decision === 'EDIT' ? ProposedActionState.EDITED : ProposedActionState.APPROVED;

  // Unchecked variant so the scalar FK `approvedByUserId` is settable in
  // updateMany (the checked variant routes FKs through nested relation writes,
  // which updateMany does not support).
  const data: Prisma.ProposedActionUncheckedUpdateManyInput = {
    state: targetState,
    approvedByUserId: input.userId,
    decidedAt: new Date(),
  };
  if (input.decision === 'EDIT') {
    // fs-3: persist the RECIPIENT-PINNED edited payload, not the raw client input.
    // For a recipient-pinned action this is the {subject, body} edit merged over
    // the server-composed draft (to/cc/bcc taken from the draft, never the client),
    // so the foreign recipient never reaches the durable row OR the act path.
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
      message: 'Failed to record the decision.',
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
      insightId: true,
      draftPayload: true,
      editedPayload: true,
      state: true,
      approvedByUserId: true,
    },
  });
  if (!decided || decided.approvedByUserId === null) {
    return err({
      code: RUNTIME_ERROR_PROPOSAL_NOT_FOUND,
      message: 'Proposal vanished after the decision CAS.',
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

  // LEARN (CON-4): an EDIT that the owner approved is the learning signal. Infer
  // the durable preferences the edit demonstrates (vs the draft we composed) and
  // write them to the brain so the NEXT draft of this type shifts. BEST-EFFORT:
  // this is strictly downstream of the completed send; a learning failure must
  // never fail an already-sent reply. The diff is over DERIVED bodies only (the
  // composed draft vs the owner's edit), no raw provider content (database.md).
  if (input.decision === 'EDIT') {
    await learnFromApprovedEdit(prisma, deps.dispatchLLM, {
      workspaceId: decided.workspaceId,
      insightId: decided.insightId,
      proposedActionId: decided.id,
      decidedByUserId: input.userId,
      actionLedgerEntryId: resumed.data.ledgerEntryId || null,
      draftPayload: decided.draftPayload,
      editedPayload: decided.editedPayload,
    });
  }

  return ok({
    proposedActionId: decided.id,
    state: ProposedActionState.EXECUTED,
    ledgerEntryId: resumed.data.ledgerEntryId || null,
    noop: resumed.data.alreadyExecuted,
  });
}

/** Read a `.body` string off a draft/edited JSON payload, or "" when absent. */
function bodyOf(payload: unknown): string {
  if (payload && typeof payload === 'object' && !Array.isArray(payload)) {
    const body = (payload as Record<string, unknown>)['body'];
    if (typeof body === 'string') return body;
  }
  return '';
}

/**
 * Infer and commit the owner's learned preferences from an approved edit (CON-28).
 * Inference is LLM-driven (inferDraftPreferencesLLM) with the CON-4 deterministic
 * structural diff as the FLOOR, so an LLM hiccup degrades to the proven behavior,
 * never worse. BEST-EFFORT by contract: swallows its own errors so the act path (the
 * send) is never affected by a learning hiccup. No-ops when the diff yields no
 * signals. The diff is over DERIVED bodies only (database.md).
 */
async function learnFromApprovedEdit(
  prisma: PrismaClient,
  dispatchLLM: PreferenceInferenceLLM,
  args: {
    workspaceId: string;
    insightId: string | null;
    proposedActionId: string;
    decidedByUserId: string;
    actionLedgerEntryId: string | null;
    draftPayload: unknown;
    editedPayload: unknown;
  },
): Promise<void> {
  try {
    const baseBody = bodyOf(args.draftPayload);
    const editedBody = bodyOf(args.editedPayload);
    if (!baseBody || !editedBody) return;
    const signals = await inferDraftPreferencesLLM({
      dispatchLLM,
      workspaceId: args.workspaceId,
      proposedActionId: args.proposedActionId,
      baseBody,
      editedBody,
    });
    if (signals.length === 0) return;
    await commitEditLearning(prisma, {
      workspaceId: args.workspaceId,
      insightId: args.insightId,
      proposedActionId: args.proposedActionId,
      decidedByUserId: args.decidedByUserId,
      actionLedgerEntryId: args.actionLedgerEntryId,
      signals,
      baseLength: baseBody.trim().length,
      editedLength: editedBody.trim().length,
    });
  } catch {
    // Best-effort: learning is downstream of the completed send. Never throw.
  }
}

/**
 * An editedPayload is "empty" when it is undefined, null, or an object with no
 * own keys. fs-1: an EDIT with an empty payload would act on null, so we reject
 * it (the transport schema also 400s this; this is the defense-in-depth guard
 * for direct callers).
 */
function isEmptyPayload(payload: unknown): boolean {
  if (payload === undefined || payload === null) return true;
  if (typeof payload === 'object' && Object.keys(payload as object).length === 0) return true;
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
        path: i.path.join('.'),
        message: i.message,
      })),
    },
  };
}

/**
 * fs-3: the action types whose send recipient is server-composed (the owner's
 * OWN mailbox) and therefore NEVER client-editable. For these the EDIT editable
 * surface is restricted to {subject, body}; to/cc/bcc are re-pinned from the
 * stored draftPayload. `draft_and_send_email` is the only self-send action in
 * MVP-0; if a future action also self-sends, add it here (or generalize to "any
 * action whose recipient is server-resolved"). Other action types are untouched.
 */
function isRecipientPinnedAction(actionType: string): boolean {
  return actionType === 'draft_and_send_email';
}

/**
 * fs-3: merge ONLY the client-editable fields (subject, body) of a
 * recipient-pinned edit over the server-composed draft. The recipient fields
 * (to, cc, bcc) are ALWAYS taken from the draft, never the client, so a foreign
 * `to` in the client edit is ignored. All other draft fields are preserved.
 */
function mergeRecipientPinnedEdit(
  draftPayload: unknown,
  editedPayload: unknown,
): Record<string, unknown> {
  const EDITABLE_FIELDS = ['subject', 'body'] as const;
  const draft =
    draftPayload && typeof draftPayload === 'object'
      ? (draftPayload as Record<string, unknown>)
      : {};
  const edit =
    editedPayload && typeof editedPayload === 'object'
      ? (editedPayload as Record<string, unknown>)
      : {};
  // Start from the server-composed draft (carries the pinned to/cc/bcc), then
  // overlay only the allowlisted editable fields the client supplied.
  const merged: Record<string, unknown> = { ...draft };
  for (const field of EDITABLE_FIELDS) {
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
      message: 'Failed to record the rejection.',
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
      message: 'No such proposal.',
      statusHint: 404,
    });
  }
  if (row.state === ProposedActionState.REJECTED) {
    return err({
      code: RUNTIME_ERROR_APPROVAL_REJECTED,
      message: 'Proposal was already rejected.',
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
