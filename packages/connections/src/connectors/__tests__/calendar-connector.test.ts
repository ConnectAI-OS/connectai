import { describe, it, expect, vi } from "vitest";
import { ok, err, type AppResult } from "@cobrain/result";
import { CalendarConnector } from "../calendar-connector.js";
import type { CalendarTransport } from "../calendar/transport.js";

// Raw PII that must be dropped from a calendar LakeRecord (database rules section 2).
const RAW_DESCRIPTION = "Bring the signed NDA and the $4.2M wire instructions.";
const RAW_TITLE = "ACME merger signing";
const ATTENDEE_EMAIL = "alice.insider@acme.example";
const ATTENDEE_NAME = "Alice Insider";
const EVENT_ID = "evt-CAL-555";
const HTML_LINK = "https://calendar.google.com/event?eid=evt-CAL-555";

function mockRepository() {
  return {
    getAccountAccessToken: async (): Promise<AppResult<string>> => ok("access-token-stub"),
  };
}

function mockListTransport(): CalendarTransport {
  return {
    listEvents: async () => ({
      ok: true,
      status: 200,
      data: {
        items: [
          {
            id: EVENT_ID,
            summary: RAW_TITLE,
            description: RAW_DESCRIPTION,
            htmlLink: HTML_LINK,
            start: { dateTime: "2026-06-15T15:00:00Z" },
            end: { dateTime: "2026-06-15T16:00:00Z" },
            attendees: [
              { email: ATTENDEE_EMAIL, displayName: ATTENDEE_NAME },
              { email: "owner@cobrain.example" },
            ],
          },
        ],
      },
    }),
    insertEvent: async () => ({ ok: true, status: 200, data: {} }),
  };
}

describe("CalendarConnector.read (privacy)", () => {
  it("maps events to LakeRecords with breadcrumb and drops raw description / attendee PII", async () => {
    const connector = new CalendarConnector({
      repository: mockRepository(),
      transport: mockListTransport(),
    });

    const result = await connector.read({
      kind: "calendar.event",
      workspaceId: "ws-1",
      providerAccountId: "pa-1",
      timeMin: "2026-06-01T00:00:00Z",
      timeMax: "2026-06-30T00:00:00Z",
    });

    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.data).toHaveLength(1);
    const record = result.data[0]!;

    expect(record.connectorId).toBe("google-calendar");
    expect(record.kind).toBe("calendar.event");
    expect(record.breadcrumb.provider).toBe("GOOGLE_CALENDAR");
    expect(record.breadcrumb.externalId).toBe(EVENT_ID);
    expect(record.breadcrumb.permalink).toBe(HTML_LINK);
    expect(record.occurredAt).toBeInstanceOf(Date);

    const serialized = JSON.stringify(record);
    expect(serialized).not.toContain(RAW_DESCRIPTION);
    expect(serialized).not.toContain(RAW_TITLE);
    expect(serialized).not.toContain(ATTENDEE_EMAIL);
    expect(serialized).not.toContain(ATTENDEE_NAME);

    expect(record.derived.length).toBeGreaterThan(0);
    if (record.participantsHash) {
      expect(record.participantsHash).toMatch(/^[a-f0-9]{64}$/);
    }
  });
});

describe("CalendarConnector.act", () => {
  it("inserts an event and returns a SUBMITTED ActionOutcome", async () => {
    const insertEvent = vi.fn(async () => ({
      ok: true,
      status: 200,
      data: { id: "evt-NEW-001" },
    }));
    const transport: CalendarTransport = {
      listEvents: async () => ({ ok: true, status: 200, data: { items: [] } }),
      insertEvent,
    };
    const connector = new CalendarConnector({
      repository: mockRepository(),
      transport,
    });

    const result = await connector.act({
      kind: "calendar.event.create",
      workspaceId: "ws-1",
      providerAccountId: "pa-1",
      summary: "Kickoff",
      start: "2026-07-01T15:00:00Z",
      end: "2026-07-01T16:00:00Z",
      attendees: ["owner@cobrain.example"],
    });

    expect(insertEvent).toHaveBeenCalledTimes(1);
    expect(result.ok).toBe(true);
    if (result.ok) {
      expect(result.data.status).toBe("SUBMITTED");
      expect(result.data.externalId).toBe("evt-NEW-001");
    }
  });

  it("returns FAILED (not a thrown error) when the transport rejects", async () => {
    const transport: CalendarTransport = {
      listEvents: async () => ({ ok: true, status: 200, data: { items: [] } }),
      insertEvent: async () => ({ ok: false, status: 403, data: null }),
    };
    const connector = new CalendarConnector({ repository: mockRepository(), transport });

    const result = await connector.act({
      kind: "calendar.event.create",
      workspaceId: "ws-1",
      providerAccountId: "pa-1",
      summary: "Kickoff",
      start: "2026-07-01T15:00:00Z",
      end: "2026-07-01T16:00:00Z",
    });

    expect(result.ok).toBe(true);
    if (result.ok) expect(result.data.status).toBe("FAILED");
  });
});

describe("CalendarConnector.healthCheck", () => {
  it("returns ACTION_REQUIRED on a refresh failure and HEALTHY on success", async () => {
    const failing = new CalendarConnector({
      refreshProbe: async () =>
        err({ code: "OAUTH_REFRESH_FAILED", message: "invalid_grant", statusHint: 502 }),
    });
    const failingResult = await failing.healthCheck();
    expect(failingResult.ok).toBe(true);
    if (failingResult.ok) expect(failingResult.data.state).toBe("ACTION_REQUIRED");

    const healthy = new CalendarConnector({
      refreshProbe: async () => ok("fresh-access-token"),
    });
    const healthyResult = await healthy.healthCheck();
    expect(healthyResult.ok).toBe(true);
    if (healthyResult.ok) expect(healthyResult.data.state).toBe("HEALTHY");
  });
});

describe("CalendarConnector.capabilities", () => {
  it("advertises calendar.event reads and calendar.event.create actions", () => {
    const caps = new CalendarConnector().capabilities();
    expect(caps.connectorId).toBe("google-calendar");
    expect(caps.reads).toContain("calendar.event");
    expect(caps.actions).toContain("calendar.event.create");
  });
});
