// Per-connection single-flight claim (M3). Lifted-adapted from the predecessor dispatcher claimRun CAS,
// re-keyed from per-Worker to per-CONNECTION (the sync unit is a connection).
//
// CHOICE (claim-row CAS vs pg-boss concurrency key): we use a ConnectionSyncClaim row CAS. It is the
// closer port of claimRun, gives an explicit lease/fencing row, and carries the backfillCursor
// watermark naturally (so a crash resumes mid-backfill). The pg-boss singleton key is more durable
// but couples single-flight to the engine and has no place for the backfill watermark. The risk with
// the CAS row is forgetting fencing (a stale-lease replica double-runs): we mitigate with a
// replicaId-fenced release (WHERE replicaId = self) + a boot-time stale-lease release.
//
// MECHANICS: a single atomic UPDATE with a CAS predicate (claimedAt IS NULL OR leaseExpiresAt <
// now()) returning the updated count. Exactly one concurrent caller's UPDATE matches; the loser's
// affected-row count is 0 and it gets CONNECTION_BUSY. Raw SQL is used for the atomic predicate; the
// $extends backstop does NOT intercept raw SQL, so every statement hand-scopes "workspaceId".
//
// PRIVACY: the claim row holds only orchestration state (phase, lease times, an opaque cursor, an
// opaque replicaId). No body / subject / address, ever.

import { ok, err, type AppResult } from "@connectai/result";
import type { PrismaClient, Prisma } from "@connectai/database";
import { runWithWorkspace } from "@connectai/database";

// The raw-UPDATE writers below run their $executeRaw on either the base client or a `$transaction`
// interactive-tx client (so the watermark write can be atomic with the coverage write, FIX-7). Both
// expose $executeRaw with identical tagged-template semantics; the raw statement hand-scopes
// "workspaceId" regardless (the $extends backstop does not cover raw SQL, on either client).
type RawCapableClient = Pick<PrismaClient, "$executeRaw"> | Prisma.TransactionClient;

export const CONNECTION_BUSY = "CONNECTION_BUSY";

// Default lease: long enough to cover a slow cold-start / backfill page on local Ollama, short
// enough that a crashed replica's claim is reclaimable within a tick or two. Tunable via env.
export const SYNC_LEASE_MS_DEFAULT = 15 * 60 * 1000; // 15 minutes

export function syncLeaseMs(): number {
  const raw = process.env["COBRAIN_SYNC_LEASE_MS"];
  const n = raw ? Number(raw) : NaN;
  return Number.isFinite(n) && n > 0 ? Math.floor(n) : SYNC_LEASE_MS_DEFAULT;
}

// Ensure a ConnectionSyncClaim row exists for the connection (so the CAS UPDATE has a row to match).
// Idempotent: a second caller's create collides on connectionId @unique and is swallowed.
async function ensureClaimRow(args: {
  prisma: PrismaClient;
  workspaceId: string;
  connectionId: string;
  phase: string;
}): Promise<void> {
  await runWithWorkspace(args.workspaceId, async () => {
    const existing = await args.prisma.connectionSyncClaim.findFirst({
      where: { connectionId: args.connectionId, workspaceId: args.workspaceId },
      select: { id: true },
    });
    if (existing) return;
    try {
      await args.prisma.connectionSyncClaim.create({
        data: {
          connectionId: args.connectionId,
          workspaceId: args.workspaceId,
          phase: args.phase,
        },
      });
    } catch {
      // A concurrent create won the connectionId @unique race; that is fine, the row now exists.
    }
  });
}

// Attempt to claim the connection. Returns ok(true) when this replica won the single-flight, or
// CONNECTION_BUSY when another holds a live lease. Raw SQL CAS hand-scopes "workspaceId".
export async function claimConnection(args: {
  prisma: PrismaClient;
  workspaceId: string;
  connectionId: string;
  phase: string;
  replicaId: string;
  now?: Date;
  leaseMs?: number;
}): Promise<AppResult<true>> {
  await ensureClaimRow(args);

  const now = args.now ?? new Date();
  const leaseExpiresAt = new Date(now.getTime() + (args.leaseMs ?? syncLeaseMs()));

  // CAS: claim only if free (never claimed) or the prior lease expired. The (connectionId,
  // workspaceId) predicate hand-scopes the tenant (the $extends does not cover raw SQL). Exactly one
  // concurrent UPDATE matches; the loser's count is 0.
  const rows = await args.prisma.$executeRaw`
    UPDATE "ConnectionSyncClaim"
    SET "claimedAt" = ${now},
        "leaseExpiresAt" = ${leaseExpiresAt},
        "replicaId" = ${args.replicaId},
        "phase" = ${args.phase},
        "updatedAt" = ${now}
    WHERE "connectionId" = ${args.connectionId}
      AND "workspaceId" = ${args.workspaceId}
      AND ("claimedAt" IS NULL OR "leaseExpiresAt" < ${now})
  `;

  if (rows === 0) {
    return err({
      code: CONNECTION_BUSY,
      message: `connection ${args.connectionId} is already being synced`,
      statusHint: 409,
    });
  }
  return ok(true);
}

// Release a claim this replica holds. Fenced (WHERE replicaId = self) so a stale-lease replica's
// late release never clobbers a fresh re-claim by another replica. Hand-scopes "workspaceId".
export async function releaseConnection(args: {
  prisma: PrismaClient;
  workspaceId: string;
  connectionId: string;
  replicaId: string;
  now?: Date;
}): Promise<void> {
  const now = args.now ?? new Date();
  await args.prisma.$executeRaw`
    UPDATE "ConnectionSyncClaim"
    SET "claimedAt" = NULL,
        "leaseExpiresAt" = NULL,
        "replicaId" = NULL,
        "updatedAt" = ${now}
    WHERE "connectionId" = ${args.connectionId}
      AND "workspaceId" = ${args.workspaceId}
      AND "replicaId" = ${args.replicaId}
  `;
}

// Persist the backfill watermark on the claim row (resumable backfill). Hand-scopes "workspaceId".
// `prisma` may be the base client or a `$transaction` interactive-tx client (RawCapableClient): on
// the tx client this raw UPDATE joins the caller's transaction (atomic with the coverage write).
export async function saveBackfillCursor(args: {
  prisma: RawCapableClient;
  workspaceId: string;
  connectionId: string;
  backfillCursor: string | null;
  now?: Date;
}): Promise<void> {
  const now = args.now ?? new Date();
  await args.prisma.$executeRaw`
    UPDATE "ConnectionSyncClaim"
    SET "backfillCursor" = ${args.backfillCursor},
        "updatedAt" = ${now}
    WHERE "connectionId" = ${args.connectionId}
      AND "workspaceId" = ${args.workspaceId}
  `;
}

// Read the backfill watermark (for crash-resume). Hand-scopes "workspaceId".
export async function loadBackfillCursor(args: {
  prisma: PrismaClient;
  workspaceId: string;
  connectionId: string;
}): Promise<string | null> {
  const row = await runWithWorkspace(args.workspaceId, () =>
    args.prisma.connectionSyncClaim.findFirst({
      where: { connectionId: args.connectionId, workspaceId: args.workspaceId },
      select: { backfillCursor: true },
    }),
  );
  return row?.backfillCursor ?? null;
}

// Boot-time recovery: release every stale lease (leaseExpiresAt < now) so a replica that crashed
// mid-sync does not leave a connection permanently claimed. Global (no workspace scope): the sweep
// is a system operation hand-scoped only by the time predicate, run at boot before scheduling.
export async function releaseStaleLeases(args: {
  prisma: PrismaClient;
  now?: Date;
}): Promise<number> {
  const now = args.now ?? new Date();
  // INVARIANT (LOAD-BEARING, FIX-8): the `leaseExpiresAt < now()` time predicate is the ONLY thing
  // confining this deliberately cross-workspace boot-recovery UPDATE to genuinely DEAD leases.
  // Broadening this WHERE (dropping the time bound, or widening it) would turn this into a
  // cross-tenant write vector that clobbers LIVE leases held by other workspaces' replicas. Do not
  // relax the time predicate. A non-expired lease (any workspace) MUST survive a boot recovery.
  const rows = await args.prisma.$executeRaw`
    UPDATE "ConnectionSyncClaim"
    SET "claimedAt" = NULL,
        "leaseExpiresAt" = NULL,
        "replicaId" = NULL,
        "updatedAt" = ${now}
    WHERE "leaseExpiresAt" IS NOT NULL
      AND "leaseExpiresAt" < ${now}
  `;
  return rows;
}
