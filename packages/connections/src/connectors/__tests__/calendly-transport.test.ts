import { describe, expect, it, vi } from "vitest";
import { createCalendlyTransport } from "../calendly/transport.js";

function jsonResponse(body: unknown, status = 200, headers?: Record<string, string>): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "content-type": "application/json", ...(headers ?? {}) },
  });
}

describe("createCalendlyTransport", () => {
  it("lists scheduled events with window bounds, auth, and Calendly pagination", async () => {
    const requests: Array<{ url: URL; auth: string | null }> = [];
    const fetcher = vi.fn(async (url: string | URL, init?: RequestInit) => {
      const parsed = new URL(String(url));
      requests.push({
        url: parsed,
        auth: (init?.headers as Record<string, string> | undefined)?.authorization ?? null,
      });
      if (parsed.pathname === "/scheduled_events" && !parsed.searchParams.get("page_token")) {
        return jsonResponse({
          collection: [
            {
              uri: "https://api.calendly.com/scheduled_events/evt-1",
              uuid: "evt-1",
              start_time: "2026-06-20T16:00:00.000Z",
            },
            {
              uri: "https://api.calendly.com/scheduled_events/evt-2",
              uuid: "evt-2",
              start_time: "2026-06-20T16:30:00.000Z",
            },
          ],
          pagination: { next_page_token: "page-2", next_page: "redacted" },
        });
      }
      if (parsed.pathname === "/scheduled_events" && parsed.searchParams.get("page_token") === "page-2") {
        return jsonResponse({
          collection: [
            {
              uri: "https://api.calendly.com/scheduled_events/evt-3",
              uuid: "evt-3",
              start_time: "2026-06-20T17:00:00.000Z",
            },
          ],
          pagination: {},
        });
      }
      throw new Error(`unexpected request ${parsed.toString()}`);
    }) as unknown as typeof fetch;

    const transport = createCalendlyTransport({
      token: "cal-token",
      fetcher,
      options: {
        userUri: "https://api.calendly.com/users/user-1",
        pageCount: 2,
      },
    });

    const result = await transport.listScheduledEvents({
      window: {
        after: new Date("2026-06-01T00:00:00.000Z"),
        before: new Date("2026-07-01T00:00:00.000Z"),
        limit: 3,
      },
    });

    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.data.items.map((item) => item.uuid)).toEqual(["evt-1", "evt-2", "evt-3"]);
    expect(result.data.nextCursor).toBe("2026-06-20T17:00:00.000Z");

    expect(requests).toHaveLength(2);
    expect(requests.every((request) => request.auth === "Bearer cal-token")).toBe(true);
    expect(requests[0]!.url.pathname).toBe("/scheduled_events");
    expect(requests[0]!.url.searchParams.get("user")).toBe("https://api.calendly.com/users/user-1");
    expect(requests[0]!.url.searchParams.get("min_start_time")).toBe("2026-06-01T00:00:00.000Z");
    expect(requests[0]!.url.searchParams.get("max_start_time")).toBe("2026-07-01T00:00:00.000Z");
    expect(requests[0]!.url.searchParams.get("count")).toBe("2");
    expect(requests[1]!.url.searchParams.get("page_token")).toBe("page-2");
  });

  it("fetches current user scope when no user or organization URI is configured", async () => {
    const paths: string[] = [];
    const fetcher = vi.fn(async (url: string | URL) => {
      const parsed = new URL(String(url));
      paths.push(parsed.pathname);
      if (parsed.pathname === "/users/me") {
        return jsonResponse({
          resource: {
            uri: "https://api.calendly.com/users/user-1",
            current_organization: "https://api.calendly.com/organizations/org-1",
          },
        });
      }
      if (parsed.pathname === "/scheduled_events") {
        expect(parsed.searchParams.get("user")).toBe("https://api.calendly.com/users/user-1");
        return jsonResponse({ collection: [], pagination: {} });
      }
      throw new Error(`unexpected request ${parsed.toString()}`);
    }) as unknown as typeof fetch;

    const transport = createCalendlyTransport({ token: "cal-token", fetcher });
    const result = await transport.listScheduledEvents({});

    expect(result.ok).toBe(true);
    expect(paths).toEqual(["/users/me", "/scheduled_events"]);
  });

  it("lists event invitees by scheduled event uuid and surfaces rate limits", async () => {
    const fetcher = vi.fn(async (url: string | URL) => {
      const parsed = new URL(String(url));
      if (parsed.pathname === "/scheduled_events/evt-1/invitees" && !parsed.searchParams.get("page_token")) {
        return jsonResponse({
          collection: [{ uri: "https://api.calendly.com/scheduled_events/evt-1/invitees/inv-1" }],
          pagination: { next_page_token: "page-2" },
        });
      }
      if (parsed.pathname === "/scheduled_events/evt-1/invitees" && parsed.searchParams.get("page_token") === "page-2") {
        return jsonResponse({
          collection: [{ uri: "https://api.calendly.com/scheduled_events/evt-1/invitees/inv-2" }],
          pagination: {},
        });
      }
      if (parsed.pathname === "/scheduled_events/evt-rate-limited/invitees") {
        return jsonResponse({ title: "Too Many Requests" }, 429, { "retry-after": "5" });
      }
      throw new Error(`unexpected request ${parsed.toString()}`);
    }) as unknown as typeof fetch;

    const transport = createCalendlyTransport({ token: "cal-token", fetcher });
    const invitees = await transport.listEventInvitees({
      eventUri: "https://api.calendly.com/scheduled_events/evt-1",
      eventUuid: "evt-1",
    });

    expect(invitees.ok).toBe(true);
    if (invitees.ok) {
      expect(invitees.data.items.map((item) => item.uri)).toEqual([
        "https://api.calendly.com/scheduled_events/evt-1/invitees/inv-1",
        "https://api.calendly.com/scheduled_events/evt-1/invitees/inv-2",
      ]);
    }

    const limited = await transport.listEventInvitees({
      eventUri: "https://api.calendly.com/scheduled_events/evt-rate-limited",
    });
    expect(limited.ok).toBe(false);
    if (!limited.ok) {
      expect(limited.error.code).toBe("CALENDLY_RATE_LIMITED");
      expect(limited.error.statusHint).toBe(429);
      expect(limited.error.details).toEqual({ retryAfter: 5 });
    }
  });
});
