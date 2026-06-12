/**
 * access-tokens service wrapper tests (S11, TASK-1). The wrappers are the typed
 * seam between the Agents page and the existing /access-tokens API. They go through
 * the console `apiRequest`, which already unwraps the `{ ok, data }` envelope and
 * rides the httpOnly __session cookie (local auth, no Bearer), so these tests only
 * assert path + method + body + the returned (already-unwrapped) shape.
 *
 * No em dashes (CLAUDE.md).
 */

import { describe, it, expect, vi, beforeEach } from "vitest";

const apiRequest = vi.fn();
vi.mock("@/services/api", () => ({
  apiRequest: (...a: unknown[]) => apiRequest(...a),
}));

import {
  listAccessTokens,
  createAccessToken,
  revokeAccessToken,
} from "@/services/access-tokens";

describe("access-tokens service", () => {
  beforeEach(() => apiRequest.mockReset());

  it("listAccessTokens GETs /access-tokens and returns the tokens array", async () => {
    const tokens = [
      { id: "pat_1", label: "ci", lastUsedAt: null, createdAt: "2026-06-11T00:00:00.000Z", revokedAt: null, expiresAt: null, readCount: 0 },
    ];
    apiRequest.mockResolvedValue({ tokens });
    const out = await listAccessTokens();
    expect(apiRequest).toHaveBeenCalledWith("/access-tokens", { method: "GET" });
    expect(out).toEqual(tokens);
  });

  it("createAccessToken POSTs the label + ttlDays and returns the minted token", async () => {
    apiRequest.mockResolvedValue({ id: "pat_2", label: "agent", token: "cmcp_secret" });
    const out = await createAccessToken({ label: "agent", ttlDays: 90 });
    expect(apiRequest).toHaveBeenCalledWith("/access-tokens", {
      method: "POST",
      body: { label: "agent", ttlDays: 90 },
    });
    expect(out).toEqual({ id: "pat_2", label: "agent", token: "cmcp_secret" });
  });

  it("createAccessToken maps a null/undefined ttl to a never-expiring token (ttlDays:null)", async () => {
    apiRequest.mockResolvedValue({ id: "pat_3", label: "forever", token: "cmcp_x" });
    await createAccessToken({ label: "forever", ttlDays: null });
    expect(apiRequest).toHaveBeenCalledWith("/access-tokens", {
      method: "POST",
      body: { label: "forever", ttlDays: null },
    });
  });

  it("revokeAccessToken POSTs /access-tokens/:id/revoke and returns the revoked flag", async () => {
    apiRequest.mockResolvedValue({ revoked: true });
    const out = await revokeAccessToken("pat_1");
    expect(apiRequest).toHaveBeenCalledWith("/access-tokens/pat_1/revoke", { method: "POST" });
    expect(out).toBe(true);
  });
});
