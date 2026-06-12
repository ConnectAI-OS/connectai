// syncConnection: the orchestrator core (M3). The decomposed body of the gmail-live one-shot
// ingest CLI, wrapped in a schedule-driven, windowed, cursor-advancing pipeline.
//
// It does NOT re-derive: it drives M1's per-episode synthesis (ingestGmailBrain) with a WINDOWED
// read, then does cursor / coverage / freshness bookkeeping around the drain. M1 owns WHAT a single
// episode's synthesis produces (chunks, embeddings, bi-temporal facts, entities, summaries, the
// EpisodeRaw synthesize-and-discard buffer); M3 owns WHEN and HOW MUCH it runs.
//
// PRIVACY (.claude/rules/database.md, BINDING): M3 adds no new durable writer. The windowed read
// keeps the synthesize-and-discard boundary unchanged (no raw on the LakeRecord). The cursor /
// coverage writes carry only non-sensitive orchestration state. Every write runs inside
// runWithWorkspace so the $extends tenancy backstop sees the context.
//
// TESTABILITY: the core (syncConnectionCore) takes injected effects (a windowed read, dispatch,
// embed, the M1 sinks, and a small cursor/coverage repo), so the windowing + cursor advance +
// coverage flip is unit-testable with a stubbed connector + stubbed inference, no network. The live
// wiring (syncConnection) composes Prisma + buildServerConnectors around it.

import { ok, err, type AppResult } from "@connectai/result";
import type { Prisma } from "@connectai/database";
import type { LakeRecord, ReadResult, ReadWindow } from "@connectai/connectors-core";
import {
  ingestGmailBrain,
  type BrainIngestSummary,
  type BrainPersistSinks,
  type IngestDispatch,
  type IngestEmbed,
  type IngestEmbedRaw,
} from "../../../api/src/application/services/ingest/ingest-gmail.js";
import {
  type SyncPhase,
  type SyncCursor,
  coldStartWindowDays,
  daysAgo,
} from "./phases.js";
import { resolveReadWindow } from "./incremental.js";

// The cursor / coverage / freshness persistence the orchestrator needs, kept narrow + injectable so
// the core is testable. Each method runs inside runWithWorkspace at the implementation.
export interface SyncStateRepo {
  // Read the connection's persisted cursor + current coverage so the phase can compute its window.
  loadConnectionState: (args: {
    workspaceId: string;
    connectionId: string;
  }) => Promise<{ cursor: SyncCursor; coverageWindowStart: Date | null } | null>;
  // Advance the cursor + stamp lastSyncAt after a successful drain. coverageWindowStart is set only
  // when the phase widened coverage (cold-start, or a backfill page reaching further back). When
  // `client` is supplied (a `$transaction` interactive-tx client) the write runs on THAT client so
  // it shares the caller's transaction; otherwise it runs on the repo's own base client. The tx
  // client is still extended, so the $extends tenancy backstop fires either way.
  saveSyncResult: (args: {
    workspaceId: string;
    connectionId: string;
    cursor: SyncCursor;
    lastSyncAt: Date;
    coverageWindowStart?: Date;
    client?: Prisma.TransactionClient;
  }) => Promise<void>;
  // Flip every synthesized Episode for the connection to BACKFILLED on backfill completion.
  markEpisodesBackfilled: (args: {
    workspaceId: string;
    connectionId: string;
  }) => Promise<void>;
  // The earliest synthesized episode occurredAt for the connection (the backfill page watermark +
  // the final coverageWindowStart). Null when no episodes yet.
  earliestEpisodeOccurredAt: (args: {
    workspaceId: string;
    connectionId: string;
  }) => Promise<Date | null>;
}

// A windowed read: the connector's read() narrowed to the email.thread shape the orchestrator drives.
// Returns the M3 ReadResult (records + advanced cursor watermark + cursorReset).
export type WindowedRead = (window: ReadWindow) => Promise<AppResult<ReadResult>>;

export interface SyncConnectionEffects {
  read: WindowedRead;
  dispatch: IngestDispatch;
  embed: IngestEmbed;
  /**
   * GOVERNED-RAW (.claude/rules/database.md section 2). The raw-chunk embedder. Optional + additive:
   * when present AND a record carries rawChunks, ingest takes the durable-raw path (Chunk.rawText set,
   * embedding over raw); when undefined, ingest stays derived-only (no rawText written). The live
   * composition root (live.ts) only populates it when governedRawEnabled() is true, so the live loop
   * writes NO durable raw unless the flag is explicitly on (fail-closed).
   */
  embedRaw?: IngestEmbedRaw;
  sinks: BrainPersistSinks;
  repo: SyncStateRepo;
  onWarn?: (message: string) => void;
  now?: () => Date;
}

export interface SyncConnectionArgs {
  workspaceId: string;
  connectionId: string;
  phase: SyncPhase;
}

export interface SyncConnectionResult {
  phase: SyncPhase;
  ingest: BrainIngestSummary;
  // The advanced cursor persisted this run (for the caller / the two-tick proof).
  cursor: SyncCursor;
  // The window that was read (for assertions: cold-start carries `after`, incremental `sinceCursor`).
  windowRead: ReadWindow;
  // True when an INCREMENTAL read found its cursor expired and reconciled over a date window.
  cursorReset: boolean;
  lastSyncAt: Date;
  coverageWindowStart: Date | null;
}

// The orchestrator core. Computes the phase window, drives the M1 derive over a WINDOWED read,
// captures the advanced cursor watermark, then persists cursor + coverage + freshness. Idempotent on
// the episode upsert key ((workspaceId, provider, externalId), enforced by the M1 sinks) so a
// pg-boss retry never duplicates.
export async function syncConnectionCore(
  args: SyncConnectionArgs,
  effects: SyncConnectionEffects,
): Promise<AppResult<SyncConnectionResult>> {
  const now = effects.now ?? (() => new Date());
  const onWarn = effects.onWarn ?? (() => {});

  const state = await effects.repo.loadConnectionState({
    workspaceId: args.workspaceId,
    connectionId: args.connectionId,
  });
  if (!state) {
    return err({
      code: "SYNC_CONNECTION_NOT_FOUND",
      message: `connection ${args.connectionId} not found for workspace ${args.workspaceId}`,
      statusHint: 404,
    });
  }

  // For BACKFILL the page boundary is the current coverage start (page backward from there); the
  // first page boundary is the cold-start window start.
  const backfillBefore =
    args.phase === "BACKFILL"
      ? (state.coverageWindowStart ?? daysAgo(coldStartWindowDays(), now()))
      : undefined;

  const window = resolveReadWindow({
    phase: args.phase,
    cursor: state.cursor,
    ...(backfillBefore ? { backfillBefore } : {}),
    now: now(),
  });

  // Capture the advanced cursor watermark + reset flag from the SAME ReadResult the M1 drain
  // consumes. M1's ingestGmailBrain takes a `read: () => AppResult<LakeRecord[]>`; we adapt the
  // ReadResult to that shape once, stashing nextCursor / cursorReset.
  let nextCursor: string | undefined;
  let cursorReset = false;
  let readErrored = false;

  const m1Read = async (): Promise<AppResult<LakeRecord[]>> => {
    const result = await effects.read(window);
    if (!result.ok) {
      readErrored = true;
      return result;
    }
    nextCursor = result.data.nextCursor;
    cursorReset = result.data.cursorReset === true;
    return ok(result.data.records);
  };

  const ingest = await ingestGmailBrain({
    workspaceId: args.workspaceId,
    read: m1Read,
    dispatch: effects.dispatch,
    embed: effects.embed,
    // GOVERNED-RAW: forward the raw embedder only when the composition root wired it (flag ON). When
    // undefined, ingestGmailBrain falls back to the derived-only path (no Chunk.rawText written).
    ...(effects.embedRaw ? { embedRaw: effects.embedRaw } : {}),
    sinks: effects.sinks,
    onWarn,
  });
  if (!ingest.ok) {
    // A read failure is terminal (M1 returns it); surface it so the job retries.
    return ingest;
  }
  if (readErrored) {
    // Defensive: M1 returns the read error directly, so this is unreachable, but keep the guard.
    return err({ code: "SYNC_READ_FAILED", message: "windowed read failed", statusHint: 502 });
  }

  // --- Cursor + coverage + freshness bookkeeping ---
  const lastSyncAt = now();
  const cursor: SyncCursor = { ...state.cursor };
  // FIX-1 (data-integrity): do NOT advance the historyId cursor when this drain skipped any record.
  // ingestGmailBrain isolates per-record failures and returns ok with recordsSkipped > 0; a transient
  // failure on a thread in an INCREMENTAL delta must NOT move the watermark past it, or that thread is
  // permanently skipped (the next delta starts after it, so it is never re-read). Holding the cursor at
  // the prior watermark makes the next INCREMENTAL tick re-read the same window; the idempotent
  // (workspaceId, provider, externalId) upsert re-attempts the skipped record (a clean re-derive on a
  // record that already succeeded is a no-op replace). We still stamp lastSyncAt; only the advance is
  // gated. cursorReset (expired-history reconcile) does not skip, so this never strands a reset.
  //
  // FIX-9 (self-healing ingest): the SAME hold applies when embeds FAILED (embedFailures > 0). An embed
  // failure does NOT throw (so it is not a recordsSkipped), it just leaves the episode chunkless: the
  // episode persists but has no retrievable chunk. Advancing past it would strand it forever (the prod
  // incident: the inference gateway ran out of credits, 106/110 Gmail episodes embedded 0 chunks, and
  // the cursor marched on). Holding makes the next tick re-read the window and re-embed once the gateway
  // recovers (clearEpisodeChunks + the idempotent upsert make the re-embed a clean replace).
  const advanceCursor =
    nextCursor !== undefined && ingest.data.recordsSkipped === 0 && ingest.data.embedFailures === 0;
  if (advanceCursor) cursor.historyId = nextCursor;

  let coverageWindowStart: Date | null = state.coverageWindowStart;

  if (args.phase === "COLD_START_RECENT") {
    // Phase 1 sets coverageWindowStart to the recent-window start (answerable from <date>).
    const start = window.after ?? daysAgo(coldStartWindowDays(), now());
    coverageWindowStart = start;
    cursor.coverageWindowStart = start.toISOString();
  } else if (args.phase === "RECONCILE") {
    cursor.lastReconcileAt = lastSyncAt.toISOString();
  }

  await effects.repo.saveSyncResult({
    workspaceId: args.workspaceId,
    connectionId: args.connectionId,
    cursor,
    lastSyncAt,
    ...(args.phase === "COLD_START_RECENT" && coverageWindowStart
      ? { coverageWindowStart }
      : {}),
  });

  return ok({
    phase: args.phase,
    ingest: ingest.data,
    cursor,
    windowRead: window,
    cursorReset,
    lastSyncAt,
    coverageWindowStart,
  });
}
