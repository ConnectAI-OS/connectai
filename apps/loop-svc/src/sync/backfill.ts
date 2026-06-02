// Backfill (M3; ADR-7 phase 2; INGESTION section 5 cost controls; TR-4). The async, budget-throttled
// expansion of coverage behind the cold-start recent window. Pages BACKWARD through accessible
// history one bounded page at a time:
//   1. check Workspace.dailySynthesisBudget BEFORE the page (the F3 budget gate). Exhausted -> DEFER
//      (signal re-enqueue with delay), never overspend, never error.
//   2. run ONE BACKFILL page (syncConnectionCore with phase=BACKFILL), bounded by the page size.
//   3. advance the backfill watermark to the earliest synthesized episode (persisted on
//      ConnectionSyncClaim.backfillCursor) so a crash resumes mid-backfill, not from scratch.
//   4. when a page synthesizes nothing new (no older threads remain), COMPLETE: flip every
//      synthesized Episode to BACKFILLED and set coverageWindowStart to the earliest episode.
//
// PRIVACY: backfill drives M1's derive (no new durable writer). The watermark is an ISO date string.
//
// CHOKEPOINT: the budget gate reads only the workspace's integer budget columns via
// @cobrain/inference checkWorkspaceBudget; no direct SDK import.

import { type AppResult } from "@cobrain/result";
import type { PrismaClient } from "@cobrain/database";
import { checkWorkspaceBudget } from "@cobrain/inference";
import {
  syncConnectionCore,
  type SyncConnectionEffects,
} from "./sync-connection.js";
import { saveBackfillCursor, loadBackfillCursor } from "./claim.js";

export type BackfillStatus = "ADVANCED" | "DEFERRED" | "COMPLETE";

export interface BackfillPageResult {
  status: BackfillStatus;
  // Episodes synthesized this page (0 on a deferred or completed page).
  episodesWritten: number;
  // The watermark after this page (the earliest synthesized episode), persisted for resume.
  backfillCursor: string | null;
}

// Run ONE backfill page for a connection. The caller (the pg-boss handler) loops by re-enqueuing
// while status === 'ADVANCED', re-enqueues with a delay on 'DEFERRED', and stops on 'COMPLETE'. The
// effects bundle is the SAME live wiring the scheduled tick uses (windowed read + M1 sinks + repo).
export async function runBackfillPage(args: {
  prisma: PrismaClient;
  workspaceId: string;
  connectionId: string;
  effects: SyncConnectionEffects;
  onWarn?: (message: string) => void;
}): Promise<AppResult<BackfillPageResult>> {
  const onWarn = args.onWarn ?? (() => {});

  // 1. Budget gate BEFORE the page (no overspend). dailySynthesisBudget gates the synthesis +
  //    embed cost of a backfill page. Exhausted -> DEFER (re-enqueue), never error.
  const budget = await checkWorkspaceBudget(args.workspaceId, "synthesis");
  if (!budget.ok) {
    onWarn(
      `backfill deferred for connection ${args.connectionId}: budget gate ${budget.error.code}`,
    );
    const cursor = await loadBackfillCursor({
      prisma: args.prisma,
      workspaceId: args.workspaceId,
      connectionId: args.connectionId,
    });
    return { ok: true, data: { status: "DEFERRED", episodesWritten: 0, backfillCursor: cursor } };
  }

  // 2. Run one BACKFILL page (pages backward from the current coverageWindowStart watermark).
  const result = await syncConnectionCore(
    { workspaceId: args.workspaceId, connectionId: args.connectionId, phase: "BACKFILL" },
    args.effects,
  );
  if (!result.ok) return result;

  const episodesWritten = result.data.ingest.episodesWritten;

  // 3 + 4. A page that synthesized NOTHING new means no older threads remain in the page window:
  //        backfill is COMPLETE. Flip coverage to BACKFILLED + set coverageWindowStart to the
  //        earliest synthesized episode. Otherwise ADVANCE the watermark to the earliest episode so
  //        the next page reads strictly older threads (and a crash resumes from here).
  const earliest = await args.effects.repo.earliestEpisodeOccurredAt({
    workspaceId: args.workspaceId,
    connectionId: args.connectionId,
  });

  if (episodesWritten === 0) {
    await args.effects.repo.markEpisodesBackfilled({
      workspaceId: args.workspaceId,
      connectionId: args.connectionId,
    });
    if (earliest) {
      await args.effects.repo.saveSyncResult({
        workspaceId: args.workspaceId,
        connectionId: args.connectionId,
        cursor: result.data.cursor,
        lastSyncAt: result.data.lastSyncAt,
        coverageWindowStart: earliest,
      });
    }
    await saveBackfillCursor({
      prisma: args.prisma,
      workspaceId: args.workspaceId,
      connectionId: args.connectionId,
      backfillCursor: null,
    });
    return { ok: true, data: { status: "COMPLETE", episodesWritten: 0, backfillCursor: null } };
  }

  // Advance: the page's coverage now extends back to the earliest synthesized episode. Persist it as
  // BOTH the coverage start (so the next page's BACKFILL window reads strictly older threads) and the
  // resumable watermark on the claim row.
  const watermark = earliest ? earliest.toISOString() : null;
  if (earliest) {
    await args.effects.repo.saveSyncResult({
      workspaceId: args.workspaceId,
      connectionId: args.connectionId,
      cursor: result.data.cursor,
      lastSyncAt: result.data.lastSyncAt,
      coverageWindowStart: earliest,
    });
  }
  await saveBackfillCursor({
    prisma: args.prisma,
    workspaceId: args.workspaceId,
    connectionId: args.connectionId,
    backfillCursor: watermark,
  });

  return { ok: true, data: { status: "ADVANCED", episodesWritten, backfillCursor: watermark } };
}
