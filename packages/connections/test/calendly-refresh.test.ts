import { describe, expect, it, vi, beforeEach, afterEach } from "vitest";
import { refreshCalendlyAccessToken } from "../src/oauth/refresh.js";

function jsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "content-type": "application/json" },
  });
}

const prev = {
  calendlyId: process.env["CALENDLY_CLIENT_ID"],
  calendlySecret: process.env["CALENDLY_CLIENT_SECRET"],
};

beforeEach(() => {
  process.env["CALENDLY_CLIENT_ID"] = "calendly-id";
  process.env["CALENDLY_CLIENT_SECRET"] = "calendly-secret";
});

afterEach(() => {
  if (prev.calendlyId === undefined) delete process.env["CALENDLY_CLIENT_ID"];
  else process.env["CALENDLY_CLIENT_ID"] = prev.calendlyId;
  if (prev.calendlySecret === undefined) delete process.env["CALENDLY_CLIENT_SECRET"];
  else process.env["CALENDLY_CLIENT_SECRET"] = prev.calendlySecret;
});

describe("refreshCalendlyAccessToken", () => {
  it("refreshes and returns rotated Calendly tokens", async () => {
    const calls: Array<{ url: string; body: string }> = [];
    const fetcher = vi.fn(async (url: string | URL, init?: RequestInit) => {
      calls.push({ url: String(url), body: String(init?.body) });
      return jsonResponse({
        access_token: "new-access-token",
        refresh_token: "new-refresh-token",
        expires_in: 3600,
        scope: "scheduled_events:read users:read",
      });
    }) as unknown as typeof fetch;

    const refreshed = await refreshCalendlyAccessToken({
      refreshToken: "old-refresh-token",
      fetcher,
    });

    expect(refreshed.ok).toBe(true);
    if (!refreshed.ok) return;
    expect(refreshed.data.accessToken).toBe("new-access-token");
    expect(refreshed.data.refreshToken).toBe("new-refresh-token");
    expect(refreshed.data.scopes).toEqual(["scheduled_events:read", "users:read"]);
    expect(new Date(refreshed.data.expiresAt).getTime()).toBeGreaterThan(Date.now());
    expect(calls[0]!.url).toBe("https://auth.calendly.com/oauth/token");
    expect(calls[0]!.body).toContain("grant_type=refresh_token");
    expect(calls[0]!.body).toContain("refresh_token=old-refresh-token");
    expect(calls[0]!.body).toContain("client_id=calendly-id");
    expect(calls[0]!.body).toContain("client_secret=calendly-secret");
  });
});
