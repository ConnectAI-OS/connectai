// Unit: buildLiveSyncEffects drives EVERY advertised read kind for a multi-kind connector, while a
// single-kind connector's WindowedRead behavior is unchanged (one read, one kind).
//
// MS365 advertises four reads (email.thread / calendar.event / document / chat.thread); the live sync
// loop must ingest all of them and pack a composite per-kind cursor into the single Connection cursor
// so each surface keeps its own watermark and no surface is skipped. The 15 single-kind connectors
// must keep the EXACT prior behavior: one connector.read({ kind }) per window with the window passed
// through verbatim. These mock resolveLiveConnector (like live-calendly.unit.test.ts) and invoke the
// returned WindowedRead to observe the read calls + the cursor round-trip.

import { beforeEach, describe, expect, it, vi } from "vitest";
import { err, ok, type AppResult } from "@connectai/result";
import type { Connector, LakeRecord, ReadQuery, ReadResult, ReadWindow } from "@connectai/connectors-core";

const mocks = vi.hoisted(() => ({
  resolveLiveConnector: vi.fn(),
  buildServerConnectors: vi.fn(),
  buildBrainSinks: vi.fn(),
  dispatchLLMCall: vi.fn(),
  embed: vi.fn(),
}));

vi.mock("@connectai/database", () => ({
  runWithWorkspace: async (_workspaceId: string, fn: () => unknown) => fn(),
}));

vi.mock("@connectai/connections", () => ({
  resolveLiveConnector: mocks.resolveLiveConnector,
  buildServerConnectors: mocks.buildServerConnectors,
}));

vi.mock("@connectai/inference", () => ({
  dispatchLLMCall: mocks.dispatchLLMCall,
  embed: mocks.embed,
  embedRaw: vi.fn(),
  governedRawEnabled: () => false,
}));

vi.mock("../../../api/src/application/services/ingest/brain-sinks.js", () => ({
  buildBrainSinks: mocks.buildBrainSinks,
}));

import { buildLiveSyncEffects } from "../../src/sync/live.js";
import { decodeCompositeCursor, encodeCompositeCursor } from "../../src/sync/phases.js";

function lakeRecord(connectorId: string, kind: ReadQuery["kind"], externalId: string): LakeRecord {
  return {
    connectorId,
    kind,
    derived: `derived ${kind} ${externalId}`,
    breadcrumb: { provider: "MICROSOFT_365", externalId },
    occurredAt: new Date("2026-06-01T00:00:00.000Z"),
  } as LakeRecord;
}

// A stub connector whose read() returns one record tagged with the requested kind plus a per-kind
// nextCursor, so the composite cursor packing is observable. The `reads` array is configurable to
// flip between single-kind and multi-kind behavior.
function stubConnector(
  reads: ReadQuery["kind"][],
  readImpl: (query: ReadQuery) => Promise<AppResult<ReadResult>>,
): Connector {
  return {
    capabilities: () => ({
      connectorId: "stub",
      provider: "MICROSOFT_365",
      reads,
      actions: [],
      scopes: [],
    }),
    read: vi.fn(readImpl),
    act: vi.fn(),
    healthCheck: vi.fn(),
  } as unknown as Connector;
}

function prismaWithConnectorKey(key: string) {
  return {
    connection: {
      findFirst: vi.fn(async () => ({ status: "READY", connectorType: { key } })),
    },
    providerAccount: {
      findFirst: vi.fn(async () => ({ id: `pa-${key}` })),
    },
  };
}

describe("buildLiveSyncEffects multi-kind read", () => {
  beforeEach(() => {
    mocks.resolveLiveConnector.mockReset();
    mocks.buildServerConnectors.mockReset();
    mocks.buildBrainSinks.mockReset().mockReturnValue({});
    mocks.dispatchLLMCall.mockReset();
    mocks.embed.mockReset();
  });

  it("single-kind connector issues ONE read for its single kind, window passed through verbatim", async () => {
    const connector = stubConnector(["chat.thread"], async (query) =>
      ok({ records: [lakeRecord("slack", query.kind, "s1")], nextCursor: "slack-hist-1" }),
    );
    mocks.resolveLiveConnector.mockResolvedValue(
      ok({ connectorId: "slack", readKind: "chat.thread", connector }),
    );

    const result = await buildLiveSyncEffects({
      prisma: prismaWithConnectorKey("slack") as never,
      workspaceId: "ws-1",
      connectionId: "conn-1",
    });
    expect(result.ok).toBe(true);
    if (!result.ok) return;

    const window: ReadWindow = { after: new Date("2026-05-01T00:00:00.000Z"), sinceCursor: "hist-x" };
    const readResult = await result.data.read(window);
    expect(readResult.ok).toBe(true);
    if (!readResult.ok) return;

    const readFn = connector.read as ReturnType<typeof vi.fn>;
    // EXACTLY one read, for the single kind, with the window UNCHANGED (no composite cursor wrapping).
    expect(readFn).toHaveBeenCalledTimes(1);
    const call = readFn.mock.calls[0]![0] as ReadQuery;
    expect(call.kind).toBe("chat.thread");
    expect(call.window).toEqual(window);
    // nextCursor passed straight through (NOT a composite envelope).
    expect(readResult.data.nextCursor).toBe("slack-hist-1");
    expect(decodeCompositeCursor(readResult.data.nextCursor)).toBeNull();
    expect(readResult.data.records).toHaveLength(1);
  });

  it("multi-kind connector reads EVERY advertised kind and packs a composite per-kind cursor", async () => {
    const reads: ReadQuery["kind"][] = [
      "email.thread",
      "calendar.event",
      "document",
      "chat.thread",
    ];
    const nextCursorByKind: Record<string, string> = {
      "email.thread": "mail-2",
      "calendar.event": "cal-2",
      "document": "doc-2",
      "chat.thread": "teams-2",
    };
    const connector = stubConnector(reads, async (query) =>
      ok({
        records: [lakeRecord("microsoft-365", query.kind, `${query.kind}-r1`)],
        nextCursor: nextCursorByKind[query.kind],
      }),
    );
    mocks.resolveLiveConnector.mockResolvedValue(
      ok({ connectorId: "microsoft-365", readKind: "email.thread", connector }),
    );

    const result = await buildLiveSyncEffects({
      prisma: prismaWithConnectorKey("microsoft_365") as never,
      workspaceId: "ws-1",
      connectionId: "conn-1",
    });
    expect(result.ok).toBe(true);
    if (!result.ok) return;

    // First pass: a single-kind / empty inbound cursor (decodes to null), so each kind reads with NO
    // sinceCursor and the pass seeds the composite on the way out.
    const firstResult = await result.data.read({ after: new Date("2026-05-01T00:00:00.000Z") });
    expect(firstResult.ok).toBe(true);
    if (!firstResult.ok) return;

    const readFn = connector.read as ReturnType<typeof vi.fn>;
    // One read PER advertised kind, in order.
    expect(readFn).toHaveBeenCalledTimes(reads.length);
    const calledKinds = readFn.mock.calls.map((c) => (c[0] as ReadQuery).kind);
    expect(calledKinds).toEqual(reads);
    // No surface dropped: one record per kind concatenated.
    expect(firstResult.data.records.map((r) => r.kind).sort()).toEqual([...reads].sort());

    // The composite nextCursor round-trips: every kind's watermark preserved.
    const composite = decodeCompositeCursor(firstResult.data.nextCursor);
    expect(composite).toEqual(nextCursorByKind);

    // SECOND pass: feed the composite back as window.sinceCursor; each kind must receive ITS OWN
    // sub-cursor (proving the composite round-trips through the stored cursor per surface).
    readFn.mockClear();
    const secondResult = await result.data.read({ sinceCursor: firstResult.data.nextCursor });
    expect(secondResult.ok).toBe(true);
    const perKindSince: Record<string, string | undefined> = {};
    for (const c of readFn.mock.calls) {
      const q = c[0] as ReadQuery;
      perKindSince[q.kind] = q.window?.sinceCursor;
    }
    expect(perKindSince).toEqual(nextCursorByKind);
  });

  it("a kind returning NO cursor keeps its prior watermark in the composite (no surface reset)", async () => {
    const reads: ReadQuery["kind"][] = ["email.thread", "document"];
    const connector = stubConnector(reads, async (query) =>
      ok({
        records: [],
        // email advances; document returns no fresh watermark this pass.
        ...(query.kind === "email.thread" ? { nextCursor: "mail-3" } : {}),
      }),
    );
    mocks.resolveLiveConnector.mockResolvedValue(
      ok({ connectorId: "microsoft-365", readKind: "email.thread", connector }),
    );

    const result = await buildLiveSyncEffects({
      prisma: prismaWithConnectorKey("microsoft_365") as never,
      workspaceId: "ws-1",
      connectionId: "conn-1",
    });
    expect(result.ok).toBe(true);
    if (!result.ok) return;

    const prior = encodeCompositeCursor({ "email.thread": "mail-2", "document": "doc-7" });
    const readResult = await result.data.read({ sinceCursor: prior });
    expect(readResult.ok).toBe(true);
    if (!readResult.ok) return;

    const composite = decodeCompositeCursor(readResult.data.nextCursor);
    // document KEEPS its prior watermark (doc-7); email advanced to mail-3.
    expect(composite).toEqual({ "email.thread": "mail-3", "document": "doc-7" });
  });

  it("keeps ingesting successful Microsoft surfaces when one advertised surface lacks permission", async () => {
    const reads: ReadQuery["kind"][] = ["email.thread", "calendar.event", "chat.thread"];
    const connector = stubConnector(reads, async (query) => {
      if (query.kind === "chat.thread") {
        return err({
          code: "MICROSOFT_365_FORBIDDEN",
          message: "Graph denied Teams chat read",
          statusHint: 403,
        });
      }
      return ok({
        records: [lakeRecord("microsoft-365", query.kind, `${query.kind}-r1`)],
        nextCursor: `${query.kind}-cursor`,
      });
    });
    mocks.resolveLiveConnector.mockResolvedValue(
      ok({ connectorId: "microsoft-365", readKind: "email.thread", connector }),
    );

    const warnings: string[] = [];
    const result = await buildLiveSyncEffects({
      prisma: prismaWithConnectorKey("microsoft_365") as never,
      workspaceId: "ws-1",
      connectionId: "conn-1",
      onWarn: (message) => warnings.push(message),
    });
    expect(result.ok).toBe(true);
    if (!result.ok) return;

    const readResult = await result.data.read({
      after: new Date("2026-05-01T00:00:00.000Z"),
    });
    expect(readResult.ok).toBe(true);
    if (!readResult.ok) return;

    expect(readResult.data.records.map((r) => r.kind).sort()).toEqual([
      "calendar.event",
      "email.thread",
    ]);
    expect(decodeCompositeCursor(readResult.data.nextCursor)).toEqual({
      "email.thread": "email.thread-cursor",
      "calendar.event": "calendar.event-cursor",
    });
    expect(warnings.join("\n")).toContain("chat.thread");
  });
});

// REGRESSION (calendar zero-episodes bug): Gmail and Google Calendar now route through the SAME
// resolveLiveConnector dispatch as every other connector (no special-case Google fall-through). The
// prior fall-through ALWAYS wired gmail.read(email.thread), so a google_calendar connection re-read
// Gmail (advancing to Gmail's historyId) and never emitted a CALENDAR_EVENT. buildLiveSyncEffects must
// resolve the connection key to the right provider and hand it to resolveLiveConnector.
describe("buildLiveSyncEffects routes EVERY connector (incl gmail + google_calendar) through resolveLiveConnector", () => {
  beforeEach(() => {
    mocks.resolveLiveConnector.mockReset();
    mocks.buildServerConnectors.mockReset();
    mocks.buildBrainSinks.mockReset().mockReturnValue({});
    mocks.dispatchLLMCall.mockReset();
    mocks.embed.mockReset();
  });

  it("a google_calendar connection resolves the GOOGLE_CALENDAR provider and reads calendar.event", async () => {
    const connector = stubConnector(["calendar.event"], async (q) =>
      ok({ records: [lakeRecord("google-calendar", q.kind, "ev1")] }),
    );
    mocks.resolveLiveConnector.mockResolvedValue(
      ok({ connectorId: "google-calendar", readKind: "calendar.event", connector }),
    );
    const result = await buildLiveSyncEffects({
      prisma: prismaWithConnectorKey("google_calendar") as never,
      workspaceId: "ws-1",
      connectionId: "conn-cal",
    });
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    await result.data.read({ after: new Date("2026-05-01T00:00:00.000Z") } as ReadWindow);

    // The single dispatch was asked for the CALENDAR provider, not Gmail (the bug).
    expect(mocks.resolveLiveConnector).toHaveBeenCalledTimes(1);
    expect((mocks.resolveLiveConnector.mock.calls[0]![0] as { provider: string }).provider).toBe("GOOGLE_CALENDAR");
    const readFn = connector.read as ReturnType<typeof vi.fn>;
    expect(readFn).toHaveBeenCalledTimes(1);
    expect((readFn.mock.calls[0]![0] as ReadQuery).kind).toBe("calendar.event");
    // buildServerConnectors is no longer called directly by the sync path (no bypass).
    expect(mocks.buildServerConnectors).not.toHaveBeenCalled();
  });

  it("a gmail connection resolves the GMAIL provider and reads email.thread", async () => {
    const connector = stubConnector(["email.thread"], async (q) =>
      ok({ records: [lakeRecord("gmail", q.kind, "t1")], nextCursor: "gmail-hist" }),
    );
    mocks.resolveLiveConnector.mockResolvedValue(
      ok({ connectorId: "gmail", readKind: "email.thread", connector }),
    );
    const result = await buildLiveSyncEffects({
      prisma: prismaWithConnectorKey("gmail") as never,
      workspaceId: "ws-1",
      connectionId: "conn-gm",
    });
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    await result.data.read({ after: new Date("2026-05-01T00:00:00.000Z") } as ReadWindow);

    expect((mocks.resolveLiveConnector.mock.calls[0]![0] as { provider: string }).provider).toBe("GMAIL");
    const readFn = connector.read as ReturnType<typeof vi.fn>;
    expect(readFn).toHaveBeenCalledTimes(1);
    expect((readFn.mock.calls[0]![0] as ReadQuery).kind).toBe("email.thread");
  });

  it("an UNMAPPED connector key fails closed (no silent gmail fall-through)", async () => {
    const result = await buildLiveSyncEffects({
      prisma: prismaWithConnectorKey("totally_unknown_connector") as never,
      workspaceId: "ws-1",
      connectionId: "conn-x",
    });
    expect(result.ok).toBe(false);
    if (result.ok) return;
    expect(result.error.code).toBe("SYNC_UNMAPPED_CONNECTOR");
    expect(mocks.resolveLiveConnector).not.toHaveBeenCalled();
  });
});
