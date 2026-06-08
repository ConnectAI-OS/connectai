// sweepExpiredProposals (F7). Ported from predecessor's cron-sweep-expired-reviews:
// the TTL expiry sweep over ProposedAction.
//
// Two-replica safety: an outer prisma.$transaction +
// pg_try_advisory_xact_lock(hashtext('cobrain-sweep-expired-proposals')). Only
// one replica acquires the lock; the other no-ops. The xact lock auto-releases
// on commit.
//
// MVP terminal state: REJECTED (semantically "owner did not approve in time";
// zero schema change, F7 spec Adaptation (a)). The cutoff is DERIVED from
// `createdAt < now - APPROVAL_TTL_MS` (no `expiresAt` column adopted for MVP).
//
// Per-row CAS on (id, state=PENDING): an operator decision arriving between the
// find and the flip WINS (the CAS sees the row already moved -> count===0 ->
// skip). Operator intent wins over the sweep. Expired proposals never execute
// (no act, no ledger row; the flip is the only write).

import {
  type PrismaClient,
  ProposedActionState,
} from "@connectai/database";
import {
  APPROVAL_TTL_MS,
  SWEEP_EXPIRED_LOCK_KEY,
  SWEEP_BATCH_SIZE,
} from "./constants.js";

export interface SweepExpiredResult {
  readonly ranTick: boolean;
  readonly proposalsExpired: number;
}

/**
 * Flip PENDING proposals past their TTL to REJECTED via per-row CAS, under a
 * try-advisory lock for two-replica safety. `now` is injectable for tests.
 */
export async function sweepExpiredProposals(
  prisma: PrismaClient,
  now: Date = new Date(),
): Promise<SweepExpiredResult> {
  return prisma.$transaction(async (tx) => {
    const lockRows = await tx.$queryRaw<Array<{ acquired: boolean }>>`
      SELECT pg_try_advisory_xact_lock(hashtext(${SWEEP_EXPIRED_LOCK_KEY})) AS acquired
    `;
    const acquired = lockRows[0]?.acquired === true;
    if (!acquired) {
      return { ranTick: false, proposalsExpired: 0 };
    }

    const cutoff = new Date(now.getTime() - APPROVAL_TTL_MS);
    const expired = await tx.proposedAction.findMany({
      where: {
        state: ProposedActionState.PENDING,
        createdAt: { lt: cutoff },
      },
      select: { id: true },
      take: SWEEP_BATCH_SIZE,
    });

    let proposalsExpired = 0;
    for (const row of expired) {
      // CAS on (id, state=PENDING): an operator approve/reject between findMany
      // and updateMany loses to the operator's decision.
      const flipped = await tx.proposedAction.updateMany({
        where: { id: row.id, state: ProposedActionState.PENDING },
        data: { state: ProposedActionState.REJECTED, decidedAt: now },
      });
      if (flipped.count > 0) proposalsExpired += 1;
    }

    return { ranTick: true, proposalsExpired };
  });
}
