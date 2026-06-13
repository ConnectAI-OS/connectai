// pg-boss work handlers (M3). Bind the four queues to the sync modules. Each handler resolves the
// live effects (windowed read + M1 sinks + repo) and drives the orchestrator core. The handlers are
// the ONLY place pg-boss touches the sync logic, so a scheduler pivot (D2 -> Inngest) replaces this
// file, not the orchestration core.
//
// CONCURRENCY: a sync.connection / sync.backfill handler claims the connection (per-connection
// single-flight CAS) before running; a loser releases nothing and exits CONNECTION_BUSY (the work is
// already being done). The in-process concurrency registry caps per-replica in-flight syncs.
//
// PRIVACY: handlers pass only orchestration ids. The M1 derive owns the durable writes; the raw
// sweep enforces the hard-TTL. No body / subject / address is ever read here.

import type PgBoss from "pg-boss";
import type { PrismaClient } from "@connectai/database";
import {
  QUEUE_SYNC_TICK,
  QUEUE_SYNC_CONNECTION,
  QUEUE_SYNC_BACKFILL,
  QUEUE_RAW_SWEEP,
  QUEUE_CONNECTION_HEALTH,
  JOB_RETRY_POLICY,
} from "./pgboss.js";
import { runHealthPassForAll } from "../../api/src/application/services/connections/health-pass.job.js";
import { runSyncTick } from "./sync/tick.js";
import {
  syncConnectionCore,
  type SyncConnectionEffects,
} from "./sync/sync-connection.js";
import { coldStart } from "./sync/cold-start.js";
import { runBackfillPage } from "./sync/backfill.js";
import { loopLicenseAllowsWrites } from "./license-gate.js";
import { sweepExpiredEpisodeRaw } from "./sync/raw-sweep.js";
import {
  claimConnection,
  releaseConnection,
  startLeaseRefresher,
  CONNECTION_BUSY,
} from "./sync/claim.js";
import {
  buildSyncStateRepo,
  liveDispatch,
  liveEmbed,
  liveEmbedRawIfEnabled,
  buildLiveSyncEffects,
} from "./sync/live.js";
import { getReplica } from "./sync/registry.js";
import type { LoopOrchestrator } from "./loop/index.js";

export type SyncPhaseJob = "COLD_START_RECENT" | "INCREMENTAL" | "RECONCILE";

export interface SyncConnectionJob {
  workspaceId: string;
  connectionId: string;
  phase: SyncPhaseJob;
}
export interface BackfillJob {
  workspaceId: string;
  connectionId: string;
}

function warn(message: string): void {
  console.warn(`[loop-svc] WARN ${message}`);
}
function info(message: string): void {
  console.log(`[loop-svc] ${message}`);
}

// CON-94: a single, prominent WARN when an ingest drain read records but produced a
// DEGRADED result, so a silent first-run failure points at its cause. Per-record onWarn
// lines exist but get buried, and the per-phase summary ("0 episode(s)") is an INFO line
// that reads as benign. The classic cause on a self-host box is the chat model OOM-killing
// llama-server (Ollama HTTP 500) because it does not fit alongside the embedder, so the
// per-record synthesis fails for every record. NO-PII: counts only, never any body text.
//
// Returns the warning string it emitted (or null when the ingest was healthy / empty), so the
// behavior is unit-testable without capturing console output. The `emit` sink defaults to `warn`.
export function warnIfDegradedIngest(
  label: string,
  summary: {
    threadsRead: number;
    episodesWritten: number;
    recordsSkipped: number;
    embedFailures: number;
  },
  emit: (message: string) => void = warn,
): string | null {
  const { threadsRead, episodesWritten, recordsSkipped, embedFailures } = summary;
  if (threadsRead === 0) return null; // nothing to ingest is not a failure
  if (recordsSkipped === 0 && embedFailures === 0 && episodesWritten > 0) return null; // healthy
  const reasons: string[] = [];
  if (episodesWritten === 0) reasons.push(`0 of ${threadsRead} records produced an episode`);
  if (recordsSkipped > 0) reasons.push(`${recordsSkipped} record(s) skipped (derive stage threw)`);
  if (embedFailures > 0) reasons.push(`${embedFailures} embed failure(s)`);
  const message =
    `DEGRADED ingest for ${label}: ${reasons.join("; ")}. ` +
    `Likely cause: the inference host returned errors (e.g. Ollama HTTP 500 from an OOM-killed ` +
    `chat model that does not fit alongside the embedder). Check loop-svc + ollama logs and ` +
    `right-size OLLAMA_MODEL for the host RAM (see deploy/selfhost/.env.example, CON-94).`;
  emit(message);
  return message;
}

// TRANSIENT effect-build failures: the provider account / credential is not resolvable YET. This is
// the race right after an OAuth connect, where the connect callback immediately enqueues a cold-start
// sync.connection but the just-written account is not yet visible (read-replica lag) or not yet flipped
// to READY when the job runs. These MUST fail the job so pg-boss retries with backoff (seconds), NOT
// no-op as a successful completion, which would defer recovery to the next */15 sync.tick (up to 15
// minutes). Any other build failure (an unwired connector via UNSUPPORTED_PROVIDER, a structural config
// error) is terminal: it will not self-heal on retry, so it stays a logged no-op.
//
// buildLiveSyncEffects resolves the account TWICE, so the transient race surfaces under two code
// families and BOTH must be covered (the first version of this fix listed only the first family and
// left the race half-open):
//   - First lookup (apps/loop-svc/src/sync/live.ts): SYNC_NO_READY_GMAIL_ACCOUNT /
//     SYNC_NO_READY_PROVIDER_ACCOUNT, when no READY account matches the provider+status filter.
//   - Second lookup (packages/connections .../server-connectors.ts resolveAccountSecret, run inside
//     every connector factory): PROVIDER_ACCOUNT_NOT_FOUND (the by-id re-read misses a row a lagging
//     replica has not seen yet) / PROVIDER_ACCOUNT_NOT_READY (status re-check) /
//     PROVIDER_CREDENTIAL_UNREADABLE (a transient vault readSecret blip; statusHint 500). The latter
//     also covers a genuinely malformed stored secret, which will burn the bounded retries then
//     dead-letter, an acceptable cost versus stranding every real transient vault hiccup.
// NOTE: this Set is decoupled from those inline err() codes (no shared union exists; AppError.code is
// `string`), so the resolve-effects-retry unit test asserts the EXACT real codes to catch drift if a
// producer renames one.
const RETRYABLE_BUILD_ERROR_CODES = new Set<string>([
  "SYNC_NO_READY_GMAIL_ACCOUNT",
  "SYNC_NO_READY_PROVIDER_ACCOUNT",
  "PROVIDER_ACCOUNT_NOT_READY",
  "PROVIDER_ACCOUNT_NOT_FOUND",
  "PROVIDER_CREDENTIAL_UNREADABLE",
]);

// Assemble the full effects bundle (live read + sinks + repo) for a connection sync.
// Exported so the governed-raw wiring test can drive the REAL composition root (it mocks
// buildLiveSyncEffects and asserts embedRaw is spread in only when the flag is on), so a deletion
// of the flag-gated spread below is caught by a test (S2 review follow-up).
export async function resolveEffects(
  prisma: PrismaClient,
  workspaceId: string,
  connectionId: string,
): Promise<SyncConnectionEffects | null> {
  const built = await buildLiveSyncEffects({ prisma, workspaceId, connectionId });
  if (!built.ok) {
    if (RETRYABLE_BUILD_ERROR_CODES.has(built.error.code)) {
      // Transient (account not READY yet right after connect): throw so the job FAILS and pg-boss
      // retries it with backoff, instead of returning null which completes the job and strands the
      // fresh connection until the next sync.tick.
      throw new Error(`${built.error.code}: ${built.error.message}`);
    }
    warn(
      `could not build live effects for connection ${connectionId}: ${built.error.code}: ${built.error.message}`,
    );
    return null;
  }
  // GOVERNED-RAW LIVE WRITE, DEFAULT ON (raw is the default substrate; .claude/rules/database.md).
  // liveEmbedRawIfEnabled() returns the live raw embedder by default (governedRawEnabled()), so the
  // live loop writes durable Chunk.rawText + a raw embedding. It returns undefined ONLY when the
  // COBRAIN_GOVERNED_RAW kill-switch is set to disable (0/false/off), in which case the spread below
  // adds nothing and ingest falls back to derived-only. Encryption-at-rest of the raw zone (sections
  // 5 and 7) is a PROD-DEPLOY precondition enforced at the deploy layer before real-user go-live, not
  // a code default-off.
  const embedRaw = liveEmbedRawIfEnabled();
  return {
    read: built.data.read,
    dispatch: liveDispatch,
    embed: liveEmbed,
    ...(embedRaw ? { embedRaw } : {}),
    sinks: built.data.sinks,
    repo: buildSyncStateRepo(prisma),
    onWarn: warn,
  };
}

// Register all work handlers on a started boss. The LoopOrchestrator is injected so the sync.connection
// success path can fire the loop's "new_data" trigger (replacing the M4 chained insight pass).
export function registerHandlers(
  boss: PgBoss,
  prisma: PrismaClient,
  loop: LoopOrchestrator,
): void {
  const replica = getReplica();

  // --- sync.tick: the due-connection scan; enqueue sync.connection per due connection ---
  boss.work<unknown>(QUEUE_SYNC_TICK, async () => {
    const tick = await runSyncTick({ prisma });
    if (!tick.ranTick) {
      info(`sync.tick skipped (another replica holds the advisory lock)`);
      return;
    }
    info(`sync.tick due connections: ${tick.due.length}`);
    // Enqueue OUTSIDE the advisory lock (the tick tx already committed). Never-synced connections
    // cold-start; previously synced stale connections run incremental. singletonKey = connectionId
    // so pg-boss de-dupes a connection across ticks.
    for (const due of tick.due) {
      await boss.send(
        QUEUE_SYNC_CONNECTION,
        { workspaceId: due.workspaceId, connectionId: due.connectionId, phase: due.phase },
        { ...JOB_RETRY_POLICY, singletonKey: `sync:${due.connectionId}` },
      );
    }
  });

  // --- sync.connection: run one connection's sync (cold-start / incremental / reconcile) ---
  boss.work<SyncConnectionJob>(QUEUE_SYNC_CONNECTION, async ([job]) => {
    const { workspaceId, connectionId, phase } = job.data;
    // CON-34 PR2 license gate (selfhost-only, dormant in cloud): a degraded /
    // unlicensed self-host instance does NO new ingest/synthesis, BEFORE burning
    // concurrency or claiming the lease. The derived brain stays queryable; the next
    // tick re-checks and resumes the moment a valid license is imported.
    if (!(await loopLicenseAllowsWrites(prisma, `sync.connection ${connectionId}`, info))) return;
    const begun = replica.concurrency.begin(`sync:${connectionId}`);
    if (!begun) {
      info(`sync.connection ${connectionId} deferred (replica at cap / draining)`);
      // Re-enqueue with a short delay so the work is not lost when at the in-process cap.
      await boss.send(QUEUE_SYNC_CONNECTION, job.data, { ...JOB_RETRY_POLICY, startAfter: 15 });
      return;
    }
    try {
      const claim = await claimConnection({
        prisma,
        workspaceId,
        connectionId,
        phase,
        replicaId: replica.replicaId,
      });
      if (!claim.ok) {
        if (claim.error.code === CONNECTION_BUSY) {
          info(`sync.connection ${connectionId} busy; another sync holds the claim`);
          return;
        }
        throw new Error(`${claim.error.code}: ${claim.error.message}`);
      }
      // CON-95: keep the lease alive while this sync drains. A slow CPU-only self-host box can run the
      // first cold-start's per-record LLM synthesis longer than the lease; the refresher extends it on
      // a timer (fenced to this replica) so the claim does not expire mid-run into a re-claim loop. It
      // is cancelled in the finally below, alongside releaseConnection, and a crash drops the timer.
      const refresher = startLeaseRefresher({
        prisma,
        workspaceId,
        connectionId,
        replicaId: replica.replicaId,
        onLost: () =>
          warn(`sync.connection ${connectionId} lost its lease mid-run; another replica may re-claim`),
        onError: (e) =>
          warn(
            `sync.connection ${connectionId} lease refresh failed: ${e instanceof Error ? e.message : String(e)}`,
          ),
      });
      try {
        const effects = await resolveEffects(prisma, workspaceId, connectionId);
        if (!effects) return;

        if (phase === "COLD_START_RECENT") {
          const result = await coldStart({ workspaceId, connectionId }, effects);
          if (!result.ok) {
            throw new Error(`${result.error.code}: ${result.error.message}`);
          }
          info(
            `cold-start phase 1 for ${connectionId}: ${result.data.phase1.ingest.episodesWritten} episode(s); enqueueing backfill`,
          );
          warnIfDegradedIngest(`cold-start ${connectionId}`, result.data.phase1.ingest);
          await boss.send(
            QUEUE_SYNC_BACKFILL,
            { workspaceId, connectionId },
            { ...JOB_RETRY_POLICY, singletonKey: `backfill:${connectionId}` },
          );
        } else {
          const result = await syncConnectionCore({ workspaceId, connectionId, phase }, effects);
          if (!result.ok) {
            throw new Error(`${result.error.code}: ${result.error.message}`);
          }
          info(
            `sync.connection ${phase} for ${connectionId}: ${result.data.ingest.episodesWritten} episode(s); cursorReset=${result.data.cursorReset}`,
          );
          warnIfDegradedIngest(`sync.connection ${phase} ${connectionId}`, result.data.ingest);
        }
        // v0.7 / CON-9: fire the loop's "new_data" trigger for this workspace AFTER a successful sync,
        // so the continuous loop reasons over the JUST-SYNCED derived brain (the freshness-guaranteeing
        // route; the loop.tick cron is the safety net). Idempotent via the per-workspace singletonKey,
        // so a new_data trigger plus a tick never double-runs a workspace. A failed trigger is logged
        // (NO-PII) but does not fail the sync (the cron tick will still cover the workspace).
        try {
          await loop.onNewData(workspaceId);
        } catch (e) {
          warn(`could not trigger loop new_data for workspace ${workspaceId}: ${e instanceof Error ? e.message : String(e)}`);
        }
      } finally {
        refresher.stop();
        await releaseConnection({ prisma, workspaceId, connectionId, replicaId: replica.replicaId });
      }
    } finally {
      replica.concurrency.end(`sync:${connectionId}`);
    }
  });

  // --- sync.backfill: run one budget-gated backfill page; re-enqueue to page / defer ---
  boss.work<BackfillJob>(QUEUE_SYNC_BACKFILL, async ([job]) => {
    const { workspaceId, connectionId } = job.data;
    // CON-34 PR2 license gate: backfill is also an ingest WRITE boundary. Skip it in a
    // degraded/unlicensed selfhost instance (dormant in cloud). The already-ingested
    // brain is untouched and stays queryable; the backfill resumes after a license import.
    if (!(await loopLicenseAllowsWrites(prisma, `backfill ${connectionId}`, info))) return;
    const effects = await resolveEffects(prisma, workspaceId, connectionId);
    if (!effects) return;

    const page = await runBackfillPage({ prisma, workspaceId, connectionId, effects, onWarn: warn });
    if (!page.ok) {
      throw new Error(`${page.error.code}: ${page.error.message}`);
    }
    if (page.data.status === "ADVANCED") {
      info(`backfill advanced for ${connectionId} (+${page.data.episodesWritten}); next page`);
      await boss.send(
        QUEUE_SYNC_BACKFILL,
        { workspaceId, connectionId },
        { ...JOB_RETRY_POLICY, singletonKey: `backfill:${connectionId}` },
      );
    } else if (page.data.status === "DEFERRED") {
      info(`backfill deferred for ${connectionId} (budget exhausted); re-enqueue with delay`);
      // Defer the remaining backlog to the next window rather than overspending. startAfter is the
      // tunable backfill defer delay (default 1 hour).
      const deferSeconds = Number(process.env["COBRAIN_BACKFILL_DEFER_SECONDS"] ?? 3600);
      await boss.send(
        QUEUE_SYNC_BACKFILL,
        { workspaceId, connectionId },
        { ...JOB_RETRY_POLICY, singletonKey: `backfill:${connectionId}`, startAfter: deferSeconds },
      );
    } else {
      info(`backfill complete for ${connectionId}; coverage flipped to BACKFILLED`);
    }
  });

  // --- raw.sweep: the EpisodeRaw hard-TTL sweep ---
  boss.work<unknown>(QUEUE_RAW_SWEEP, async () => {
    const result = await sweepExpiredEpisodeRaw({
      prisma,
      onAlert: (m) => {
        console.error(`[loop-svc] ALERT ${m}`);
      },
    });
    info(
      `raw.sweep deleted ${result.deleted} expired EpisodeRaw row(s) across ${result.workspacesSwept} workspace(s)` +
        (result.alertSynthesizedLingered > 0
          ? ` (ALERT: ${result.alertSynthesizedLingered} already-synthesized lingered)`
          : ""),
    );
  });

  // --- connection.health: the M6 token-refresh probe pass across all workspaces ---
  boss.work<unknown>(QUEUE_CONNECTION_HEALTH, async () => {
    const summary = await runHealthPassForAll({ client: prisma, onWarn: warn });
    const flips = summary.results
      .flatMap((r) => r.verdicts)
      .filter((v) => v.dbStatusWritten === "ACTION_REQUIRED").length;
    info(
      `connection.health checked ${summary.workspacesChecked} workspace(s); ${flips} source(s) flagged ACTION_REQUIRED`,
    );
  });
}
