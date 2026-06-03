// EpisodeRaw hard-TTL sweep (M3; privacy section 2; ERD section 4.7). The synthesize-and-discard
// lifecycle's LEVEL-2 safety net. Level 1 (M1) is the per-episode immediate drop (withEpisodeRawBuffer
// DELETEs the row right after synthesis). Level 2 (here) is a scheduled hard-TTL sweep that deletes
// ANY EpisodeRaw past ttlExpiresAt, the backstop for a crash between synthesize and delete.
//
// NO raw row may outlive its ttlExpiresAt: after a sweep, SELECT count(*) FROM "EpisodeRaw" WHERE
// "ttlExpiresAt" < now() is 0. The privacy assertion proves it.
//
// IMPLEMENTATION: per-workspace runWithWorkspace + prisma.episodeRaw.deleteMany (PREFERRED, so the
// $extends tenancy backstop covers the sweep). We first enumerate the distinct workspaceIds that have
// an expired raw row (a global system read, no ALS context), then delete per workspace inside its
// context. Using deleteMany with a workspace-scoped where keeps the backstop satisfied (a raw
// $executeRaw would bypass the backstop and would need a hand-scoped workspaceId; we avoid it).
//
// BOUNDED (FIX-6): the Level-2 sweep exists precisely for the DEGRADED case where the immediate drop
// is broken and the backlog is large. A single unbounded deleteMany over the whole expired set would
// build one giant statement / long transaction. Instead we delete in capped pages (loop deleteMany
// with a bounded `take`-equivalent id batch) per workspace until countExpiredEpisodeRaw reaches 0.
//
// ALERT: if the sweep ever deletes a row that ALREADY had synthesizedAt set (the immediate drop
// failed to run after synthesis), it logs a non-zero alert count: the M1 drop is failing.

import type { PrismaClient } from "@connectai/database";
import { runWithWorkspace } from "@connectai/database";

export interface RawSweepResult {
  // Total expired EpisodeRaw rows deleted this sweep.
  deleted: number;
  // Of those, how many had synthesizedAt set (lingered past the immediate drop) -> alert if > 0.
  alertSynthesizedLingered: number;
  // Workspaces touched.
  workspacesSwept: number;
}

// The capped page size for a single deleteMany in the Level-2 sweep loop. Bounds each delete
// statement / transaction even when the degraded backlog is large. Tunable via env.
export const RAW_SWEEP_BATCH_SIZE_DEFAULT = 500;

export function rawSweepBatchSize(): number {
  const raw = process.env["COBRAIN_RAW_SWEEP_BATCH_SIZE"];
  const n = raw ? Number(raw) : NaN;
  return Number.isFinite(n) && n > 0 ? Math.floor(n) : RAW_SWEEP_BATCH_SIZE_DEFAULT;
}

export async function sweepExpiredEpisodeRaw(args: {
  prisma: PrismaClient;
  now?: Date;
  onAlert?: (message: string) => void;
  batchSize?: number;
}): Promise<RawSweepResult> {
  const now = args.now ?? new Date();
  const onAlert = args.onAlert ?? (() => {});
  const batchSize = args.batchSize ?? rawSweepBatchSize();

  // 1. Enumerate the workspaces with an expired raw row + count the already-synthesized lingerers (the
  //    degraded-drop alert). A global system read (no ALS context, so exempt from the backstop),
  //    selecting only the non-sensitive workspaceId + synthesizedAt.
  const expired = await args.prisma.episodeRaw.findMany({
    where: { ttlExpiresAt: { lt: now } },
    select: { workspaceId: true, synthesizedAt: true },
  });
  if (expired.length === 0) {
    return { deleted: 0, alertSynthesizedLingered: 0, workspacesSwept: 0 };
  }

  const workspaceIds = [...new Set(expired.map((r) => r.workspaceId))];
  const alertSynthesizedLingered = expired.filter((r) => r.synthesizedAt !== null).length;
  if (alertSynthesizedLingered > 0) {
    onAlert(
      `EpisodeRaw TTL sweep deleted ${alertSynthesizedLingered} row(s) that were ALREADY synthesized but lingered past TTL. ` +
        `The per-episode immediate drop (M1 withEpisodeRawBuffer) is failing.`,
    );
  }

  // 2. Delete per workspace inside runWithWorkspace, in BOUNDED batches (FIX-6): select up to
  //    batchSize expired ids, deleteMany those ids, repeat until no expired row remains for the
  //    workspace. The workspace-scoped queries keep the $extends backstop satisfied (a bare global
  //    delete is denied under a context; this is the preferred path over a hand-scoped raw
  //    $executeRaw). A bounded loop keeps each statement / transaction small in the degraded case.
  let deleted = 0;
  for (const workspaceId of workspaceIds) {
    await runWithWorkspace(workspaceId, async () => {
      for (;;) {
        const page = await args.prisma.episodeRaw.findMany({
          where: { workspaceId, ttlExpiresAt: { lt: now } },
          select: { id: true },
          take: batchSize,
        });
        if (page.length === 0) break;
        const result = await args.prisma.episodeRaw.deleteMany({
          where: { workspaceId, id: { in: page.map((r) => r.id) } },
        });
        deleted += result.count;
        // Guard against a pathological no-progress loop (deleteMany matched nothing this page).
        if (result.count === 0) break;
      }
    });
  }

  return { deleted, alertSynthesizedLingered, workspacesSwept: workspaceIds.length };
}

// Assert the hard-TTL invariant: NO EpisodeRaw row outlives its ttlExpiresAt. Returns the lingering
// count (0 when clean). The privacy proof calls this after a sweep.
export async function countExpiredEpisodeRaw(args: {
  prisma: PrismaClient;
  now?: Date;
}): Promise<number> {
  const now = args.now ?? new Date();
  return args.prisma.episodeRaw.count({ where: { ttlExpiresAt: { lt: now } } });
}
