// Unit: the Calendar raw->derived synthesizer is the durable-boundary enforcer
// (M6). Proves the derived line is non-verbatim + stripEmails-guarded, and the
// cache-backed connector synthesize never echoes a raw title/description/attendee
// address even when the model leaks one (defense in depth). No DB, no Ollama.

import { describe, expect, it } from "vitest";
import { ok, type AppResult } from "@connectai/result";
import {
  makeOllamaCalendarSynthesize,
  precomputeCalendarSynthesisCache,
  calendarEventKey,
  type CalendarListTransport,
} from "../../src/application/services/ingest/calendar-synthesize.js";

const RAW_TITLE = "Acme x Initech secret pricing call";
const RAW_DESCRIPTION = "Confirm the discounted price of $42,000 for the renewal.";
const RAW_ATTENDEE_EMAIL = "bob.vendor@initech.example.com";

function transportWithOneEvent(): CalendarListTransport {
  return {
    async listEvents() {
      return {
        ok: true,
        status: 200,
        data: {
          items: [
            {
              id: "evt-1",
              status: "confirmed",
              summary: RAW_TITLE,
              description: RAW_DESCRIPTION,
              start: { dateTime: "2026-06-20T15:00:00Z" },
              end: { dateTime: "2026-06-20T16:00:00Z" },
              attendees: [{ email: RAW_ATTENDEE_EMAIL, displayName: "Bob Vendor" }],
            },
          ],
        },
      };
    },
  };
}

describe("calendar synthesize (durable-boundary enforcer)", () => {
  it("the async synthesizer returns a derived, no-PII, email-stripped line", async () => {
    // A model that (mis)behaves: it tries to leak the raw title + an email address.
    const leakyDispatch = async (): Promise<AppResult<{ finalText: string }>> =>
      ok({ finalText: `Discussion of ${RAW_TITLE} with ${RAW_ATTENDEE_EMAIL}.` });
    const cal = makeOllamaCalendarSynthesize({ workspaceId: "ws", dispatch: leakyDispatch });
    const derived = await cal.synthesizeAsync({
      title: RAW_TITLE,
      description: RAW_DESCRIPTION,
      start: "2026-06-20T15:00:00Z",
      end: "2026-06-20T16:00:00Z",
      attendeeCount: 1,
    });
    // The email is stripped (defense in depth). No raw address survives.
    expect(derived).not.toContain(RAW_ATTENDEE_EMAIL);
    expect(derived).toContain("[contact]");
  });

  it("precompute + cached sync reader: the connector sees a non-verbatim, no-PII line", async () => {
    // A well-behaved model returns a clean derived summary.
    const goodDispatch = async (): Promise<AppResult<{ finalText: string }>> =>
      ok({ finalText: "A vendor pricing call is scheduled to align on renewal terms." });
    const cal = makeOllamaCalendarSynthesize({ workspaceId: "ws", dispatch: goodDispatch });
    const cache = await precomputeCalendarSynthesisCache({
      transport: transportWithOneEvent(),
      accessToken: "tok",
      synthesizeAsync: cal.synthesizeAsync,
    });
    const sync = cal.toSync(cache);
    const line = sync({
      title: RAW_TITLE,
      description: RAW_DESCRIPTION,
      start: "2026-06-20T15:00:00Z",
      end: "2026-06-20T16:00:00Z",
      attendeeCount: 1,
    });
    expect(line).toBe("A vendor pricing call is scheduled to align on renewal terms.");
    // Never the raw title / description / attendee.
    expect(line).not.toContain(RAW_TITLE);
    expect(line).not.toContain(RAW_DESCRIPTION);
    expect(line).not.toContain(RAW_ATTENDEE_EMAIL);
  });

  it("a cache MISS falls back to a no-PII count summary (never raw)", () => {
    const cal = makeOllamaCalendarSynthesize({
      workspaceId: "ws",
      dispatch: async () => ok({ finalText: "x" }),
    });
    const sync = cal.toSync(new Map()); // empty cache -> every call misses
    const line = sync({
      title: RAW_TITLE,
      description: RAW_DESCRIPTION,
      start: "2026-06-20T15:00:00Z",
      end: null,
      attendeeCount: 2,
    });
    expect(line).not.toContain(RAW_TITLE);
    expect(line).not.toContain(RAW_DESCRIPTION);
    expect(line.toLowerCase()).toContain("calendar event");
  });

  it("the event key is stable across precompute + the connector's read", () => {
    const raw = { title: RAW_TITLE, description: RAW_DESCRIPTION, start: "2026-06-20T15:00:00Z", end: null, attendeeCount: 1 };
    expect(calendarEventKey(raw)).toBe(calendarEventKey({ ...raw, description: "different notes" }));
  });
});
