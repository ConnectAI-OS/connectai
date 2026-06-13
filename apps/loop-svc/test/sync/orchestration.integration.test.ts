// Integration: the M3 ingestion orchestration against a throwaway pgvector/pgvector:pg16 +
// migrations, with DETERMINISTIC stubbed dispatch / embed and a fixture WINDOWED connector read, so
// the suite is HERMETIC (no Ollama, no Anthropic, no live Gmail). Proves:
//   - cold-start phase 1 reads ONLY the recent window (not most-recent-N) + sets coverageWindowStart;
//   - the second tick is INCREMENTAL via the persisted historyId cursor (zero new on no change; one
//     new on one new thread; unchanged episodes NOT re-derived) + the cursor advances;
//   - coverage/freshness is queryable (getCoverage + the connection_freshness tool);
//   - backfill is budget-bounded (exhausted -> defer, no overspend, no error);
//   - per-connection single-flight (concurrent claim, exactly one wins);
//   - the EpisodeRaw TTL sweep deletes expired raw + leaves ZERO past TTL;
//   - tenant isolation (a sync for A never touches B);
//   - the durable-write privacy assertion passes (0 forbidden durable fields, no surviving raw).

import { afterAll, beforeAll, describe, expect, it } from "vitest";
import {
  startTestDb,
  makeStubDispatch,
  stubEmbed,
  fixtureRecord,
  makeFixtureRead,
  type TestDb,
  type FixtureConnectorState,
} from "./helpers.js";
import { buildBrainSinks } from "../../../api/src/application/services/ingest/brain-sinks.js";
import { assertNoForbiddenDurableFields } from "../../../api/test/privacy/durable-write-assertion.js";
import {
  syncConnectionCore,
  type SyncConnectionEffects,
} from "../../src/sync/sync-connection.js";
import { buildSyncStateRepo } from "../../src/sync/live.js";
import { runBackfillPage } from "../../src/sync/backfill.js";
import { claimConnection, releaseConnection, refreshLease, CONNECTION_BUSY, releaseStaleLeases, saveBackfillCursor } from "../../src/sync/claim.js";
import { getCoverage, buildConnectionFreshnessTool } from "../../src/sync/coverage.js";
import { sweepExpiredEpisodeRaw, countExpiredEpisodeRaw } from "../../src/sync/raw-sweep.js";
import { parseSyncCursor } from "../../src/sync/phases.js";
import { runSyncTick } from "../../src/sync/tick.js";
import type { BrainPersistSinks, EpisodeToPersist } from "../../../api/src/application/services/ingest/ingest-gmail.js";
import { err } from "@connectai/result";

let db: TestDb;
let workspaceA: string;
let workspaceB: string;
let connectionA: string;
let connectionB: string;
let connectorTypeId: string;

// RAW values that must NEVER appear durably (supplied to the privacy assertion).
const RAW_SUBJECT = "Q3 Renewal Proposal";
const RAW_BODY = "Hi team, can we lock in the annual renewal at the agreed rate before quarter end?";
const RAW_NAME = "Jane Doe";
const RAW_ADDRESS = "jane.doe@acme.example";

function effects(connectionId: string, read: FixtureConnectorState): SyncConnectionEffects {
  return {
    read: makeFixtureRead(read),
    dispatch: makeStubDispatch(),
    embed: stubEmbed,
    sinks: buildBrainSinks({ prisma: db.prisma, workspaceId: workspaceForConnection(connectionId), connectionId }),
    repo: buildSyncStateRepo(db.prisma),
    onWarn: () => {},
  };
}

function workspaceForConnection(connectionId: string): string {
  return connectionId === connectionA ? workspaceA : workspaceB;
}

// --- Helpers for the data-integrity tests (FIX-1..FIX-8) ---

// Create a fresh workspace (so a test's mutations never bleed into the shared A/B accumulated state
// the privacy gate asserts over). dailySynthesisBudget defaults to null (no limit).
async function freshWorkspace(name: string): Promise<string> {
  const ws = await db.prisma.workspace.create({ data: { name, dailySynthesisBudget: null } });
  return ws.id;
}

// Create a fresh READY Gmail connection in a workspace, optionally seeding a syncCursor + lastSyncAt
// + status (so the due-scan and incremental-cursor tests can stage exact preconditions).
async function freshConnection(args: {
  workspaceId: string;
  status?: string;
  lastSyncAt?: Date | null;
  syncCursor?: Record<string, unknown> | null;
}): Promise<string> {
  const conn = await db.prisma.connection.create({
    data: {
      workspaceId: args.workspaceId,
      connectorTypeId,
      status: (args.status ?? "READY") as never,
      config: {},
      ...(args.lastSyncAt !== undefined ? { lastSyncAt: args.lastSyncAt } : {}),
      ...(args.syncCursor !== undefined ? { syncCursor: args.syncCursor as never } : {}),
    },
  });
  return conn.id;
}

// Build a SyncConnectionEffects for an arbitrary workspace/connection (not just A/B), with the
// hermetic stub dispatch/embed + fixture read + live repo + live brain sinks.
function effectsFor(args: {
  workspaceId: string;
  connectionId: string;
  read: FixtureConnectorState;
  now?: () => Date;
}): SyncConnectionEffects {
  return {
    read: makeFixtureRead(args.read),
    dispatch: makeStubDispatch(),
    embed: stubEmbed,
    sinks: buildBrainSinks({ prisma: db.prisma, workspaceId: args.workspaceId, connectionId: args.connectionId }),
    repo: buildSyncStateRepo(db.prisma),
    onWarn: () => {},
    ...(args.now ? { now: args.now } : {}),
  };
}

// Wrap a sinks bundle so persistEpisode THROWS for a set of externalIds (simulating a transient
// per-record derive failure). ingestGmailBrain catches the throw, counts recordsSkipped, and (because
// the throw is in persistEpisode, BEFORE the episodesWritten increment) leaves episodesWritten
// unincremented for that record. This is how we force "all records failed" deterministically.
function withFailingEpisodes(base: BrainPersistSinks, failExternalIds: Set<string>): BrainPersistSinks {
  return {
    ...base,
    persistEpisode: async (episode: EpisodeToPersist) => {
      if (failExternalIds.has(episode.externalId)) {
        throw new Error(`injected transient failure for ${episode.externalId}`);
      }
      return base.persistEpisode(episode);
    },
  };
}

beforeAll(async () => {
  db = await startTestDb();

  const wsA = await db.prisma.workspace.create({ data: { name: "M3 WS A", dailySynthesisBudget: null } });
  const wsB = await db.prisma.workspace.create({ data: { name: "M3 WS B", dailySynthesisBudget: null } });
  workspaceA = wsA.id;
  workspaceB = wsB.id;

  const ct = await db.prisma.connectorType.create({
    data: { key: "gmail", mechanism: "API", capabilities: {}, tosRisk: "LOW", displayName: "Gmail" },
  });
  connectorTypeId = ct.id;
  const connA = await db.prisma.connection.create({
    data: { workspaceId: workspaceA, connectorTypeId: ct.id, status: "READY", config: {} },
  });
  const connB = await db.prisma.connection.create({
    data: { workspaceId: workspaceB, connectorTypeId: ct.id, status: "READY", config: {} },
  });
  connectionA = connA.id;
  connectionB = connB.id;
}, 180_000);

afterAll(async () => {
  try {
    if (db?.prisma) await db.prisma.$disconnect();
  } catch {
    /* ignore */
  }
  db?.stop();
});

describe("M3 ingestion orchestration (integration)", () => {
  it("cold-start phase 1 reads ONLY the recent window (not most-recent-N) and sets coverageWindowStart", async () => {
    const now = new Date("2026-06-02T12:00:00Z");
    // A corpus spanning a year: one RECENT thread (~3 days back, inside the cold-start recent window
    // resolved from coldStartWindowDays()) and two OLD threads (months back). A most-recent-N read of
    // N=20 would pull ALL THREE; a windowed read pulls ONLY the recent one. This is the load-bearing
    // no-most-recent-N proof.
    const recent = fixtureRecord("t-recent", "A customer agreed to renew the annual contract.", new Date("2026-05-30T10:00:00Z"));
    const old1 = fixtureRecord("t-old-1", "An old thread about onboarding.", new Date("2026-01-15T10:00:00Z"));
    const old2 = fixtureRecord("t-old-2", "Another old thread about pricing.", new Date("2025-11-01T10:00:00Z"));
    const state: FixtureConnectorState = {
      corpus: [recent, old1, old2],
      historyId: "hist-cold-1",
      changedSince: {},
    };

    const eff = { ...effects(connectionA, state), now: () => now };
    const result = await syncConnectionCore(
      { workspaceId: workspaceA, connectionId: connectionA, phase: "COLD_START_RECENT" },
      eff,
    );
    expect(result.ok).toBe(true);
    if (!result.ok) return;

    // ONLY the recent thread was synthesized (NOT most-recent-N of all three).
    expect(result.data.ingest.episodesWritten).toBe(1);
    expect(result.data.windowRead.after).toBeInstanceOf(Date);

    const episodes = await db.prisma.episode.findMany({ where: { workspaceId: workspaceA } });
    expect(episodes).toHaveLength(1);
    expect(episodes[0]!.externalId).toBe("t-recent");

    // coverageWindowStart is set to the recent-window start; lastSyncAt stamped; cursor advanced.
    const conn = await db.prisma.connection.findFirstOrThrow({ where: { id: connectionA, workspaceId: workspaceA } });
    expect(conn.coverageWindowStart).not.toBeNull();
    expect(conn.lastSyncAt).not.toBeNull();
    expect(parseSyncCursor(conn.syncCursor).historyId).toBe("hist-cold-1");
  });

  it("second tick is INCREMENTAL via the cursor: zero new on no change, exactly one on one new thread, no re-derive of unchanged", async () => {
    const now = new Date("2026-06-02T13:00:00Z");
    // After cold-start the cursor is hist-cold-1. The fixture maps hist-cold-1 -> [] (no change), so
    // an INCREMENTAL read returns ZERO records: zero new episodes, the unchanged t-recent NOT re-read.
    const stateNoChange: FixtureConnectorState = {
      corpus: [fixtureRecord("t-recent", "A customer agreed to renew.", new Date("2026-05-30T10:00:00Z"))],
      historyId: "hist-cold-2",
      changedSince: { "hist-cold-1": [] },
    };

    const episodesBefore = await db.prisma.episode.count({ where: { workspaceId: workspaceA } });
    const factsBefore = await db.prisma.brainFact.count({ where: { workspaceId: workspaceA } });

    const tick2 = await syncConnectionCore(
      { workspaceId: workspaceA, connectionId: connectionA, phase: "INCREMENTAL" },
      { ...effects(connectionA, stateNoChange), now: () => now },
    );
    expect(tick2.ok).toBe(true);
    if (!tick2.ok) return;
    expect(tick2.data.ingest.episodesWritten).toBe(0); // zero new
    expect(tick2.data.windowRead.sinceCursor).toBe("hist-cold-1"); // it took the incremental path

    const episodesAfterNoChange = await db.prisma.episode.count({ where: { workspaceId: workspaceA } });
    const factsAfterNoChange = await db.prisma.brainFact.count({ where: { workspaceId: workspaceA } });
    expect(episodesAfterNoChange).toBe(episodesBefore); // no new episodes
    expect(factsAfterNoChange).toBe(factsBefore); // unchanged threads NOT re-synthesized

    // The cursor advanced to the new watermark.
    const connAfter2 = await db.prisma.connection.findFirstOrThrow({ where: { id: connectionA, workspaceId: workspaceA } });
    expect(parseSyncCursor(connAfter2.syncCursor).historyId).toBe("hist-cold-2");

    // Tick 3: ONE new thread changed since hist-cold-2 -> exactly one new episode.
    const newThread = fixtureRecord("t-new", "A new lead asked about enterprise pricing.", new Date("2026-06-01T09:00:00Z"));
    const stateOneNew: FixtureConnectorState = {
      corpus: [
        fixtureRecord("t-recent", "A customer agreed to renew.", new Date("2026-05-30T10:00:00Z")),
        newThread,
      ],
      historyId: "hist-cold-3",
      changedSince: { "hist-cold-2": ["t-new"] },
    };
    const tick3 = await syncConnectionCore(
      { workspaceId: workspaceA, connectionId: connectionA, phase: "INCREMENTAL" },
      { ...effects(connectionA, stateOneNew), now: () => new Date("2026-06-02T14:00:00Z") },
    );
    expect(tick3.ok).toBe(true);
    if (!tick3.ok) return;
    expect(tick3.data.ingest.episodesWritten).toBe(1); // exactly one new

    const episodesAfterOneNew = await db.prisma.episode.count({ where: { workspaceId: workspaceA } });
    expect(episodesAfterOneNew).toBe(episodesBefore + 1);
    const newEpisode = await db.prisma.episode.findFirst({ where: { workspaceId: workspaceA, externalId: "t-new" } });
    expect(newEpisode).not.toBeNull();
  });

  it("freshness/coverage is queryable via getCoverage and the connection_freshness tool", async () => {
    const coverage = await getCoverage({ prisma: db.prisma, workspaceId: workspaceA, connectionId: connectionA });
    expect(coverage).not.toBeNull();
    expect(coverage!.lastSyncAt).not.toBeNull();
    expect(coverage!.coverageWindowStart).not.toBeNull();
    expect(coverage!.coverageState).toBe("RECENT_WINDOW"); // backfill has not completed yet
    expect(coverage!.status).toBe("READY");

    // The F6 tool returns the same stamp; workspaceId is bound out-of-band (ctx), connectionId is the arg.
    const tool = buildConnectionFreshnessTool(db.prisma);
    const exec = tool.execute!;
    const out = await exec(
      { connectionId: connectionA },
      {
        runCtx: {} as never,
        workspaceId: workspaceA,
        proposedActionId: null,
        toolCallId: "tc-1",
        abortSignal: new AbortController().signal,
      },
    );
    expect(out.ok).toBe(true);
    if (!out.ok) return;
    const data = out.data as { coverageState: string; lastSyncAt: string | null };
    expect(data.coverageState).toBe("RECENT_WINDOW");
    expect(data.lastSyncAt).not.toBeNull();
  });

  it("backfill is budget-bounded: an exhausted dailySynthesisBudget defers (no overspend, no error)", async () => {
    // FIX-5: exercise the SPEC-NAMED backfill throttle (Workspace.dailySynthesisBudget, INGESTION
    // section 5), not the general tokenBudget. checkWorkspaceBudget honors dailySynthesisBudget <= 0
    // for kind 'synthesis' (the backfill circuit), so setting it to 0 makes the budget gate (checked
    // BEFORE the page) DEFER without synthesizing anything (no overspend) and return no error.
    await db.prisma.workspace.update({ where: { id: workspaceA }, data: { dailySynthesisBudget: 0 } });

    const episodesBefore = await db.prisma.episode.count({ where: { workspaceId: workspaceA } });
    const state: FixtureConnectorState = {
      corpus: [fixtureRecord("t-old-1", "An old thread.", new Date("2026-01-15T10:00:00Z"))],
      historyId: "hist-bf-1",
      changedSince: {},
    };
    const page = await runBackfillPage({
      prisma: db.prisma,
      workspaceId: workspaceA,
      connectionId: connectionA,
      effects: effects(connectionA, state),
    });
    expect(page.ok).toBe(true);
    if (!page.ok) return;
    expect(page.data.status).toBe("DEFERRED");
    expect(page.data.episodesWritten).toBe(0);

    const episodesAfter = await db.prisma.episode.count({ where: { workspaceId: workspaceA } });
    expect(episodesAfter).toBe(episodesBefore); // no overspend, proven against the synthesis ceiling

    // Restore the budget so later tests are unaffected.
    await db.prisma.workspace.update({ where: { id: workspaceA }, data: { dailySynthesisBudget: null } });
  });

  it("per-connection single-flight: two concurrent claims, exactly one wins", async () => {
    await releaseStaleLeases({ prisma: db.prisma, now: new Date(0) });
    // Two concurrent claims for the SAME connection; exactly one returns ok, the other CONNECTION_BUSY.
    const [first, second] = await Promise.all([
      claimConnection({
        prisma: db.prisma,
        workspaceId: workspaceB,
        connectionId: connectionB,
        phase: "INCREMENTAL",
        replicaId: "replica-1",
      }),
      claimConnection({
        prisma: db.prisma,
        workspaceId: workspaceB,
        connectionId: connectionB,
        phase: "INCREMENTAL",
        replicaId: "replica-2",
      }),
    ]);
    const wins = [first, second].filter((r) => r.ok).length;
    const busy = [first, second].filter((r) => !r.ok && r.error.code === CONNECTION_BUSY).length;
    expect(wins).toBe(1);
    expect(busy).toBe(1);

    // A fenced release by the NON-holder must not free the claim; the holder's release does.
    const holderReplica = first.ok ? "replica-1" : "replica-2";
    const otherReplica = first.ok ? "replica-2" : "replica-1";
    await releaseConnection({ prisma: db.prisma, workspaceId: workspaceB, connectionId: connectionB, replicaId: otherReplica });
    const stillBusy = await claimConnection({
      prisma: db.prisma,
      workspaceId: workspaceB,
      connectionId: connectionB,
      phase: "INCREMENTAL",
      replicaId: "replica-3",
    });
    expect(stillBusy.ok).toBe(false); // the non-holder's release did NOT free it (fencing)

    await releaseConnection({ prisma: db.prisma, workspaceId: workspaceB, connectionId: connectionB, replicaId: holderReplica });
    const reclaim = await claimConnection({
      prisma: db.prisma,
      workspaceId: workspaceB,
      connectionId: connectionB,
      phase: "INCREMENTAL",
      replicaId: "replica-4",
    });
    expect(reclaim.ok).toBe(true); // the holder's fenced release freed it
    await releaseConnection({ prisma: db.prisma, workspaceId: workspaceB, connectionId: connectionB, replicaId: "replica-4" });
  });

  it("CON-95 mid-run lease refresh: a long drain keeps its lease (fenced), a crash lets it expire", async () => {
    await releaseStaleLeases({ prisma: db.prisma, now: new Date(0) });

    // The holder claims with a SHORT lease (simulating a slow box where the drain outlasts the lease).
    const holder = "replica-hold";
    const t0 = new Date();
    const claim = await claimConnection({
      prisma: db.prisma,
      workspaceId: workspaceB,
      connectionId: connectionB,
      phase: "COLD_START_RECENT",
      replicaId: holder,
      now: t0,
      leaseMs: 50,
    });
    expect(claim.ok).toBe(true);

    // A non-holder's refresh is fenced (replicaId != self) -> 0 rows, never touches our lease.
    const fenced = await refreshLease({
      prisma: db.prisma,
      workspaceId: workspaceB,
      connectionId: connectionB,
      replicaId: "replica-not-holder",
      now: t0,
      leaseMs: 60_000,
    });
    expect(fenced).toBe(0);

    // The holder refreshes mid-run: extends the lease far into the future even though 50ms passed.
    const tRefresh = new Date(t0.getTime() + 40);
    const extended = await refreshLease({
      prisma: db.prisma,
      workspaceId: workspaceB,
      connectionId: connectionB,
      replicaId: holder,
      now: tRefresh,
      leaseMs: 60_000,
    });
    expect(extended).toBe(1);

    // Well past the ORIGINAL 50ms lease, a competing replica still cannot claim: the refresh held it.
    const tLater = new Date(t0.getTime() + 5_000);
    const stillBusy = await claimConnection({
      prisma: db.prisma,
      workspaceId: workspaceB,
      connectionId: connectionB,
      phase: "INCREMENTAL",
      replicaId: "replica-competitor",
      now: tLater,
    });
    expect(stillBusy.ok).toBe(false); // refreshed lease is live -> CONNECTION_BUSY

    // Crash semantics: with NO further refresh, evaluate the CAS past the REFRESHED expiry. A competitor
    // now re-claims (the crashed holder's lease expired on schedule; nothing kept extending it).
    const afterRefreshedExpiry = new Date(tRefresh.getTime() + 60_001);
    const reclaim = await claimConnection({
      prisma: db.prisma,
      workspaceId: workspaceB,
      connectionId: connectionB,
      phase: "INCREMENTAL",
      replicaId: "replica-after-crash",
      now: afterRefreshedExpiry,
    });
    expect(reclaim.ok).toBe(true); // expired -> re-claimable, no permanent lock

    await releaseConnection({ prisma: db.prisma, workspaceId: workspaceB, connectionId: connectionB, replicaId: "replica-after-crash" });
  });

  it("EpisodeRaw TTL sweep deletes expired raw and leaves ZERO rows past TTL", async () => {
    // Plant an episode + an EXPIRED EpisodeRaw row (ttlExpiresAt in the past) for workspace A. The
    // M1 immediate-drop already removed the per-episode buffer; this simulates a crash-orphaned row.
    const ep = await db.runWithWorkspace(workspaceA, () =>
      db.prisma.episode.create({
        data: {
          workspaceId: workspaceA,
          connectionId: connectionA,
          provider: "GMAIL",
          externalId: "t-orphan-raw",
          kind: "EMAIL_THREAD",
          occurredAt: new Date(),
          breadcrumb: { provider: "GMAIL", externalId: "t-orphan-raw" },
        },
        select: { id: true },
      }),
    );
    await db.runWithWorkspace(workspaceA, () =>
      db.prisma.episodeRaw.create({
        data: {
          workspaceId: workspaceA,
          episodeId: ep.id,
          objectRef: "GMAIL:t-orphan-raw",
          ttlExpiresAt: new Date(Date.now() - 60_000), // expired
          synthesizedAt: new Date(Date.now() - 120_000), // already synthesized -> should alert
        },
      }),
    );

    let alerted = 0;
    const result = await sweepExpiredEpisodeRaw({ prisma: db.prisma, onAlert: () => alerted++ });
    expect(result.deleted).toBeGreaterThanOrEqual(1);
    expect(result.alertSynthesizedLingered).toBeGreaterThanOrEqual(1);
    expect(alerted).toBeGreaterThanOrEqual(1); // alerts that the immediate drop lingered

    // The hard-TTL invariant: ZERO EpisodeRaw rows past TTL after the sweep.
    const remaining = await countExpiredEpisodeRaw({ prisma: db.prisma });
    expect(remaining).toBe(0);
  });

  it("tenant isolation: a sync for A never touches B", async () => {
    const bBefore = await db.prisma.episode.count({ where: { workspaceId: workspaceB } });

    const state: FixtureConnectorState = {
      corpus: [fixtureRecord("t-a-only", "An A-only thread.", new Date("2026-05-31T10:00:00Z"))],
      historyId: "hist-iso",
      changedSince: {},
    };
    const result = await syncConnectionCore(
      { workspaceId: workspaceA, connectionId: connectionA, phase: "COLD_START_RECENT" },
      { ...effects(connectionA, state), now: () => new Date("2026-06-02T15:00:00Z") },
    );
    expect(result.ok).toBe(true);

    const bAfter = await db.prisma.episode.count({ where: { workspaceId: workspaceB } });
    expect(bAfter).toBe(bBefore); // B untouched
    // The A-only thread landed in A.
    const aThread = await db.prisma.episode.findFirst({ where: { workspaceId: workspaceA, externalId: "t-a-only" } });
    expect(aThread).not.toBeNull();
    const bThread = await db.prisma.episode.findFirst({ where: { workspaceId: workspaceB, externalId: "t-a-only" } });
    expect(bThread).toBeNull();
  });

  // FIX-1 (data-integrity): an INCREMENTAL tick where ONE record transiently fails must NOT advance
  // the historyId cursor past the skipped record. The next tick must re-read the SAME window and
  // successfully ingest the previously-skipped record (idempotent on the upsert key).
  it("FIX-1: incremental cursor does NOT advance when a record is skipped; the next tick re-reads and ingests it", async () => {
    const ws = await freshWorkspace("M3 WS cursor-skip");
    // Seed the connection already on an incremental cursor (prior watermark = hist-skip-0).
    const conn = await freshConnection({
      workspaceId: ws,
      lastSyncAt: new Date("2026-06-01T00:00:00Z"),
      syncCursor: { historyId: "hist-skip-0" },
    });

    const failing = fixtureRecord("t-fail", "A thread that transiently fails to derive.", new Date("2026-05-30T10:00:00Z"));
    const state: FixtureConnectorState = {
      corpus: [failing],
      historyId: "hist-skip-1", // the watermark the read WOULD advance to
      changedSince: { "hist-skip-0": ["t-fail"] }, // the incremental delta surfaces t-fail
    };

    // Tick 1: force t-fail to fail (throw in persistEpisode -> recordsSkipped=1, episodesWritten=0).
    const eff1 = effectsFor({ workspaceId: ws, connectionId: conn, read: state, now: () => new Date("2026-06-02T10:00:00Z") });
    eff1.sinks = withFailingEpisodes(eff1.sinks, new Set(["t-fail"]));
    const tick1 = await syncConnectionCore({ workspaceId: ws, connectionId: conn, phase: "INCREMENTAL" }, eff1);
    expect(tick1.ok).toBe(true);
    if (!tick1.ok) return;
    expect(tick1.data.ingest.recordsSkipped).toBe(1);
    expect(tick1.data.ingest.episodesWritten).toBe(0);
    // The returned + persisted cursor is HELD at the prior watermark (NOT hist-skip-1).
    expect(tick1.data.cursor.historyId).toBe("hist-skip-0");
    const connAfter1 = await db.prisma.connection.findFirstOrThrow({ where: { id: conn, workspaceId: ws } });
    expect(parseSyncCursor(connAfter1.syncCursor).historyId).toBe("hist-skip-0");
    expect(connAfter1.lastSyncAt).not.toBeNull(); // lastSyncAt IS still stamped
    expect(await db.prisma.episode.count({ where: { workspaceId: ws, connectionId: conn } })).toBe(0);

    // Tick 2: the cursor still points at hist-skip-0, so the same delta is re-read. This time the
    // sink succeeds -> the previously-skipped record is ingested and the cursor advances.
    const eff2 = effectsFor({ workspaceId: ws, connectionId: conn, read: state, now: () => new Date("2026-06-02T10:15:00Z") });
    const tick2 = await syncConnectionCore({ workspaceId: ws, connectionId: conn, phase: "INCREMENTAL" }, eff2);
    expect(tick2.ok).toBe(true);
    if (!tick2.ok) return;
    expect(tick2.data.windowRead.sinceCursor).toBe("hist-skip-0"); // re-read the SAME window
    expect(tick2.data.ingest.recordsSkipped).toBe(0);
    expect(tick2.data.ingest.episodesWritten).toBe(1);
    expect(tick2.data.cursor.historyId).toBe("hist-skip-1"); // NOW the cursor advances
    const connAfter2 = await db.prisma.connection.findFirstOrThrow({ where: { id: conn, workspaceId: ws } });
    expect(parseSyncCursor(connAfter2.syncCursor).historyId).toBe("hist-skip-1");
    const ep = await db.prisma.episode.findFirst({ where: { workspaceId: ws, connectionId: conn, externalId: "t-fail" } });
    expect(ep).not.toBeNull();
  });

  // FIX-3 (self-healing ingest): an INCREMENTAL tick where the connector read SUCCEEDS and the episode
  // is written, but EMBEDDING fails (the inference gateway is out of credits), must NOT advance the
  // cursor. The episode is durable but has NO retrievable chunk; advancing the watermark past it would
  // strand it forever (an incremental delta never re-reads it), which is exactly the prod incident:
  // 106 of 110 Gmail episodes had 0 chunks because embeds failed yet the cursor marched on. Holding the
  // cursor makes the next tick (once credits return) re-read the SAME window and embed the chunk.
  it("FIX-9 (self-healing ingest): incremental cursor does NOT advance when embedding fails; the next tick re-embeds the chunk", async () => {
    const ws = await freshWorkspace("M3 WS embed-fail");
    const conn = await freshConnection({
      workspaceId: ws,
      lastSyncAt: new Date("2026-06-01T00:00:00Z"),
      syncCursor: { historyId: "hist-embed-0" },
    });

    const rec = fixtureRecord("t-embed", "A thread whose embedding transiently fails.", new Date("2026-05-30T10:00:00Z"));
    const state: FixtureConnectorState = {
      corpus: [rec],
      historyId: "hist-embed-1", // the watermark the read WOULD advance to
      changedSince: { "hist-embed-0": ["t-embed"] },
    };

    // Tick 1: embedding fails for every chunk (gateway-down). The episode IS written; the chunk is NOT.
    const eff1 = effectsFor({ workspaceId: ws, connectionId: conn, read: state, now: () => new Date("2026-06-02T10:00:00Z") });
    eff1.embed = async () =>
      err({ code: "EMBEDDING_INFERENCE_FAILED", message: "injected gateway-down (no credits)", statusHint: 429 });
    const tick1 = await syncConnectionCore({ workspaceId: ws, connectionId: conn, phase: "INCREMENTAL" }, eff1);
    expect(tick1.ok).toBe(true);
    if (!tick1.ok) return;
    expect(tick1.data.ingest.episodesWritten).toBe(1); // the episode IS durable
    expect(tick1.data.ingest.embeddingsWritten).toBe(0); // but nothing was embedded
    expect(tick1.data.ingest.embedFailures).toBeGreaterThan(0); // the failures are counted
    expect(tick1.data.ingest.recordsSkipped).toBe(0); // NOT a derive-stage throw (the FIX-1 signal)
    // The cursor is HELD at the prior watermark (NOT hist-embed-1).
    expect(tick1.data.cursor.historyId).toBe("hist-embed-0");
    const connAfter1 = await db.prisma.connection.findFirstOrThrow({ where: { id: conn, workspaceId: ws } });
    expect(parseSyncCursor(connAfter1.syncCursor).historyId).toBe("hist-embed-0");
    expect(await db.prisma.chunk.count({ where: { workspaceId: ws } })).toBe(0); // no retrievable chunk yet

    // Tick 2: embedding works again (credits restored). The same window is re-read; the chunk is embedded
    // and only NOW does the cursor advance.
    const eff2 = effectsFor({ workspaceId: ws, connectionId: conn, read: state, now: () => new Date("2026-06-02T10:15:00Z") });
    const tick2 = await syncConnectionCore({ workspaceId: ws, connectionId: conn, phase: "INCREMENTAL" }, eff2);
    expect(tick2.ok).toBe(true);
    if (!tick2.ok) return;
    expect(tick2.data.windowRead.sinceCursor).toBe("hist-embed-0"); // re-read the SAME window
    expect(tick2.data.ingest.embedFailures).toBe(0);
    expect(tick2.data.ingest.embeddingsWritten).toBeGreaterThan(0);
    expect(tick2.data.cursor.historyId).toBe("hist-embed-1"); // NOW the cursor advances
    expect(await db.prisma.chunk.count({ where: { workspaceId: ws } })).toBeGreaterThan(0);
  });

  // FIX-2 (data-integrity): a backfill page where threads WERE read but every record failed
  // (threadsRead>0, episodesWritten=0) must NOT mark COMPLETE and must NOT truncate coverage (no
  // coverageState flip, no backfillCursor clear). A genuinely empty page (threadsRead=0) DOES complete.
  it("FIX-2: a backfill page of all-failed records does NOT falsely COMPLETE or truncate coverage; an empty page DOES complete", async () => {
    const ws = await freshWorkspace("M3 WS bf-no-false-complete");
    const conn = await freshConnection({ workspaceId: ws, syncCursor: {} });
    // Stage an existing coverage window + a resumable backfill watermark, so we can prove neither is
    // clobbered by the failed page.
    const priorCoverageStart = new Date("2026-05-20T00:00:00Z");
    await db.runWithWorkspace(ws, () =>
      db.prisma.connection.update({ where: { id: conn }, data: { coverageWindowStart: priorCoverageStart } }),
    );
    // Materialize a ConnectionSyncClaim row (claim then release) so the backfill watermark has a row to
    // live on, then seed the prior watermark. saveBackfillCursor is a raw UPDATE that no-ops without a
    // row, so the row must exist first (the real flow creates it on the first claimConnection).
    await claimConnection({ prisma: db.prisma, workspaceId: ws, connectionId: conn, phase: "BACKFILL", replicaId: "seed" });
    await releaseConnection({ prisma: db.prisma, workspaceId: ws, connectionId: conn, replicaId: "seed" });
    await saveBackfillCursor({ prisma: db.prisma, workspaceId: ws, connectionId: conn, backfillCursor: priorCoverageStart.toISOString() });

    // A page with an OLD thread that transiently fails (threadsRead=1, episodesWritten=0, skipped=1).
    const old = fixtureRecord("t-bf-fail", "An old thread that fails to derive.", new Date("2026-01-10T10:00:00Z"));
    const failState: FixtureConnectorState = { corpus: [old], historyId: "hist-bf-fail", changedSince: {} };
    const eff = effectsFor({ workspaceId: ws, connectionId: conn, read: failState, now: () => new Date("2026-06-02T11:00:00Z") });
    eff.sinks = withFailingEpisodes(eff.sinks, new Set(["t-bf-fail"]));

    const failedPage = await runBackfillPage({ prisma: db.prisma, workspaceId: ws, connectionId: conn, effects: eff });
    expect(failedPage.ok).toBe(true);
    if (!failedPage.ok) return;
    expect(failedPage.data.status).not.toBe("COMPLETE"); // NOT a false completion
    expect(failedPage.data.status).toBe("DEFERRED"); // retryable/deferrable failure

    // Coverage NOT truncated: coverageWindowStart unchanged, no episode flipped to BACKFILLED, and the
    // backfill watermark NOT cleared.
    const connAfterFail = await db.prisma.connection.findFirstOrThrow({ where: { id: conn, workspaceId: ws } });
    expect(connAfterFail.coverageWindowStart?.toISOString()).toBe(priorCoverageStart.toISOString());
    const backfilledCount = await db.prisma.episode.count({ where: { workspaceId: ws, connectionId: conn, coverageState: "BACKFILLED" } });
    expect(backfilledCount).toBe(0);
    const claim = await db.runWithWorkspace(ws, () =>
      db.prisma.connectionSyncClaim.findFirst({ where: { connectionId: conn, workspaceId: ws }, select: { backfillCursor: true } }),
    );
    expect(claim?.backfillCursor).toBe(priorCoverageStart.toISOString()); // watermark held

    // A genuinely EMPTY page (threadsRead=0: no older threads remain) DOES complete.
    const emptyState: FixtureConnectorState = { corpus: [], historyId: "hist-bf-empty", changedSince: {} };
    const emptyEff = effectsFor({ workspaceId: ws, connectionId: conn, read: emptyState, now: () => new Date("2026-06-02T11:30:00Z") });
    const emptyPage = await runBackfillPage({ prisma: db.prisma, workspaceId: ws, connectionId: conn, effects: emptyEff });
    expect(emptyPage.ok).toBe(true);
    if (!emptyPage.ok) return;
    expect(emptyPage.data.status).toBe("COMPLETE");
    expect(emptyPage.data.backfillCursor).toBeNull(); // watermark cleared on genuine completion
  });

  // FIX-9 (self-healing ingest, backfill): a backfill page where threads WERE read and episodes WERE
  // written, but every EMBED failed (the gateway is out of credits), must NOT advance coverage. The
  // episodes are durable but chunkless; advancing coverageWindowStart past them would permanently
  // truncate the retrievable backfill at the failed page. The page must DEFER (re-read next attempt).
  it("FIX-9 (backfill): a page whose episodes wrote but all embeds failed DEFERS and does NOT advance coverage", async () => {
    const ws = await freshWorkspace("M3 WS bf-embed-fail");
    const conn = await freshConnection({ workspaceId: ws, syncCursor: {} });
    const priorCoverageStart = new Date("2026-05-20T00:00:00Z");
    await db.runWithWorkspace(ws, () =>
      db.prisma.connection.update({ where: { id: conn }, data: { coverageWindowStart: priorCoverageStart } }),
    );
    await claimConnection({ prisma: db.prisma, workspaceId: ws, connectionId: conn, phase: "BACKFILL", replicaId: "seed" });
    await releaseConnection({ prisma: db.prisma, workspaceId: ws, connectionId: conn, replicaId: "seed" });
    await saveBackfillCursor({ prisma: db.prisma, workspaceId: ws, connectionId: conn, backfillCursor: priorCoverageStart.toISOString() });

    // An OLD thread that derives fine (episode written) but whose embed fails (gateway-down).
    const old = fixtureRecord("t-bf-embed", "An old thread whose embedding fails.", new Date("2026-01-10T10:00:00Z"));
    const state: FixtureConnectorState = { corpus: [old], historyId: "hist-bf-embed", changedSince: {} };
    const eff = effectsFor({ workspaceId: ws, connectionId: conn, read: state, now: () => new Date("2026-06-02T11:00:00Z") });
    eff.embed = async () =>
      err({ code: "EMBEDDING_INFERENCE_FAILED", message: "injected gateway-down (no credits)", statusHint: 429 });

    const page = await runBackfillPage({ prisma: db.prisma, workspaceId: ws, connectionId: conn, effects: eff });
    expect(page.ok).toBe(true);
    if (!page.ok) return;
    expect(page.data.status).toBe("DEFERRED"); // NOT advanced/completed despite episodesWritten > 0

    // Coverage NOT truncated and the watermark NOT moved: the chunkless episode will be re-read + re-embedded.
    const connAfter = await db.prisma.connection.findFirstOrThrow({ where: { id: conn, workspaceId: ws } });
    expect(connAfter.coverageWindowStart?.toISOString()).toBe(priorCoverageStart.toISOString());
    const claim = await db.runWithWorkspace(ws, () =>
      db.prisma.connectionSyncClaim.findFirst({ where: { connectionId: conn, workspaceId: ws }, select: { backfillCursor: true } }),
    );
    expect(claim?.backfillCursor).toBe(priorCoverageStart.toISOString()); // watermark held
  });

  // FIX-3 (AC-2): runSyncTick's due-scan selects ONLY READY-and-due connections; a READY-but-recently-
  // synced connection is NOT due, and an ACTION_REQUIRED (dead) connection is NEVER scheduled.
  it("FIX-3: runSyncTick enqueues only the READY-and-due connection (not recently-synced, not ACTION_REQUIRED)", async () => {
    const ws = await freshWorkspace("M3 WS due-scan");
    const cadenceMs = 15 * 60 * 1000;
    const now = new Date("2026-06-02T12:00:00Z");

    const due = await freshConnection({ workspaceId: ws, status: "READY", lastSyncAt: new Date(now.getTime() - cadenceMs * 2) }); // synced 30m ago -> DUE
    const fresh = await freshConnection({ workspaceId: ws, status: "READY", lastSyncAt: new Date(now.getTime() - 60_000) }); // synced 1m ago -> NOT due
    const dead = await freshConnection({ workspaceId: ws, status: "ACTION_REQUIRED", lastSyncAt: new Date(now.getTime() - cadenceMs * 10) }); // dead -> never scheduled

    const tick = await runSyncTick({ prisma: db.prisma, now, cadenceMs });
    expect(tick.ranTick).toBe(true);
    const dueIdsForWs = tick.due.filter((d) => d.workspaceId === ws).map((d) => d.connectionId);
    expect(dueIdsForWs).toContain(due);
    expect(dueIdsForWs).not.toContain(fresh); // recently synced -> not due
    expect(dueIdsForWs).not.toContain(dead); // ACTION_REQUIRED -> not scheduled
    expect(dueIdsForWs).toHaveLength(1);
  });

  it("FIX-3b: runSyncTick marks never-synced READY connections as cold-start work", async () => {
    const ws = await freshWorkspace("M3 WS cold-start due-scan");
    const cadenceMs = 15 * 60 * 1000;
    const now = new Date("2026-06-02T12:00:00Z");

    const neverSynced = await freshConnection({ workspaceId: ws, status: "READY", lastSyncAt: null });
    const staleSynced = await freshConnection({
      workspaceId: ws,
      status: "READY",
      lastSyncAt: new Date(now.getTime() - cadenceMs * 2),
    });

    const tick = await runSyncTick({ prisma: db.prisma, now, cadenceMs });
    expect(tick.ranTick).toBe(true);
    const dueForWs = tick.due.filter((d) => d.workspaceId === ws);
    expect(dueForWs).toEqual(
      expect.arrayContaining([
        { workspaceId: ws, connectionId: neverSynced, phase: "COLD_START_RECENT" },
        { workspaceId: ws, connectionId: staleSynced, phase: "INCREMENTAL" },
      ]),
    );
  });

  // FIX-4 (AC-5): the RECENT_WINDOW -> BACKFILLED transition end to end. A first backfill page over an
  // old-thread corpus + sufficient budget ADVANCES (episodesWritten>0, backfillCursor set,
  // coverageWindowStart widened backward); a final empty page COMPLETES, flipping every relevant
  // episode to BACKFILLED, setting coverageWindowStart to the earliest synthesized episode, and making
  // getCoverage report BACKFILLED.
  it("FIX-4: backfill ADVANCES then COMPLETES, flipping coverage RECENT_WINDOW -> BACKFILLED", async () => {
    const ws = await freshWorkspace("M3 WS bf-transition");
    // Start with a cold-start recent window already covered (coverageWindowStart set), so backfill
    // pages strictly OLDER threads behind it. Seed one RECENT episode so a coverageState flip is
    // observable across the connection's episodes.
    const conn = await freshConnection({ workspaceId: ws, syncCursor: {} });
    const now = () => new Date("2026-06-02T12:00:00Z");

    // Cold-start the recent window first (one recent thread inside the window).
    const recent = fixtureRecord("t-bf-recent", "A recent thread inside the cold-start window.", new Date("2026-05-30T10:00:00Z"));
    const coldState: FixtureConnectorState = { corpus: [recent], historyId: "hist-bft-cold", changedSince: {} };
    const cold = await syncConnectionCore(
      { workspaceId: ws, connectionId: conn, phase: "COLD_START_RECENT" },
      effectsFor({ workspaceId: ws, connectionId: conn, read: coldState, now }),
    );
    expect(cold.ok).toBe(true);
    const covAfterCold = await getCoverage({ prisma: db.prisma, workspaceId: ws, connectionId: conn });
    expect(covAfterCold!.coverageState).toBe("RECENT_WINDOW");
    const coldCoverageStart = covAfterCold!.coverageWindowStart!;

    // Backfill page 1: an OLD thread (months back) is now readable behind the recent window. The page
    // is constrained by `before = coverageWindowStart`, so the old thread qualifies. Budget is null
    // (no limit) on this fresh workspace, so the page is not deferred.
    const oldThread = fixtureRecord("t-bf-old", "An old thread from earlier in the year.", new Date("2026-01-15T10:00:00Z"));
    const page1State: FixtureConnectorState = {
      corpus: [recent, oldThread],
      historyId: "hist-bft-p1",
      changedSince: {},
    };
    const page1 = await runBackfillPage({
      prisma: db.prisma,
      workspaceId: ws,
      connectionId: conn,
      effects: effectsFor({ workspaceId: ws, connectionId: conn, read: page1State, now }),
    });
    expect(page1.ok).toBe(true);
    if (!page1.ok) return;
    expect(page1.data.status).toBe("ADVANCED");
    expect(page1.data.episodesWritten).toBeGreaterThan(0);
    expect(page1.data.backfillCursor).not.toBeNull();
    // coverageWindowStart widened BACKWARD (now <= the cold-start start; equal to the earliest episode).
    const connAfterP1 = await db.prisma.connection.findFirstOrThrow({ where: { id: conn, workspaceId: ws } });
    expect(connAfterP1.coverageWindowStart!.getTime()).toBeLessThan(coldCoverageStart.getTime());
    expect(connAfterP1.coverageWindowStart!.toISOString()).toBe(oldThread.occurredAt!.toISOString());

    // Final page: empty (threadsRead=0, no older threads remain) -> COMPLETE.
    const emptyState: FixtureConnectorState = { corpus: [], historyId: "hist-bft-done", changedSince: {} };
    const finalPage = await runBackfillPage({
      prisma: db.prisma,
      workspaceId: ws,
      connectionId: conn,
      effects: effectsFor({ workspaceId: ws, connectionId: conn, read: emptyState, now }),
    });
    expect(finalPage.ok).toBe(true);
    if (!finalPage.ok) return;
    expect(finalPage.data.status).toBe("COMPLETE");

    // Every relevant Episode is now BACKFILLED.
    const episodes = await db.prisma.episode.findMany({ where: { workspaceId: ws, connectionId: conn }, select: { coverageState: true, occurredAt: true } });
    expect(episodes.length).toBeGreaterThanOrEqual(2);
    expect(episodes.every((e) => e.coverageState === "BACKFILLED")).toBe(true);

    // coverageWindowStart == the earliest synthesized episode; getCoverage reports BACKFILLED.
    const earliest = episodes.reduce((min, e) => (e.occurredAt && (!min || e.occurredAt < min) ? e.occurredAt : min), null as Date | null);
    const cov = await getCoverage({ prisma: db.prisma, workspaceId: ws, connectionId: conn });
    expect(cov!.coverageState).toBe("BACKFILLED");
    expect(cov!.coverageWindowStart!.toISOString()).toBe(earliest!.toISOString());
  });

  // FIX-6: the Level-2 raw sweep deletes in BOUNDED batches (the degraded large-backlog case). With a
  // small batchSize over many expired rows, the sweep still deletes them all and leaves ZERO past TTL.
  it("FIX-6: the EpisodeRaw sweep deletes a large backlog in capped batches, leaving ZERO past TTL", async () => {
    const ws = await freshWorkspace("M3 WS batched-sweep");
    const conn = await freshConnection({ workspaceId: ws });
    const N = 7; // more than the batchSize below, so the sweep must loop multiple pages
    for (let i = 0; i < N; i++) {
      const ep = await db.runWithWorkspace(ws, () =>
        db.prisma.episode.create({
          data: {
            workspaceId: ws,
            connectionId: conn,
            provider: "GMAIL",
            externalId: `t-sweep-${i}`,
            kind: "EMAIL_THREAD",
            occurredAt: new Date(),
            breadcrumb: { provider: "GMAIL", externalId: `t-sweep-${i}` },
          },
          select: { id: true },
        }),
      );
      await db.runWithWorkspace(ws, () =>
        db.prisma.episodeRaw.create({
          data: {
            workspaceId: ws,
            episodeId: ep.id,
            objectRef: `GMAIL:t-sweep-${i}`,
            ttlExpiresAt: new Date(Date.now() - 60_000), // expired
            // one row already synthesized -> must still alert that the immediate drop lingered
            synthesizedAt: i === 0 ? new Date(Date.now() - 120_000) : null,
          },
        }),
      );
    }

    let alerted = 0;
    const result = await sweepExpiredEpisodeRaw({ prisma: db.prisma, batchSize: 2, onAlert: () => alerted++ });
    expect(result.deleted).toBeGreaterThanOrEqual(N); // all N (plus any other workspaces') deleted
    expect(result.alertSynthesizedLingered).toBeGreaterThanOrEqual(1);
    expect(alerted).toBeGreaterThanOrEqual(1); // the lingered-synthesized alert still fires
    // The hard-TTL invariant holds globally after the batched sweep.
    expect(await countExpiredEpisodeRaw({ prisma: db.prisma })).toBe(0);
  });

  // FIX-8: releaseStaleLeases is a cross-workspace boot recovery confined to DEAD leases by the
  // leaseExpiresAt < now() time predicate. A NON-expired lease (for ANOTHER workspace) MUST survive a
  // boot recovery; only genuinely dead leases are reclaimed.
  it("FIX-8: a boot recovery reclaims a dead lease but PRESERVES a live foreign-workspace lease", async () => {
    const wsLive = await freshWorkspace("M3 WS live-lease");
    const wsDead = await freshWorkspace("M3 WS dead-lease");
    const connLive = await freshConnection({ workspaceId: wsLive });
    const connDead = await freshConnection({ workspaceId: wsDead });
    const now = new Date("2026-06-02T12:00:00Z");

    // A LIVE lease for wsLive (expires in the future) and a DEAD lease for wsDead (already expired).
    const liveClaim = await claimConnection({
      prisma: db.prisma,
      workspaceId: wsLive,
      connectionId: connLive,
      phase: "INCREMENTAL",
      replicaId: "replica-live",
      now,
      leaseMs: 60 * 60 * 1000, // 1h -> still live at boot
    });
    expect(liveClaim.ok).toBe(true);
    const deadClaim = await claimConnection({
      prisma: db.prisma,
      workspaceId: wsDead,
      connectionId: connDead,
      phase: "INCREMENTAL",
      replicaId: "replica-dead",
      now: new Date(now.getTime() - 2 * 60 * 60 * 1000), // claimed 2h ago
      leaseMs: 60 * 60 * 1000, // 1h lease -> expired by `now`
    });
    expect(deadClaim.ok).toBe(true);

    // Boot recovery at `now`: only the expired (dead) lease is reclaimed.
    const reclaimed = await releaseStaleLeases({ prisma: db.prisma, now });
    expect(reclaimed).toBeGreaterThanOrEqual(1);

    // The LIVE foreign lease SURVIVES: a fresh claim for connLive is still BUSY.
    const stillBusy = await claimConnection({
      prisma: db.prisma,
      workspaceId: wsLive,
      connectionId: connLive,
      phase: "INCREMENTAL",
      replicaId: "replica-intruder",
      now,
    });
    expect(stillBusy.ok).toBe(false); // live lease was NOT reclaimed
    if (!stillBusy.ok) expect(stillBusy.error.code).toBe(CONNECTION_BUSY);

    // The DEAD lease WAS reclaimed: connDead is now claimable.
    const reclaimDead = await claimConnection({
      prisma: db.prisma,
      workspaceId: wsDead,
      connectionId: connDead,
      phase: "INCREMENTAL",
      replicaId: "replica-fresh",
      now,
    });
    expect(reclaimDead.ok).toBe(true);
    await releaseConnection({ prisma: db.prisma, workspaceId: wsDead, connectionId: connDead, replicaId: "replica-fresh", now });
    await releaseConnection({ prisma: db.prisma, workspaceId: wsLive, connectionId: connLive, replicaId: "replica-live", now });
  });

  it("privacy gate: assertNoForbiddenDurableFields passes (0 forbidden, no surviving EpisodeRaw)", async () => {
    // Re-run M1's reusable durable-write assertion over everything M3 orchestrated for workspace A,
    // supplying the raw subject/body/name/address so a leak would be caught. Also asserts no
    // EpisodeRaw survives (the sweep + the M1 immediate-drop together leave none).
    await assertNoForbiddenDurableFields({
      prisma: db.prisma,
      workspaceId: workspaceA,
      raw: {
        subjects: [RAW_SUBJECT],
        bodies: [RAW_BODY],
        names: [RAW_NAME],
        addresses: [RAW_ADDRESS],
      },
    });
    // No EpisodeRaw row survives for either workspace.
    expect(await db.prisma.episodeRaw.count({ where: { workspaceId: workspaceA } })).toBe(0);
    expect(await db.prisma.episodeRaw.count({ where: { workspaceId: workspaceB } })).toBe(0);
  });
});
