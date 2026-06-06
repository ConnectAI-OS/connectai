// isMcpOriginAllowed: the MCP endpoint's DNS-rebinding Origin guard.

import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { isMcpOriginAllowed } from "../../src/routes/mcp/origin.js";

beforeEach(() => {
  process.env["NODE_ENV"] = "test";
  process.env["WEB_ORIGIN"] = "https://app.connai.dev,https://www.connai.dev";
});

afterEach(() => {
  delete process.env["WEB_ORIGIN"];
  process.env["NODE_ENV"] = "test";
});

describe("isMcpOriginAllowed", () => {
  it("allows a missing Origin (a native, non-browser client)", () => {
    expect(isMcpOriginAllowed(undefined)).toBe(true);
    expect(isMcpOriginAllowed("")).toBe(true);
  });

  it("allows an Origin on the WEB_ORIGIN allowlist", () => {
    expect(isMcpOriginAllowed("https://app.connai.dev")).toBe(true);
    expect(isMcpOriginAllowed("https://www.connai.dev")).toBe(true);
  });

  it("allows loopback origins in a dev environment (MCP Inspector / local tools)", () => {
    expect(isMcpOriginAllowed("http://localhost:6274")).toBe(true);
    expect(isMcpOriginAllowed("http://127.0.0.1:5173")).toBe(true);
  });

  it("rejects a disallowed Origin", () => {
    expect(isMcpOriginAllowed("https://evil.example")).toBe(false);
  });

  it("rejects loopback origins in production (default-deny)", () => {
    process.env["NODE_ENV"] = "production";
    expect(isMcpOriginAllowed("http://localhost:6274")).toBe(false);
    expect(isMcpOriginAllowed("http://127.0.0.1:5173")).toBe(false);
  });
});
