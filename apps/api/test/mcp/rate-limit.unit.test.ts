// isMcpRateLimitedPath: the allow-list boundary (only the MCP + OAuth AS surface
// is rate-limited; every other path is untouched).

import { describe, expect, it } from "vitest";
import { isMcpRateLimitedPath } from "../../src/routes/mcp/rate-limit.js";

describe("isMcpRateLimitedPath", () => {
  it("limits the MCP endpoint and the OAuth AS / discovery surface", () => {
    expect(isMcpRateLimitedPath("/mcp")).toBe(true);
    expect(isMcpRateLimitedPath("/mcp/oauth/token")).toBe(true);
    expect(isMcpRateLimitedPath("/mcp/oauth/authorize")).toBe(true);
    expect(isMcpRateLimitedPath("/.well-known/oauth-authorization-server")).toBe(true);
    expect(isMcpRateLimitedPath("/.well-known/jwks.json")).toBe(true);
  });

  it("does NOT limit the core app surface", () => {
    expect(isMcpRateLimitedPath("/health")).toBe(false);
    expect(isMcpRateLimitedPath("/auth/session")).toBe(false);
    expect(isMcpRateLimitedPath("/query")).toBe(false);
    expect(isMcpRateLimitedPath("/billing/checkout")).toBe(false);
  });
});
