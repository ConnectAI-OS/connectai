// The MCP dev-token backdoor must never silently ship: buildServer REFUSES TO
// BOOT when MCP_DEV_TOKEN is set outside a recognized dev environment (mirrors the
// COBRAIN_DEV_STUB_ACT guard). In a dev environment, the same env is allowed.

import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { buildServer } from "../../src/index.js";

let savedNodeEnv: string | undefined;
let savedToken: string | undefined;

beforeEach(() => {
  savedNodeEnv = process.env["NODE_ENV"];
  savedToken = process.env["MCP_DEV_TOKEN"];
});

afterEach(() => {
  if (savedNodeEnv === undefined) delete process.env["NODE_ENV"];
  else process.env["NODE_ENV"] = savedNodeEnv;
  if (savedToken === undefined) delete process.env["MCP_DEV_TOKEN"];
  else process.env["MCP_DEV_TOKEN"] = savedToken;
});

describe("MCP_DEV_TOKEN boot guard", () => {
  it("refuses to boot when MCP_DEV_TOKEN is set in a non-dev environment", () => {
    process.env["NODE_ENV"] = "production";
    process.env["MCP_DEV_TOKEN"] = "leaked-into-prod";
    expect(() => buildServer()).toThrow(/MCP_DEV_TOKEN/);
  });

  it("refuses to boot when NODE_ENV is unset (default-deny) and MCP_DEV_TOKEN is set", () => {
    delete process.env["NODE_ENV"];
    process.env["MCP_DEV_TOKEN"] = "leaked";
    expect(() => buildServer()).toThrow(/refusing to start/);
  });

  it("boots fine in a dev environment with MCP_DEV_TOKEN set", () => {
    process.env["NODE_ENV"] = "test";
    process.env["MCP_DEV_TOKEN"] = "dev-token";
    const app = buildServer();
    expect(app).toBeTruthy();
  });
});
