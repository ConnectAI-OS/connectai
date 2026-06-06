// resolveRawEgress: the per-workspace toggle AND the prod encryption-at-rest gate.

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { resolveRawEgress, isMcpRawEgressProdEnabled } from "../../src/routes/mcp/raw-egress.js";

beforeEach(() => {
  vi.stubEnv("NODE_ENV", "test");
});
afterEach(() => {
  vi.unstubAllEnvs();
});

describe("resolveRawEgress", () => {
  it("is false whenever the workspace toggle is off, regardless of env", () => {
    expect(resolveRawEgress(false)).toBe(false);
    vi.stubEnv("NODE_ENV", "production");
    vi.stubEnv("MCP_RAW_EGRESS_PROD_ENABLED", "true");
    expect(resolveRawEgress(false)).toBe(false);
  });

  it("is true in a dev env when the workspace toggle is on (no prod gate needed)", () => {
    expect(resolveRawEgress(true)).toBe(true);
  });

  it("is false in production with the toggle on but the prod gate NOT set (derived-only default)", () => {
    vi.stubEnv("NODE_ENV", "production");
    vi.stubEnv("MCP_RAW_EGRESS_PROD_ENABLED", undefined);
    expect(resolveRawEgress(true)).toBe(false);
  });

  it("is true in production only when BOTH the toggle and the prod gate are set", () => {
    vi.stubEnv("NODE_ENV", "production");
    vi.stubEnv("MCP_RAW_EGRESS_PROD_ENABLED", "true");
    expect(resolveRawEgress(true)).toBe(true);
  });
});

describe("isMcpRawEgressProdEnabled", () => {
  it("requires exactly 'true'", () => {
    vi.stubEnv("MCP_RAW_EGRESS_PROD_ENABLED", "true");
    expect(isMcpRawEgressProdEnabled()).toBe(true);
    vi.stubEnv("MCP_RAW_EGRESS_PROD_ENABLED", "1");
    expect(isMcpRawEgressProdEnabled()).toBe(false);
    vi.stubEnv("MCP_RAW_EGRESS_PROD_ENABLED", undefined);
    expect(isMcpRawEgressProdEnabled()).toBe(false);
  });
});
