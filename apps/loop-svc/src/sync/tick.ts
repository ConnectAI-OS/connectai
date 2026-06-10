// Sync tick (M3). Lifted-adapted from the Stafr cron-tick runCronTick: the advisory-lock-guarded
// due-connection scan. Re-keyed: the lock string is 'sync-tick' and the scan selects CONNECTIONS due
// for re-sync (not workers).
//
// TWO-REPLICA SAFETY: a pg_try_advisory_xact_lock(hashtext('sync-tick')) inside a transaction (auto-
// released on commit) serializes the due-connection scan across replicas, so two ticks never enqueue
// the same connection twice in one window. The per-connection claim CAS is the belt for the rare
// race where the lock is bypassed. The enqueue of sync.connection jobs happens OUTSIDE the lock (the
// caller does it from the returned due list), so a slow enqueue never holds the advisory lock.
//
// SCHEDULABILITY: only READY connections are scanned. An ACTION_REQUIRED connection (expired/failed
// auth) is NOT re-synced (its data is flagged stale via coverage/freshness; reconnection is M6). A
// connection is "due" when lastSyncAt is null (never synced) or older than the cadence.
//
// PRIVACY: the scan reads only Connection metadata (id, workspaceId, lastSyncAt, status). No bodies.

import type { PrismaClient } from "@connectai/database";
import type { SyncPhase } from "./phases.js";

export const SYNC_TICK_LOCK_KEY = "sync-tick";

// Default re-sync cadence: a connection is due when it has not synced within this window. Tunable;
// matches the pg-boss sync.tick cron default (every 15 minutes).
export const SYNC_CADENCE_MS_DEFAULT = 15 * 60 * 1000;

export function syncCadenceMs(): number {
  const raw = process.env["COBRAIN_SYNC_CADENCE_MS"];
  const n = raw ? Number(raw) : NaN;
  return Number.isFinite(n) && n > 0 ? Math.floor(n) : SYNC_CADENCE_MS_DEFAULT;
}

export interface DueConnection {
  connectionId: string;
  workspaceId: string;
  phase: Extract<SyncPhase, "COLD_START_RECENT" | "INCREMENTAL">;
}

export interface SyncTickResult {
  // False when another replica held the advisory lock (this replica did not run the scan).
  ranTick: boolean;
  // The connections due for sync work this tick (enqueued OUTSIDE the lock by the caller). A
  // never-synced READY connection must cold-start so it gets the phase-1 recent ingest plus backfill.
  due: DueConnection[];
}

// Run one due-connection scan under the advisory lock. Returns the due connections; the caller
// enqueues a sync.connection per connection OUTSIDE the lock. The lock is taken + released by the
// transaction (commit auto-releases the xact-scoped advisory lock).
export async function runSyncTick(args: {
  prisma: PrismaClient;
  now?: Date;
  cadenceMs?: number;
}): Promise<SyncTickResult> {
  const now = args.now ?? new Date();
  const cadenceMs = args.cadenceMs ?? syncCadenceMs();
  const dueBefore = new Date(now.getTime() - cadenceMs);

  return args.prisma.$transaction(async (tx) => {
    const lockRows = await tx.$queryRaw<Array<{ acquired: boolean }>>`
      SELECT pg_try_advisory_xact_lock(hashtext(${SYNC_TICK_LOCK_KEY})) AS acquired
    `;
    const acquired = lockRows[0]?.acquired === true;
    if (!acquired) {
      return { ranTick: false, due: [] };
    }

    // Select READY connections due for re-sync: never synced, or last synced before the cadence
    // window. This is a global system scan (across workspaces), so it runs WITHOUT an ALS context
    // (no runWithWorkspace) and reads only non-sensitive Connection metadata. Each enqueued job then
    // runs inside runWithWorkspace for its own workspace.
    const connections = await tx.connection.findMany({
      where: {
        status: "READY",
        OR: [{ lastSyncAt: null }, { lastSyncAt: { lt: dueBefore } }],
      },
      select: { id: true, workspaceId: true, lastSyncAt: true },
      orderBy: { lastSyncAt: { sort: "asc", nulls: "first" } },
    });

    return {
      ranTick: true,
      due: connections.map((c) => ({
        connectionId: c.id,
        workspaceId: c.workspaceId,
        phase: c.lastSyncAt === null ? "COLD_START_RECENT" : "INCREMENTAL",
      })),
    };
  });
}
