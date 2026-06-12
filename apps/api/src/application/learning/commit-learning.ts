// commitEditLearning (CON-4, MVP-1): the durable WRITE of the learning loop.
//
// When the owner EDITS a drafted reply and approves it, this records two durable
// things, in one short transaction:
//   1. a LearningSignal row (the audit of the decision + the inferred signals), and
//   2. one durable PREFERENCE BrainFact per inferred signal, superseding the prior
//      value for that preference key (the brain write that personalizes the NEXT
//      draft).
//
// SUPERSESSION: preferences are keyed by a stable factKey "draft_pref:email_reply:
// <key>". Re-learning the SAME preference value is an idempotent no-op; a CHANGED
// value (e.g. a new signature) CLOSES the prior open interval (validTo/expiredAt =
// now, supersedesId chain) and inserts the new one, preserving the invariant of at
// most one OPEN interval per (workspaceId, factKey). Out-of-order backfill /
// interval-splitting (ED-9) is not relevant here: edit-derived preferences always
// arrive newest-first.
//
// STATUS: edit-derived preferences are written APPROVED. The edit IS the owner's
// explicit, demonstrated behavior (they rewrote and approved the send), so the
// next draft shifts immediately, matching the CON-4 success test. This is distinct
// from MINED preferences (ED-10, a different source), which stay PROPOSED until the
// owner confirms them.
//
// PRIVACY (database.md, BINDING): writes only derived text. The BrainFact.statement
// is a derived preference sentence; the optional signature value is the owner's OWN
// authored sign-off (a derived identity label, allowed, section 2 carve-out). The
// breadcrumb records edit-learning provenance (the proposed action / insight ids),
// not a raw provider body. The LearningSignal.editDiff stores the structured
// signals + lengths, NOT the full bodies.

import {
  type PrismaClient,
  BrainFactKind,
  BrainStatus,
  LearningDecision,
} from '@connectai/database';
import { DRAFT_PREF_FACTKEY_PREFIX, signatureValueFromBreadcrumb } from './read-preferences.js';
import type { DraftPreferenceSignal } from './infer-preferences.js';

export interface CommitEditLearningInput {
  readonly workspaceId: string;
  readonly insightId: string | null;
  readonly proposedActionId: string;
  readonly decidedByUserId: string;
  readonly actionLedgerEntryId: string | null;
  readonly signals: readonly DraftPreferenceSignal[];
  /** Derived lengths for the audit; the full bodies are NOT persisted. */
  readonly baseLength: number;
  readonly editedLength: number;
}

/** The PREFERENCE confidence for an edit the owner directly demonstrated. */
const EDIT_PREFERENCE_CONFIDENCE = 0.9;

/**
 * Commit the learning from an owner edit. Best-effort by contract: the caller (the
 * approval path) must NOT fail the send if this throws; learning is downstream of
 * the act. Returns the number of preference facts written (new or superseding).
 */
export async function commitEditLearning(
  prisma: PrismaClient,
  input: CommitEditLearningInput,
): Promise<number> {
  if (input.signals.length === 0) return 0;

  const now = new Date();
  let written = 0;

  await prisma.$transaction(async (tx) => {
    // 1. The audit signal. insightId is required by the schema FK; only commit a
    //    LearningSignal when we have one (the draft is always insight-paired in
    //    MVP-1, but guard rather than assume).
    if (input.insightId) {
      await tx.learningSignal.create({
        data: {
          workspaceId: input.workspaceId,
          insightId: input.insightId,
          proposedActionId: input.proposedActionId,
          decidedByUserId: input.decidedByUserId,
          decision: LearningDecision.EDITED,
          editDiff: {
            signals: input.signals.map((s) => ({ key: s.key })),
            baseLength: input.baseLength,
            editedLength: input.editedLength,
          },
          ...(input.actionLedgerEntryId ? { actionLedgerEntryId: input.actionLedgerEntryId } : {}),
        },
      });
    }

    // 2. One PREFERENCE fact per signal, superseding the prior open value.
    for (const signal of input.signals) {
      const factKey = `${DRAFT_PREF_FACTKEY_PREFIX}${signal.key}`;
      const value = signal.value ?? null;

      const existing = await tx.brainFact.findFirst({
        where: {
          workspaceId: input.workspaceId,
          factKey,
          kind: BrainFactKind.PREFERENCE,
          validTo: null,
          expiredAt: null,
        },
        select: { id: true, breadcrumb: true },
      });

      // Idempotent: the same preference value is already the open fact. For boolean
      // preferences (no value) any open fact means "already learned".
      if (existing) {
        const existingValue = signatureValueFromBreadcrumb(existing.breadcrumb);
        if (value === existingValue) continue;
        // Value changed: close the prior open interval. updateMany with an explicit
        // workspaceId predicate (fs-0): a bare update({ where: { id } }) is denied by
        // the SR-2 default-deny tenancy backstop under the active workspace context.
        await tx.brainFact.updateMany({
          where: { id: existing.id, workspaceId: input.workspaceId },
          data: { validTo: now, expiredAt: now },
        });
      }

      await tx.brainFact.create({
        data: {
          workspaceId: input.workspaceId,
          factKey,
          kind: BrainFactKind.PREFERENCE,
          statement: signal.statement,
          confidence: EDIT_PREFERENCE_CONFIDENCE,
          validFrom: now,
          status: BrainStatus.APPROVED,
          breadcrumb: {
            source: 'edit_learning',
            proposedActionId: input.proposedActionId,
            ...(input.insightId ? { insightId: input.insightId } : {}),
            ...(value !== null ? { value } : {}),
          },
          ...(existing ? { supersedesId: existing.id } : {}),
        },
      });
      written += 1;
    }
  });

  return written;
}
