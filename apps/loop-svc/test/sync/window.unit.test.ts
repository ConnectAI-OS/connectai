// Unit: the read-window resolution (phase -> ReadWindow) and the Gmail history-delta mechanics.
// Pure, no DB, no network. Proves the windowing logic the cold-start / incremental / backfill /
// reconcile phases rely on, and the historyId expired-fallback signal.

import { describe, expect, it } from "vitest";
import { resolveReadWindow } from "../../src/sync/incremental.js";
import {
  coldStartWindowDays,
  reconcileWindowDays,
  backfillPageSize,
  parseSyncCursor,
} from "../../src/sync/phases.js";
import {
  listGmailHistoryDelta,
  buildGmailConversationSearchQuery,
  type GmailSearchTransport,
} from "@connectai/connections";

const NOW = new Date("2026-06-02T12:00:00Z");

describe("resolveReadWindow (phase -> window)", () => {
  it("COLD_START_RECENT reads ONLY the recent window (after), never a most-recent-N", () => {
    const w = resolveReadWindow({ phase: "COLD_START_RECENT", cursor: {}, now: NOW });
    expect(w.after).toBeInstanceOf(Date);
    expect(w.sinceCursor).toBeUndefined();
    expect(w.before).toBeUndefined();
    // after == now - coldStartWindowDays
    const expected = NOW.getTime() - coldStartWindowDays() * 86400_000;
    expect(w.after!.getTime()).toBe(expected);
  });

  it("S1b contract: non-BACKFILL phases produce a backward-only window (no `before`) so the calendar forward default fires; BACKFILL carries `before` so the forward default does NOT bleed into backward paging", () => {
    // The calendar connector's forward default (effectiveCalendarTimeWindow) only applies the
    // now+forwardDays upper bound when the window has no `before`. This pins the cross-module premise:
    // a regression that started injecting `before` on the recent/incremental/reconcile phases would
    // silently disable the forward read (upcoming events stop being ingested) - this test would catch it.
    for (const phase of ["COLD_START_RECENT", "INCREMENTAL", "RECONCILE"] as const) {
      const w = resolveReadWindow({ phase, cursor: {}, now: NOW });
      expect(w.before, `${phase} must carry NO upper bound so the calendar forward default applies`).toBeUndefined();
    }
    const backfill = resolveReadWindow({ phase: "BACKFILL", cursor: {}, now: NOW });
    expect(backfill.before).toBeInstanceOf(Date);
  });

  it("INCREMENTAL with a historyId reads the changed-only delta (sinceCursor)", () => {
    const w = resolveReadWindow({
      phase: "INCREMENTAL",
      cursor: { historyId: "hist-42" },
      now: NOW,
    });
    expect(w.sinceCursor).toBe("hist-42");
    // A bounded reconcile date-window is carried so an EXPIRED cursor reconciles over a sane range.
    expect(w.after!.getTime()).toBe(NOW.getTime() - reconcileWindowDays() * 86400_000);
  });

  it("INCREMENTAL with NO historyId falls back to a bounded reconcile window (no sinceCursor)", () => {
    const w = resolveReadWindow({ phase: "INCREMENTAL", cursor: {}, now: NOW });
    expect(w.sinceCursor).toBeUndefined();
    expect(w.after!.getTime()).toBe(NOW.getTime() - reconcileWindowDays() * 86400_000);
  });

  it("BACKFILL reads strictly OLDER threads (before) capped at the page size", () => {
    const before = new Date("2026-05-01T00:00:00Z");
    const w = resolveReadWindow({ phase: "BACKFILL", cursor: {}, backfillBefore: before, now: NOW });
    expect(w.before).toEqual(before);
    expect(w.after).toBeUndefined();
    expect(w.limit).toBe(backfillPageSize());
  });

  it("RECONCILE reads a bounded full date-window", () => {
    const w = resolveReadWindow({ phase: "RECONCILE", cursor: {}, now: NOW });
    expect(w.after!.getTime()).toBe(NOW.getTime() - reconcileWindowDays() * 86400_000);
    expect(w.sinceCursor).toBeUndefined();
  });
});

describe("parseSyncCursor", () => {
  it("parses a well-formed cursor and ignores junk", () => {
    expect(parseSyncCursor({ historyId: "h1", coverageWindowStart: "2026-01-01T00:00:00Z" })).toEqual({
      historyId: "h1",
      coverageWindowStart: "2026-01-01T00:00:00Z",
    });
    expect(parseSyncCursor(null)).toEqual({});
    expect(parseSyncCursor({ historyId: 42 })).toEqual({});
  });
});

describe("buildGmailConversationSearchQuery (date window)", () => {
  it("appends after:/before: epoch-seconds clauses when a window is supplied", () => {
    const after = new Date("2026-05-01T00:00:00Z");
    const before = new Date("2026-06-01T00:00:00Z");
    const q = buildGmailConversationSearchQuery("owner@example.com", { after, before });
    expect(q).toContain(`after:${Math.floor(after.getTime() / 1000)}`);
    expect(q).toContain(`before:${Math.floor(before.getTime() / 1000)}`);
    // The mailbox membership clause is preserved.
    expect(q).toContain("from:owner@example.com");
  });

  it("emits no date clauses without a window", () => {
    const q = buildGmailConversationSearchQuery("owner@example.com");
    expect(q).not.toContain("after:");
    expect(q).not.toContain("before:");
  });
});

describe("listGmailHistoryDelta (Gmail historyId mechanics, no webhook)", () => {
  function transport(pages: Array<{ ok: boolean; status: number; data: unknown }>): GmailSearchTransport {
    let i = 0;
    return {
      searchThreads: async () => ({ ok: true, status: 200, data: { threads: [] } }),
      fetchThread: async () => ({ ok: true, status: 200, data: {} }),
      listHistory: async () => pages[i++] ?? { ok: true, status: 200, data: {} },
    };
  }

  it("collects changed thread ids + the new historyId across pages", async () => {
    const t = transport([
      {
        ok: true,
        status: 200,
        data: {
          historyId: "200",
          history: [
            { messagesAdded: [{ message: { threadId: "t-1" } }] },
            { labelsAdded: [{ message: { threadId: "t-2" } }] },
          ],
          nextPageToken: "p2",
        },
      },
      {
        ok: true,
        status: 200,
        data: { historyId: "201", history: [{ messagesAdded: [{ message: { threadId: "t-1" } }] }] },
      },
    ]);
    const result = await listGmailHistoryDelta({ accessToken: "tok", startHistoryId: "100", transport: t });
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.data.changedThreadIds.sort()).toEqual(["t-1", "t-2"]);
    expect(result.data.newHistoryId).toBe("201");
    expect(result.data.expired).toBe(false);
  });

  it("signals expired (full re-sync fallback) on a 404 startHistoryId", async () => {
    const t = transport([{ ok: false, status: 404, data: null }]);
    const result = await listGmailHistoryDelta({ accessToken: "tok", startHistoryId: "1", transport: t });
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.data.expired).toBe(true);
    expect(result.data.changedThreadIds).toEqual([]);
  });
});
