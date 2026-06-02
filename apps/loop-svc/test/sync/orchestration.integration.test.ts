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
import { claimConnection, releaseConnection, CONNECTION_BUSY, releaseStaleLeases } from "../../src/sync/claim.js";
import { getCoverage, buildConnectionFreshnessTool } from "../../src/sync/coverage.js";
import { sweepExpiredEpisodeRaw, countExpiredEpisodeRaw } from "../../src/sync/raw-sweep.js";
import { parseSyncCursor } from "../../src/sync/phases.js";

let db: TestDb;
let workspaceA: string;
let workspaceB: string;
let connectionA: string;
let connectionB: string;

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

beforeAll(async () => {
  db = await startTestDb();

  const wsA = await db.prisma.workspace.create({ data: { name: "M3 WS A", dailySynthesisBudget: null } });
  const wsB = await db.prisma.workspace.create({ data: { name: "M3 WS B", dailySynthesisBudget: null } });
  workspaceA = wsA.id;
  workspaceB = wsB.id;

  const ct = await db.prisma.connectorType.create({
    data: { key: "gmail", mechanism: "API", capabilities: {}, tosRisk: "LOW", displayName: "Gmail" },
  });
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
    // A corpus spanning a year: one RECENT thread (inside the 14-day cold-start window) and two OLD
    // threads (months back). A most-recent-N read of N=20 would pull ALL THREE; a windowed read pulls
    // ONLY the recent one. This is the load-bearing no-most-recent-N proof.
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
    // Set workspace A's budget to 0 (exhausted). The budget gate is checked BEFORE the page, so the
    // backfill DEFERS without synthesizing anything (no overspend) and returns no error.
    await db.prisma.workspace.update({ where: { id: workspaceA }, data: { tokenBudget: 0 } });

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
    expect(episodesAfter).toBe(episodesBefore); // no overspend

    // Restore the budget so later tests are unaffected.
    await db.prisma.workspace.update({ where: { id: workspaceA }, data: { tokenBudget: null } });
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
