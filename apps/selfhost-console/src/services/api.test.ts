/**
 * apiRequest 401 interceptor scoping tests (CON-102, defense-in-depth for CON-99).
 *
 * The console's global 401 handler retries-once then redirects to /login, which is
 * correct for operator session-expiry but must NOT hijack a 401 from a connect /
 * validation action (a provider/credential rejection): that would discard the
 * Connections card's inline error and bounce the operator to /login.
 *
 * These tests drive `apiRequest` directly over a mocked global `fetch` and assert:
 *   - a 401 on a connect-action route (`POST /connections/token`, sovereign/*,
 *     DELETE /connections/:provider) does NOT run the re-auth hook and throws the
 *     inline ApiError instead;
 *   - a 401 on a session-scoped route (the bare `GET /connections` probe, `/auth/*`,
 *     `/me`, and any other route) still runs the hook and retries once, as today.
 *
 * No em dashes (CLAUDE.md).
 */

import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";

import { apiRequest, setOnUnauthorized, ApiError } from "@/services/api";

function jsonResponse(status: number, body: unknown): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "content-type": "application/json" },
  });
}

const fetchMock = vi.fn();

describe("apiRequest 401 interceptor scoping (CON-102)", () => {
  beforeEach(() => {
    fetchMock.mockReset();
    vi.stubGlobal("fetch", fetchMock);
  });

  afterEach(() => {
    // Clear any wired hook so one test cannot leak into the next.
    setOnUnauthorized(() => {});
    vi.unstubAllGlobals();
  });

  it("does NOT run the re-auth hook on a 401 from POST /connections/token; throws inline ApiError", async () => {
    const onUnauthorized = vi.fn();
    setOnUnauthorized(onUnauthorized);
    fetchMock.mockResolvedValueOnce(
      jsonResponse(401, {
        ok: false,
        error: { code: "paperclip_token_rejected", message: "Token rejected by provider." },
      }),
    );

    await expect(
      apiRequest("/connections/token", {
        method: "POST",
        body: { provider: "paperclip", credentials: {} },
      }),
    ).rejects.toMatchObject({ status: 401, code: "paperclip_token_rejected" });

    expect(onUnauthorized).not.toHaveBeenCalled();
    // No retry: exactly one fetch, the original request.
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it("does NOT redirect on a 401 from a sovereign connect action", async () => {
    const onUnauthorized = vi.fn();
    setOnUnauthorized(onUnauthorized);
    fetchMock.mockResolvedValueOnce(
      jsonResponse(401, { ok: false, error: { code: "sovereign_ms_mint_rejected", message: "Mint rejected." } }),
    );

    await expect(
      apiRequest("/connections/sovereign/microsoft", { method: "POST", body: {} }),
    ).rejects.toBeInstanceOf(ApiError);

    expect(onUnauthorized).not.toHaveBeenCalled();
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it("does NOT redirect on a 401 from DELETE /connections/:provider", async () => {
    const onUnauthorized = vi.fn();
    setOnUnauthorized(onUnauthorized);
    fetchMock.mockResolvedValueOnce(
      jsonResponse(401, { ok: false, error: { code: "unauthorized", message: "no" } }),
    );

    await expect(apiRequest("/connections/slack", { method: "DELETE" })).rejects.toBeInstanceOf(ApiError);

    expect(onUnauthorized).not.toHaveBeenCalled();
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it("DOES run the re-auth hook and retries once on a 401 from the bare GET /connections roster", async () => {
    const onUnauthorized = vi.fn().mockResolvedValue(undefined);
    setOnUnauthorized(onUnauthorized);
    // First call 401 (expired session) -> hook -> retry succeeds.
    fetchMock
      .mockResolvedValueOnce(jsonResponse(401, { ok: false, error: { code: "unauthorized", message: "expired" } }))
      .mockResolvedValueOnce(jsonResponse(200, { ok: true, data: { connections: [] } }));

    const out = await apiRequest<{ connections: unknown[] }>("/connections", { method: "GET" });

    expect(onUnauthorized).toHaveBeenCalledTimes(1);
    expect(fetchMock).toHaveBeenCalledTimes(2);
    expect(out).toEqual({ connections: [] });
  });

  it("DOES run the re-auth hook on a 401 from a session/auth route (/me)", async () => {
    const onUnauthorized = vi.fn().mockResolvedValue(undefined);
    setOnUnauthorized(onUnauthorized);
    fetchMock
      .mockResolvedValueOnce(jsonResponse(401, { ok: false, error: { code: "unauthorized", message: "expired" } }))
      .mockResolvedValueOnce(jsonResponse(401, { ok: false, error: { code: "unauthorized", message: "still expired" } }));

    await expect(apiRequest("/me", { method: "GET" })).rejects.toMatchObject({ status: 401 });

    // Hook fired once, retried once (the retry also 401s -> thrown).
    expect(onUnauthorized).toHaveBeenCalledTimes(1);
    expect(fetchMock).toHaveBeenCalledTimes(2);
  });
});
