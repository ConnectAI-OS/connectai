import { describe, it, expect, vi } from "vitest";
import { ok, err, type AppResult } from "@connectai/result";
import { lintLakeRecords } from "@connectai/connector-factory";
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
    expect(result.data.records).toHaveLength(1);
    const record = result.data.records[0]!;

    expect(record.connectorId).toBe("google-calendar");
    expect(record.kind).toBe("calendar.event");
    expect(record.breadcrumb.provider).toBe("GOOGLE_CALENDAR");
    expect(record.breadcrumb.externalId).toBe(EVENT_ID);
    expect(record.breadcrumb.permalink).toBe(HTML_LINK);
    expect(record.occurredAt).toBeInstanceOf(Date);

    // GOVERNED-RAW: the raw title + description ARE carried durably, but ONLY on rawChunks. So we scan
    // the record with rawChunks EXCLUDED and confirm no raw survives in any NON-rawChunks field. The
    // attendee displayName may surface ONLY as the carve-out participants[].label (section 2); the
    // email is NOT the label here (a displayName is present) so it stays absent entirely.
    const { rawChunks, ...nonRaw } = record;
    const serialized = JSON.stringify(nonRaw);
    expect(serialized).not.toContain(RAW_DESCRIPTION);
    expect(serialized).not.toContain(RAW_TITLE);
    expect(serialized).not.toContain(ATTENDEE_EMAIL);
    // The raw title + description ARE recoverable from the governed rawChunks carrier.
    expect(JSON.stringify(rawChunks)).toContain(RAW_TITLE);
    expect(JSON.stringify(rawChunks)).toContain(RAW_DESCRIPTION);
    // The display name is confined to the carve-out label; it must not appear in derived / breadcrumb.
    expect(record.derived).not.toContain(ATTENDEE_NAME);
    expect(JSON.stringify(record.breadcrumb)).not.toContain(ATTENDEE_NAME);
    const attendeeRef = (record.participants ?? []).find((p) => p.label === ATTENDEE_NAME);
    expect(attendeeRef?.label).toBe(ATTENDEE_NAME);

    expect(record.derived.length).toBeGreaterThan(0);
    if (record.participantsHash) {
      expect(record.participantsHash).toMatch(/^[a-f0-9]{64}$/);
      expect(record.participantsHash).not.toContain(ATTENDEE_NAME);
    }
  });
});

describe("CalendarConnector.read (governed raw)", () => {
  it("emits the event title + description on rawChunks (recoverable) and NOWHERE else", async () => {
    const connector = new CalendarConnector({
      repository: mockRepository(),
      transport: mockListTransport(),
    });

    const result = await connector.read({
      kind: "calendar.event",
      workspaceId: "ws-1",
      providerAccountId: "pa-1",
    });
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    const record = result.data.records[0]!;

    // GOVERNED-RAW: the raw title + description ARE carried durably, but ONLY on rawChunks.
    const { rawChunks, ...nonRaw } = record;
    expect(rawChunks).toBeDefined();
    expect(rawChunks!.length).toBeGreaterThanOrEqual(1);
    const reconstructed = rawChunks!.map((c) => c.text).join("");
    expect(reconstructed).toContain(RAW_TITLE);
    expect(reconstructed).toContain(RAW_DESCRIPTION);
    rawChunks!.forEach((c, i) => expect(c.seq).toBe(i));

    // The raw title + description appear NOWHERE outside rawChunks (derived/breadcrumb/participants).
    const serializedNonRaw = JSON.stringify(nonRaw);
    expect(serializedNonRaw).not.toContain(RAW_DESCRIPTION);
    expect(serializedNonRaw).not.toContain(RAW_TITLE);
    expect(serializedNonRaw).not.toContain(ATTENDEE_EMAIL);
  });

  it("emits an empty rawChunks array when the event carries no title or description", async () => {
    const transport: CalendarTransport = {
      listEvents: async () => ({
        ok: true,
        status: 200,
        data: {
          items: [
            {
              id: "evt-bare",
              // No summary, no description.
              start: { dateTime: "2026-06-15T15:00:00Z" },
              end: { dateTime: "2026-06-15T16:00:00Z" },
            },
          ],
        },
      }),
      insertEvent: async () => ({ ok: true, status: 200, data: {} }),
    };
    const connector = new CalendarConnector({ repository: mockRepository(), transport });
    const result = await connector.read({
      kind: "calendar.event",
      workspaceId: "ws-1",
      providerAccountId: "pa-1",
    });
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.data.records[0]!.rawChunks).toEqual([]);
  });

  it("the privacy lint PASSES raw-in-rawChunks but REDS raw planted in derived (negative control)", async () => {
    const connector = new CalendarConnector({
      repository: mockRepository(),
      transport: mockListTransport(),
    });
    const result = await connector.read({
      kind: "calendar.event",
      workspaceId: "ws-1",
      providerAccountId: "pa-1",
    });
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    const record = result.data.records[0]!;

    // The lint passes this governed-raw record (raw only in rawChunks) even with the raw description
    // declared as a known-forbidden string. participants is out of the lint allowlist (S2 scope), so
    // strip it to isolate the rawChunks-vs-derived control.
    const lintable = { ...record };
    delete lintable.participants;
    const lint = lintLakeRecords([lintable], {
      knownForbiddenStrings: [RAW_DESCRIPTION, RAW_TITLE],
    });
    expect(lint).toHaveLength(0);

    // NEGATIVE CONTROL: plant the raw description into derived -> the lint reds derived.
    const leaked = { ...lintable, derived: `Leaked: ${RAW_DESCRIPTION}` };
    const violations = lintLakeRecords([leaked], { knownForbiddenStrings: [RAW_DESCRIPTION] });
    expect(violations.map((v) => v.rule)).toContain("VERBATIM_LEAK");
    expect(violations.some((v) => v.field === "derived")).toBe(true);
  });
});

describe("CalendarConnector.read (participants)", () => {
  it("emits organizer ORIGINATOR + attendee PARTICIPANT edges with owner-side flag and no raw PII", async () => {
    const ORGANIZER_EMAIL = "owner@cobrain.example";
    const transport: CalendarTransport = {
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
              organizer: { email: ORGANIZER_EMAIL, displayName: "Owner Person" },
              attendees: [
                { email: ATTENDEE_EMAIL, displayName: ATTENDEE_NAME },
                { email: "bob.attendee@example.com" },
                // The organizer is also listed as an attendee: must dedupe to ORIGINATOR.
                { email: ORGANIZER_EMAIL },
              ],
            },
          ],
        },
      }),
      insertEvent: async () => ({ ok: true, status: 200, data: {} }),
    };
    const connector = new CalendarConnector({
      repository: mockRepository(),
      transport,
      resolveOwnerIdentity: async () => ORGANIZER_EMAIL,
    });

    const result = await connector.read({
      kind: "calendar.event",
      workspaceId: "ws-1",
      providerAccountId: "pa-1",
    });

    expect(result.ok).toBe(true);
    if (!result.ok) return;
    const record = result.data.records[0]!;
    const participants = record.participants ?? [];

    // organizer -> ORIGINATOR, owner-side true; deduped (the organizer-as-attendee collapses).
    const originators = participants.filter((p) => p.role === "ORIGINATOR");
    expect(originators).toHaveLength(1);
    expect(originators[0]!.isOwnerSide).toBe(true);

    // the two non-owner attendees -> PARTICIPANT, owner-side false.
    const attendees = participants.filter((p) => p.role === "PARTICIPANT");
    expect(attendees).toHaveLength(2);
    expect(attendees.every((p) => p.isOwnerSide === false)).toBe(true);

    for (const p of participants) {
      expect(p.handle).toMatch(/^[a-f0-9]{64}$/);
      // The opaque handle never leaks a raw identity (database rules section 2).
      expect(p.handle).not.toContain(ATTENDEE_EMAIL);
      expect(p.handle).not.toContain(ATTENDEE_NAME);
      expect(p.handle).not.toContain(ORGANIZER_EMAIL);
    }

    // GOVERNED-RAW: raw title + description live ONLY in rawChunks. Scan the NON-rawChunks subtree for
    // the leak controls. The display-label carve-out (section 2) permits a name OR a bare email ONLY as
    // participants[].label: here the organizer + named attendee surface their displayName, and the
    // bare-email attendee surfaces the email as its label (the email IS the label when no displayName).
    const { rawChunks, ...nonRaw } = record;
    const serialized = JSON.stringify(nonRaw);
    expect(serialized).not.toContain(RAW_DESCRIPTION);
    expect(serialized).not.toContain(RAW_TITLE);
    // The raw title + description ARE recoverable from the governed rawChunks carrier.
    expect(JSON.stringify(rawChunks)).toContain(RAW_TITLE);
    expect(JSON.stringify(rawChunks)).toContain(RAW_DESCRIPTION);
    // Emails carried alongside a displayName are NOT the label and must stay absent entirely.
    expect(serialized).not.toContain(ATTENDEE_EMAIL);
    expect(serialized).not.toContain(ORGANIZER_EMAIL);
    // Names / the bare email may surface ONLY inside a participants[].label, never in derived /
    // breadcrumb / participantsHash.
    const labels = participants.map((p) => p.label);
    expect(labels).toContain(ATTENDEE_NAME);
    expect(labels).toContain("Owner Person");
    expect(labels).toContain("bob.attendee@example.com");
    expect(record.derived).not.toContain(ATTENDEE_NAME);
    expect(record.derived).not.toContain("Owner Person");
    expect(record.derived).not.toContain("bob.attendee");
    expect(JSON.stringify(record.breadcrumb)).not.toContain(ATTENDEE_NAME);
    if (record.participantsHash) {
      expect(record.participantsHash).not.toContain(ATTENDEE_NAME);
      expect(record.participantsHash).not.toContain("bob.attendee");
    }
  });

  it("marks no participant owner-side when no resolveOwnerIdentity hook is wired", async () => {
    const transport: CalendarTransport = {
      listEvents: async () => ({
        ok: true,
        status: 200,
        data: {
          items: [
            {
              id: "evt-no-owner",
              summary: "Sync",
              start: { dateTime: "2026-06-15T15:00:00Z" },
              end: { dateTime: "2026-06-15T16:00:00Z" },
              organizer: { email: "someone@example.com" },
              attendees: [{ email: "other@example.com" }],
            },
          ],
        },
      }),
      insertEvent: async () => ({ ok: true, status: 200, data: {} }),
    };
    const connector = new CalendarConnector({
      repository: mockRepository(),
      transport,
    });

    const result = await connector.read({
      kind: "calendar.event",
      workspaceId: "ws-1",
      providerAccountId: "pa-1",
    });
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    const participants = result.data.records[0]!.participants ?? [];
    expect(participants.length).toBeGreaterThan(0);
    expect(participants.every((p) => p.isOwnerSide === false)).toBe(true);
  });
});

describe("CalendarConnector.read (pagination)", () => {
  it("loops over nextPageToken and collects events from ALL pages", async () => {
    // Page 1 returns a nextPageToken; page 2 omits it. Both events must surface as LakeRecords.
    const listEvents = vi.fn(async (input: { pageToken?: string }) => {
      if (!input.pageToken) {
        return {
          ok: true,
          status: 200,
          data: {
            nextPageToken: "PAGE-2-TOKEN",
            items: [
              {
                id: "evt-page1",
                summary: "Page one event",
                start: { dateTime: "2026-06-10T15:00:00Z" },
                end: { dateTime: "2026-06-10T16:00:00Z" },
              },
            ],
          },
        };
      }
      expect(input.pageToken).toBe("PAGE-2-TOKEN");
      return {
        ok: true,
        status: 200,
        data: {
          items: [
            {
              id: "evt-page2",
              summary: "Page two event",
              start: { dateTime: "2026-06-20T15:00:00Z" },
              end: { dateTime: "2026-06-20T16:00:00Z" },
            },
          ],
        },
      };
    });
    const transport: CalendarTransport = {
      listEvents,
      insertEvent: async () => ({ ok: true, status: 200, data: {} }),
    };
    const connector = new CalendarConnector({
      repository: mockRepository(),
      transport,
    });

    const result = await connector.read({
      kind: "calendar.event",
      workspaceId: "ws-1",
      providerAccountId: "pa-1",
    });

    expect(listEvents).toHaveBeenCalledTimes(2);
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    const ids = result.data.records.map((r) => r.breadcrumb.externalId).sort();
    expect(ids).toEqual(["evt-page1", "evt-page2"]);
  });
});

describe("CalendarConnector.read (cancelled / malformed)", () => {
  it("does NOT emit a cancelled occurrence as a record", async () => {
    const transport: CalendarTransport = {
      listEvents: async () => ({
        ok: true,
        status: 200,
        data: {
          items: [
            {
              id: "evt-confirmed",
              status: "confirmed",
              summary: "Real event",
              start: { dateTime: "2026-06-10T15:00:00Z" },
              end: { dateTime: "2026-06-10T16:00:00Z" },
            },
            // Cancelled single-event occurrence: a tombstone with no summary/start.
            { id: "evt-cancelled", status: "cancelled" },
            // Malformed confirmed event with no start.
            { id: "evt-no-start", status: "confirmed", summary: "Missing start" },
          ],
        },
      }),
      insertEvent: async () => ({ ok: true, status: 200, data: {} }),
    };
    const connector = new CalendarConnector({
      repository: mockRepository(),
      transport,
    });

    const result = await connector.read({
      kind: "calendar.event",
      workspaceId: "ws-1",
      providerAccountId: "pa-1",
    });

    expect(result.ok).toBe(true);
    if (!result.ok) return;
    const ids = result.data.records.map((r) => r.breadcrumb.externalId);
    expect(ids).toEqual(["evt-confirmed"]);
    expect(ids).not.toContain("evt-cancelled");
    expect(ids).not.toContain("evt-no-start");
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

  it("sends an offset-less dateTime with the supplied timeZone on start and end", async () => {
    const insertEvent = vi.fn(async (input: { event: Record<string, unknown> }) => {
      void input;
      return { ok: true, status: 200, data: { id: "evt-TZ-001" } };
    });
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
      summary: "Local kickoff",
      // No 'Z' / offset: requires a timeZone.
      start: "2026-07-01T09:00:00",
      end: "2026-07-01T10:00:00",
      timeZone: "America/New_York",
    });

    expect(result.ok).toBe(true);
    if (result.ok) expect(result.data.status).toBe("SUBMITTED");
    expect(insertEvent).toHaveBeenCalledTimes(1);
    const passed = insertEvent.mock.calls[0]![0] as {
      event: { start: Record<string, unknown>; end: Record<string, unknown> };
    };
    expect(passed.event.start).toEqual({
      dateTime: "2026-07-01T09:00:00",
      timeZone: "America/New_York",
    });
    expect(passed.event.end).toEqual({
      dateTime: "2026-07-01T10:00:00",
      timeZone: "America/New_York",
    });
  });

  it("rejects an offset-less dateTime when no timeZone is supplied (no network call)", async () => {
    const insertEvent = vi.fn(async () => ({ ok: true, status: 200, data: {} }));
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
      summary: "Ambiguous",
      start: "2026-07-01T09:00:00",
      end: "2026-07-01T10:00:00",
    });

    expect(result.ok).toBe(false);
    if (!result.ok) {
      expect(result.error.code).toBe("CALENDAR_EVENT_TIMEZONE_REQUIRED");
    }
    expect(insertEvent).not.toHaveBeenCalled();
  });

  it("rejects start >= end before any network call", async () => {
    const insertEvent = vi.fn(async () => ({ ok: true, status: 200, data: {} }));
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
      summary: "Inverted",
      start: "2026-07-01T16:00:00Z",
      end: "2026-07-01T15:00:00Z",
    });

    expect(result.ok).toBe(false);
    if (!result.ok) {
      expect(result.error.code).toBe("CALENDAR_EVENT_TIME_RANGE_INVALID");
    }
    expect(insertEvent).not.toHaveBeenCalled();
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
