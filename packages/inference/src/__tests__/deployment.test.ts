// Deployment-mode resolver tests. resolveDeploymentMode() reads
// COBRAIN_DEPLOYMENT_MODE and decides whether the self-host gateway guard is
// armed. Default is "cloud" (the gateway works as today); "selfhost" arms the
// fail-closed guard. An unknown value is a config error and THROWS (fail-closed:
// a typo must never silently default to cloud and re-open the billed gateway).

import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { resolveDeploymentMode } from "../deployment.js";

beforeEach(() => {
  delete process.env["COBRAIN_DEPLOYMENT_MODE"];
});

afterEach(() => {
  delete process.env["COBRAIN_DEPLOYMENT_MODE"];
});

describe("resolveDeploymentMode", () => {
  it("defaults to cloud when unset", () => {
    expect(resolveDeploymentMode()).toBe("cloud");
  });

  it("defaults to cloud when empty / whitespace", () => {
    process.env["COBRAIN_DEPLOYMENT_MODE"] = "   ";
    expect(resolveDeploymentMode()).toBe("cloud");
  });

  it("returns cloud for an explicit cloud value (case-insensitive)", () => {
    process.env["COBRAIN_DEPLOYMENT_MODE"] = "CLOUD";
    expect(resolveDeploymentMode()).toBe("cloud");
  });

  it("returns selfhost for an explicit selfhost value", () => {
    process.env["COBRAIN_DEPLOYMENT_MODE"] = "selfhost";
    expect(resolveDeploymentMode()).toBe("selfhost");
  });

  it("accepts the self-host spelling", () => {
    process.env["COBRAIN_DEPLOYMENT_MODE"] = "self-host";
    expect(resolveDeploymentMode()).toBe("selfhost");
  });

  it("throws on an unknown value (fail-closed config error, never silent cloud)", () => {
    process.env["COBRAIN_DEPLOYMENT_MODE"] = "selfhosted-typo";
    expect(() => resolveDeploymentMode()).toThrow(/COBRAIN_DEPLOYMENT_MODE/);
  });
});
