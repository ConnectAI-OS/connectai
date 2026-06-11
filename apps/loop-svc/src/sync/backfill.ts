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
// @connectai/inference checkWorkspaceBudget; no direct SDK import.

import { type AppResult } from "@connectai/result";
import type { PrismaClient } from "@connectai/database";
import { runWithWorkspace } from "@connectai/database";
import { checkWorkspaceBudget } from "@connectai/inference";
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

// FIX-7: write the per-page coverage watermark (coverageWindowStart on the connection) AND the
// resumable backfill watermark (backfillCursor on the claim row) in ONE interactive transaction, so a
// crash between the two writes can never diverge the resumable watermark from the coverage watermark.
// Idempotency already makes a divergence non-harmful, but real atomicity removes the window.
//
// ATOMICITY IS REAL (the prior version was a no-op): under Prisma interactive-transaction semantics
// ONLY operations issued on the client passed INTO the callback (`tx`) join the transaction. We
// therefore thread `tx` into BOTH writers (saveSyncResult({ client: tx }) and
// saveBackfillCursor({ prisma: tx })); neither closes over the outer client any more. The earlier
// callback took no `tx` and both inner writes used the outer client, so they ran OUTSIDE the tx and
// the $transaction wrapper guaranteed nothing.
//
// TENANCY: the whole tx runs inside runWithWorkspace, so the ALS workspace context (which survives
// across the callback's awaits, same async context) is live throughout. The `tx` client is still
// $extends-wrapped, so the tenancy backstop fires on saveSyncResult's updateMany. saveBackfillCursor
// is raw SQL (the backstop never covers raw), so it hand-scopes "workspaceId" in its WHERE on the tx
// client exactly as on the base client. A cross-tenant write stays impossible inside the tx.
async function savePageWatermarks(args: {
  prisma: PrismaClient;
  workspaceId: string;
  connectionId: string;
  repo: SyncConnectionEffects["repo"];
  cursor: Parameters<SyncConnectionEffects["repo"]["saveSyncResult"]>[0]["cursor"];
  lastSyncAt: Date;
  coverageWindowStart: Date;
  backfillCursor: string | null;
}): Promise<void> {
  await runWithWorkspace(args.workspaceId, () =>
    args.prisma.$transaction(async (tx) => {
      await args.repo.saveSyncResult({
        client: tx,
        workspaceId: args.workspaceId,
        connectionId: args.connectionId,
        cursor: args.cursor,
        lastSyncAt: args.lastSyncAt,
        coverageWindowStart: args.coverageWindowStart,
      });
      await saveBackfillCursor({
        prisma: tx,
        workspaceId: args.workspaceId,
        connectionId: args.connectionId,
        backfillCursor: args.backfillCursor,
      });
    }),
  );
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
  const threadsRead = result.data.ingest.threadsRead;
  const recordsSkipped = result.data.ingest.recordsSkipped;
  const embedFailures = result.data.ingest.embedFailures;

  // 3 + 4. COMPLETION keys on threadsRead, NOT episodesWritten (FIX-2 data-integrity). A page where
  //         no older threads remain (threadsRead === 0) is the genuine end of accessible history:
  //         backfill is COMPLETE. A page where threads WERE read but every record transiently FAILED
  //         (threadsRead > 0 && (episodesWritten === 0 || recordsSkipped > 0)) is NOT complete: keying
  //         completion on episodesWritten === 0 there would falsely flip coverage to BACKFILLED, set
  //         coverageWindowStart, and clear backfillCursor, permanently truncating coverage at the
  //         failed page. We instead treat that page as a retryable/deferrable failure: re-enqueue with
  //         a delay (signalled by status DEFERRED), leave backfillCursor and coverage untouched, and
  //         let the idempotent (workspaceId, provider, externalId) upsert re-attempt on the retry.
  const earliest = await args.effects.repo.earliestEpisodeOccurredAt({
    workspaceId: args.workspaceId,
    connectionId: args.connectionId,
  });

  if (threadsRead === 0) {
    // Genuine completion: no older threads remain in the page window.
    await args.effects.repo.markEpisodesBackfilled({
      workspaceId: args.workspaceId,
      connectionId: args.connectionId,
    });
    if (earliest) {
      await savePageWatermarks({
        prisma: args.prisma,
        workspaceId: args.workspaceId,
        connectionId: args.connectionId,
        repo: args.effects.repo,
        cursor: result.data.cursor,
        lastSyncAt: result.data.lastSyncAt,
        coverageWindowStart: earliest,
        backfillCursor: null,
      });
    } else {
      await saveBackfillCursor({
        prisma: args.prisma,
        workspaceId: args.workspaceId,
        connectionId: args.connectionId,
        backfillCursor: null,
      });
    }
    return { ok: true, data: { status: "COMPLETE", episodesWritten: 0, backfillCursor: null } };
  }

  if (episodesWritten === 0 || recordsSkipped > 0 || embedFailures > 0) {
    // Threads remained but the page made no durable forward progress (all records failed/were
    // skipped), OR episodes wrote but their embeds FAILED (FIX-9 self-healing: the chunks are missing,
    // so advancing coverage past these chunkless episodes would permanently truncate the retrievable
    // backfill at the failed page). Do NOT complete and do NOT touch backfillCursor or coverage:
    // re-enqueue with a delay (DEFERRED) so the next attempt re-reads the SAME page and the idempotent
    // upsert re-attempts the records (and re-embeds them once the gateway recovers). Read back the
    // current resumable watermark for the caller.
    onWarn(
      `backfill page deferred for connection ${args.connectionId}: ` +
        `threadsRead=${threadsRead} episodesWritten=${episodesWritten} recordsSkipped=${recordsSkipped} ` +
        `embedFailures=${embedFailures} (no durable forward progress; holding watermark + coverage for retry)`,
    );
    const cursor = await loadBackfillCursor({
      prisma: args.prisma,
      workspaceId: args.workspaceId,
      connectionId: args.connectionId,
    });
    return { ok: true, data: { status: "DEFERRED", episodesWritten, backfillCursor: cursor } };
  }

  // ADVANCE: the page synthesized older threads with no skips. Coverage now extends back to the
  // earliest synthesized episode. Persist BOTH the coverage start (so the next page's BACKFILL window
  // reads strictly older threads) and the resumable watermark on the claim row, atomically (FIX-7).
  const watermark = earliest ? earliest.toISOString() : null;
  if (earliest) {
    await savePageWatermarks({
      prisma: args.prisma,
      workspaceId: args.workspaceId,
      connectionId: args.connectionId,
      repo: args.effects.repo,
      cursor: result.data.cursor,
      lastSyncAt: result.data.lastSyncAt,
      coverageWindowStart: earliest,
      backfillCursor: watermark,
    });
  } else {
    await saveBackfillCursor({
      prisma: args.prisma,
      workspaceId: args.workspaceId,
      connectionId: args.connectionId,
      backfillCursor: watermark,
    });
  }

  return { ok: true, data: { status: "ADVANCED", episodesWritten, backfillCursor: watermark } };
}
