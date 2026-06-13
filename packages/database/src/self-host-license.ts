// CON-34 PR2: read/write of the single deployment-scoped SelfHostLicense row
// (design §7/§8). This package is the I/O layer ONLY; the verify + state-machine
// core (PASETO verify, ACTIVE/GRACE/DEGRADED evaluation) is the pure, network-free
// @connectai/license package consumed by apps/api. Keeping the dependency one-way
// (database knows nothing about @connectai/license) preserves the air-gap "the
// verify core touches no I/O" guarantee and keeps this a leaf module.
//
// The contract is "at most one active row": importSelfHostLicense transactionally
// REPLACES the prior row, so the active license is simply the single row (or none
// on a fresh box -> the caller treats absent as UNLICENSED). rawToken is the
// verified PASETO token, persisted because the license is control-plane metadata
// the operator may read, not a secret (design §2).
//
// clockHighWaterMark is the monotonic max(observed now) for the clock-rollback
// mitigation (design §0/§4). It is carried FORWARD across imports and only ever
// advances, so rolling the local clock back cannot un-expire a license. Best
// effort, not a guarantee against a DB-level operator (acceptable per design §0).
//
// No em dashes (CLAUDE.md).

import type { PrismaClient, Prisma, SelfHostLicense } from "./generated/prisma/index.js";

export type { SelfHostLicense };

/**
 * The projected claim fields plus the whole decoded claim set, as the caller
 * (apps/api, after a successful @connectai/license verify) hands them in. The
 * column projection drives display/query; `claims` keeps the full set for the
 * state evaluator. Times are real Dates (parsed from the ISO claim strings).
 */
export interface ImportSelfHostLicenseInput {
  /** The verified PASETO v4.public token (control-plane metadata, not a secret). */
  rawToken: string;
  /** claims.lic */
  licenseId: string;
  /** claims.tier (a LicenseTier string; the enum is owned by @connectai/license). */
  tier: string;
  /** claims.iat */
  issuedAt: Date;
  /** claims.nbf (optional). */
  notBefore: Date | null;
  /** claims.exp */
  expiresAt: Date;
  /** claims.grace_days, with the @connectai/license default already applied if absent. */
  graceDays: number;
  /** The full decoded claim set (limits / features / heartbeat / hard_stop). */
  claims: Prisma.InputJsonValue;
  /** Wall-clock at import, epoch millis. Seeds / advances the high-water-mark. */
  nowMs: number;
}

/**
 * The single active license row, or null on a fresh / purged instance.
 *
 * Ordered by importedAt DESC defensively: importSelfHostLicense guarantees at most
 * one row, but ordering means a (theoretical) double-write still resolves to the
 * newest rather than an arbitrary row.
 */
export async function getActiveSelfHostLicense(
  prisma: PrismaClient,
): Promise<SelfHostLicense | null> {
  return prisma.selfHostLicense.findFirst({
    orderBy: { importedAt: "desc" },
  });
}

/**
 * Import a verified license, REPLACING any prior row (at most one active row).
 *
 * Runs in a transaction: read the prior row (for the high-water-mark carry
 * forward), delete every existing row, then insert the new one. The new row's
 * clockHighWaterMark is max(priorHighWaterMark, nowMs) so a fresh import can never
 * LOWER the monotonic mark (the rollback mitigation survives re-import).
 */
export async function importSelfHostLicense(
  prisma: PrismaClient,
  input: ImportSelfHostLicenseInput,
): Promise<SelfHostLicense> {
  return prisma.$transaction(async (tx) => {
    const prior = await tx.selfHostLicense.findFirst({
      orderBy: { importedAt: "desc" },
      select: { clockHighWaterMark: true },
    });
    const priorHwmMs = prior ? prior.clockHighWaterMark.getTime() : input.nowMs;
    const highWaterMark = new Date(Math.max(priorHwmMs, input.nowMs));

    // "At most one active row": clear the prior row(s) before inserting the new one.
    await tx.selfHostLicense.deleteMany({});

    return tx.selfHostLicense.create({
      data: {
        rawToken: input.rawToken,
        licenseId: input.licenseId,
        tier: input.tier,
        issuedAt: input.issuedAt,
        notBefore: input.notBefore,
        expiresAt: input.expiresAt,
        graceDays: input.graceDays,
        claims: input.claims,
        clockHighWaterMark: highWaterMark,
      },
    });
  });
}

/**
 * Advance the monotonic clock high-water-mark to max(current, nowMs) and return
 * the effective mark. Called on every state evaluation so the largest wall-clock
 * the instance has ever seen is persisted; expiry is then evaluated against
 * max(now, highWaterMark) (the clock-rollback mitigation, design §4).
 *
 * A no-op when nowMs does not exceed the stored mark (the common steady-state
 * read), so a normal evaluation does not write on every call.
 */
export async function advanceClockHighWaterMark(
  prisma: PrismaClient,
  id: string,
  nowMs: number,
): Promise<Date> {
  return prisma.$transaction(async (tx) => {
    const row = await tx.selfHostLicense.findUnique({
      where: { id },
      select: { clockHighWaterMark: true },
    });
    // Row gone (purged mid-flight): nothing to advance; report the observed now.
    if (!row) return new Date(nowMs);

    if (nowMs <= row.clockHighWaterMark.getTime()) return row.clockHighWaterMark;

    const next = new Date(nowMs);
    await tx.selfHostLicense.update({
      where: { id },
      data: { clockHighWaterMark: next },
    });
    return next;
  });
}
