// Unit (S1b): the calendar read time-window now honors the sync window AND defaults the upper bound
// forward, so "what meetings are coming up?" has data. effectiveCalendarTimeWindow is pure + now-injected.
import { describe, it, expect, afterEach } from "vitest";
import { ok, type AppResult } from "@connectai/result";
import { CalendarConnector, effectiveCalendarTimeWindow } from "../calendar-connector.js";
import type { CalendarTransport } from "../calendar/transport.js";

const NOW = new Date("2026-06-10T00:00:00.000Z");
const DAY = 24 * 60 * 60 * 1000;

afterEach(() => {
  delete process.env["COBRAIN_CALENDAR_FORWARD_DAYS"];
});

describe("effectiveCalendarTimeWindow", () => {
  it("explicit timeMin/timeMax (the dev-ingest path) win over everything", () => {
    const w = effectiveCalendarTimeWindow(
      { timeMin: "2026-01-01T00:00:00.000Z", timeMax: "2026-02-01T00:00:00.000Z", window: { after: new Date("2026-05-01T00:00:00Z") } },
      NOW,
    );
    expect(w.timeMin).toBe("2026-01-01T00:00:00.000Z");
    expect(w.timeMax).toBe("2026-02-01T00:00:00.000Z");
  });

  it("uses the sync window.after/before when no explicit bounds (previously IGNORED)", () => {
    const w = effectiveCalendarTimeWindow(
      { window: { after: new Date("2026-05-01T00:00:00.000Z"), before: new Date("2026-07-01T00:00:00.000Z") } },
      NOW,
    );
    expect(w.timeMin).toBe("2026-05-01T00:00:00.000Z");
    expect(w.timeMax).toBe("2026-07-01T00:00:00.000Z");
  });

  it("DEFAULTS the upper bound forward (now + 365d) when neither timeMax nor window.before is given", () => {
    // The screenshot fix: a backward-only sync window ({ after }) now still reaches into the future.
    // S1d (broad-now, D3) widened the default to a full year forward.
    const w = effectiveCalendarTimeWindow({ window: { after: new Date("2026-05-27T00:00:00.000Z") } }, NOW);
    expect(w.timeMin).toBe("2026-05-27T00:00:00.000Z");
    expect(w.timeMax).toBe(new Date(NOW.getTime() + 365 * DAY).toISOString());
  });

  it("honors COBRAIN_CALENDAR_FORWARD_DAYS (e.g. 14) for the forward default", () => {
    process.env["COBRAIN_CALENDAR_FORWARD_DAYS"] = "14";
    const w = effectiveCalendarTimeWindow({ window: { after: new Date("2026-05-27T00:00:00.000Z") } }, NOW);
    expect(w.timeMax).toBe(new Date(NOW.getTime() + 14 * DAY).toISOString());
  });

  it("forward=0 restores backward-only (upper bound caps at now)", () => {
    process.env["COBRAIN_CALENDAR_FORWARD_DAYS"] = "0";
    const w = effectiveCalendarTimeWindow({ window: { after: new Date("2026-05-27T00:00:00.000Z") } }, NOW);
    expect(w.timeMax).toBe(NOW.toISOString());
  });

  it("omits timeMin when no explicit timeMin and no window.after (unbounded lower)", () => {
    const w = effectiveCalendarTimeWindow({}, NOW);
    expect(w.timeMin).toBeUndefined();
    expect(w.timeMax).toBe(new Date(NOW.getTime() + 365 * DAY).toISOString());
  });

  it("explicit timeMin with NO timeMax defaults the upper bound forward (per-bound precedence)", () => {
    const w = effectiveCalendarTimeWindow({ timeMin: "2026-01-01T00:00:00.000Z" }, NOW);
    expect(w.timeMin).toBe("2026-01-01T00:00:00.000Z");
    expect(w.timeMax).toBe(new Date(NOW.getTime() + 365 * DAY).toISOString());
  });

  it("window.before with no window.after sets timeMax from before and leaves timeMin unbounded (the BACKFILL shape)", () => {
    const before = new Date("2026-05-01T00:00:00.000Z");
    const w = effectiveCalendarTimeWindow({ window: { before } }, NOW);
    expect(w.timeMin).toBeUndefined();
    expect(w.timeMax).toBe(before.toISOString()); // NOT the forward default - the backward-paging phase keeps its cap
  });

  it("malformed COBRAIN_CALENDAR_FORWARD_DAYS falls back to the 365-day default", () => {
    for (const bad of ["abc", "-5", ""]) {
      process.env["COBRAIN_CALENDAR_FORWARD_DAYS"] = bad;
      const w = effectiveCalendarTimeWindow({ window: { after: new Date("2026-05-27T00:00:00.000Z") } }, NOW);
      expect(w.timeMax).toBe(new Date(NOW.getTime() + 365 * DAY).toISOString());
    }
  });
});

// Connector-integration proof: drive the REAL CalendarConnector.read with a backward-only sync window
// (what the sync window-builder produces) and a capturing transport, proving the connector now asks the
// provider for FUTURE events and ingests them (the screenshot's "upcoming meetings" gap).
const mockRepository = () => ({ getAccountAccessToken: async (): Promise<AppResult<string>> => ok("token") });

function capturingTransport(captured: { timeMin?: string; timeMax?: string }, items: unknown[]): CalendarTransport {
  return {
    listEvents: async (args: { timeMin?: string; timeMax?: string }) => {
      captured.timeMin = args.timeMin;
      captured.timeMax = args.timeMax;
      return { ok: true as const, status: 200, data: { items } };
    },
    insertEvent: async () => ({ ok: true as const, status: 200, data: {} }),
  };
}

describe("CalendarConnector.read forward window (S1b integration)", () => {
  afterEach(() => delete process.env["COBRAIN_CALENDAR_FORWARD_DAYS"]);

  it("requests a FORWARD timeMax from a backward-only sync window and ingests the future event", async () => {
    const captured: { timeMin?: string; timeMax?: string } = {};
    const future = new Date(Date.now() + 30 * DAY);
    const futureEvent = {
      id: "ev-future",
      summary: "Upcoming Board Review",
      description: "Quarterly board review.",
      htmlLink: "https://calendar.google.com/event?eid=ev-future",
      start: { dateTime: future.toISOString() },
      end: { dateTime: new Date(future.getTime() + 3600_000).toISOString() },
    };
    const connector = new CalendarConnector({ repository: mockRepository(), transport: capturingTransport(captured, [futureEvent]) });

    const result = await connector.read({
      kind: "calendar.event",
      workspaceId: "ws-1",
      providerAccountId: "pa-1",
      // The backward-only window the sync produces (no upper bound).
      window: { after: new Date(Date.now() - 14 * DAY) },
    });

    expect(result.ok).toBe(true);
    if (!result.ok) return;
    // The connector asked the provider for events INTO THE FUTURE, ~365 days out (S1d broad-now
    // default), not the old 60-day reach. Allow a 2-day slop for the real-clock now.
    expect(captured.timeMax).toBeDefined();
    const forwardDays = (new Date(captured.timeMax!).getTime() - Date.now()) / DAY;
    expect(forwardDays).toBeGreaterThan(363);
    expect(forwardDays).toBeLessThan(367);
    // The future event was ingested.
    expect(result.data.records.map((r) => r.breadcrumb.externalId)).toContain("ev-future");
  });

  it("forward=0 restores backward-only (timeMax capped at ~now, future event excluded by the provider)", async () => {
    process.env["COBRAIN_CALENDAR_FORWARD_DAYS"] = "0";
    const captured: { timeMin?: string; timeMax?: string } = {};
    const connector = new CalendarConnector({ repository: mockRepository(), transport: capturingTransport(captured, []) });
    await connector.read({
      kind: "calendar.event",
      workspaceId: "ws-1",
      providerAccountId: "pa-1",
      window: { after: new Date(Date.now() - 14 * DAY) },
    });
    expect(new Date(captured.timeMax!).getTime()).toBeLessThanOrEqual(Date.now() + 2000);
  });
});
