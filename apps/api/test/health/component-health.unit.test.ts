// S4 (TASK-4) unit tests for the component-level health aggregator.
//
// The aggregator (collectComponentHealth) takes fully-injected probes so each
// component's behavior is deterministic and the request path never touches a real
// dependency in this suite. We assert:
//   - each component reports "ok" when its probe is healthy;
//   - each component flips to "down" with a NAMED cause (not a thrown 500) when its
//     probe throws;
//   - a hung probe times out to a "down: timeout ..." cause (AC-4: flips within seconds);
//   - FAULT ISOLATION: one probe throwing still yields all five components, that one
//     "down", the others "ok", and the call resolves (never rejects);
//   - the overall status is the worst component (down > degraded > ok).
//
// No em dashes (CLAUDE.md).

import { describe, expect, it } from "vitest";
import {
  collectComponentHealth,
  type ComponentHealthProbes,
} from "../../src/application/services/health/component-health.js";

// A set of all-healthy probes; individual tests override one to fail.
function healthyProbes(): ComponentHealthProbes {
  return {
    database: async () => {},
    migrations: async () => ({ failed: 0, failedNames: [], notApplied: [] }),
    vault: async () => {},
    inference: async () => ({ mode: "local", reachable: true }),
    connectors: async () => ({ ready: 2, pending: 0, actionRequired: 0, notConnected: 0, total: 2 }),
  };
}

describe("collectComponentHealth", () => {
  it("reports overall ok with every component ok when all probes are healthy", async () => {
    const report = await collectComponentHealth(healthyProbes(), { timeoutMs: 1000 });
    expect(report.status).toBe("ok");
    const names = report.components.map((c) => c.component).sort();
    expect(names).toEqual(["connectors", "database", "inference", "migrations", "vault"]);
    for (const c of report.components) {
      expect(c.status).toBe("ok");
      expect(typeof c.detail).toBe("string");
      expect(c.detail.length).toBeGreaterThan(0);
      expect(typeof c.latencyMs).toBe("number");
    }
    expect(typeof report.checkedAt).toBe("string");
  });

  it("flips database to down with a NAMED cause when the db probe throws (no 500)", async () => {
    const probes = healthyProbes();
    probes.database = async () => {
      throw new Error("connection refused 127.0.0.1:5432");
    };
    const report = await collectComponentHealth(probes, { timeoutMs: 1000 });
    const db = report.components.find((c) => c.component === "database");
    expect(db?.status).toBe("down");
    // The named cause is carried in plain language, not swallowed into a generic 500.
    expect(db?.detail).toContain("connection refused");
    // The overall verdict is down because a core component is down.
    expect(report.status).toBe("down");
  });

  it("flips vault to down with a named cause when the vault probe throws", async () => {
    const probes = healthyProbes();
    probes.vault = async () => {
      throw new Error("vault transport error: ECONNREFUSED");
    };
    const report = await collectComponentHealth(probes, { timeoutMs: 1000 });
    const vault = report.components.find((c) => c.component === "vault");
    expect(vault?.status).toBe("down");
    expect(vault?.detail).toContain("ECONNREFUSED");
  });

  it("flips inference to down with a named cause when the inference probe reports unreachable", async () => {
    const probes = healthyProbes();
    probes.inference = async () => ({ mode: "local", reachable: false, detail: "ollama did not respond at http://localhost:11434" });
    const report = await collectComponentHealth(probes, { timeoutMs: 1000 });
    const inf = report.components.find((c) => c.component === "inference");
    expect(inf?.status).toBe("down");
    expect(inf?.detail).toContain("ollama did not respond");
  });

  it("test-2: a THROWING inference probe (bad deployment mode) flips inference to down with a named cause", async () => {
    const probes = healthyProbes();
    probes.inference = async () => {
      throw new Error('COBRAIN_DEPLOYMENT_MODE has an unrecognized value "bogus"');
    };
    const report = await collectComponentHealth(probes, { timeoutMs: 1000 });
    const inf = report.components.find((c) => c.component === "inference");
    expect(inf?.status).toBe("down");
    expect(inf?.detail).toContain("COBRAIN_DEPLOYMENT_MODE");
    expect(report.status).toBe("down");
  });

  it("times out a hung probe to a down: timeout cause within the budget", async () => {
    const probes = healthyProbes();
    probes.database = () => new Promise(() => {}); // never resolves
    const start = Date.now();
    const report = await collectComponentHealth(probes, { timeoutMs: 100 });
    const elapsed = Date.now() - start;
    const db = report.components.find((c) => c.component === "database");
    expect(db?.status).toBe("down");
    expect(db?.detail.toLowerCase()).toContain("timeout");
    // The whole endpoint resolves promptly (a hung dep degrades, does not hang).
    expect(elapsed).toBeLessThan(2000);
  });

  it("is fault-isolated: one probe throwing still returns all components, that one down, others ok", async () => {
    const probes = healthyProbes();
    probes.migrations = async () => {
      throw new Error("relation _prisma_migrations does not exist");
    };
    const report = await collectComponentHealth(probes, { timeoutMs: 1000 });
    expect(report.components).toHaveLength(5);
    const mig = report.components.find((c) => c.component === "migrations");
    expect(mig?.status).toBe("down");
    expect(mig?.detail).toContain("_prisma_migrations");
    for (const c of report.components) {
      if (c.component !== "migrations") expect(c.status).toBe("ok");
    }
    expect(report.status).toBe("down");
  });

  it("cor-1: reports migrations DOWN (not degraded) when a migration is not yet applied, named", async () => {
    const probes = healthyProbes();
    probes.migrations = async () => ({ failed: 0, failedNames: [], notApplied: ["20260610_add_thing"] });
    const report = await collectComponentHealth(probes, { timeoutMs: 1000 });
    const mig = report.components.find((c) => c.component === "migrations");
    // The common drift (a shipped migration never applied) is DOWN, not a silent ok.
    expect(mig?.status).toBe("down");
    expect(mig?.detail).toContain("not applied");
    expect(mig?.detail).toContain("20260610_add_thing");
    expect(report.status).toBe("down");
  });

  it("cor-1: reports migrations down when a migration failed mid-apply, named", async () => {
    const probes = healthyProbes();
    probes.migrations = async () => ({ failed: 1, failedNames: ["20260601_init"], notApplied: [] });
    const report = await collectComponentHealth(probes, { timeoutMs: 1000 });
    const mig = report.components.find((c) => c.component === "migrations");
    expect(mig?.status).toBe("down");
    expect(mig?.detail).toContain("failed");
    expect(mig?.detail).toContain("20260601_init");
    expect(report.status).toBe("down");
  });

  it("reports connectors degraded when a connection needs attention (ACTION_REQUIRED)", async () => {
    const probes = healthyProbes();
    probes.connectors = async () => ({ ready: 1, pending: 0, actionRequired: 1, notConnected: 0, total: 2 });
    const report = await collectComponentHealth(probes, { timeoutMs: 1000 });
    const conn = report.components.find((c) => c.component === "connectors");
    expect(conn?.status).toBe("degraded");
    expect(conn?.detail).toContain("action required");
    expect(report.status).toBe("degraded");
  });

  it("cor-5: connectors ratio EXCLUDES not-connected rows from the denominator", async () => {
    const probes = healthyProbes();
    // 1 ready, 2 never-connected catalog entries. The ratio must read 1/1 (attempted),
    // NOT a misleading 1/3, and the not-connected count is named separately.
    probes.connectors = async () => ({ ready: 1, pending: 0, actionRequired: 0, notConnected: 2, total: 3 });
    const report = await collectComponentHealth(probes, { timeoutMs: 1000 });
    const conn = report.components.find((c) => c.component === "connectors");
    expect(conn?.status).toBe("ok");
    expect(conn?.detail).toContain("1/1");
    expect(conn?.detail).not.toContain("1/3");
    expect(conn?.detail).toContain("2 not connected");
  });

  it("reports connectors ok (with a named detail) when nothing is connected", async () => {
    const probes = healthyProbes();
    probes.connectors = async () => ({ ready: 0, pending: 0, actionRequired: 0, notConnected: 0, total: 0 });
    const report = await collectComponentHealth(probes, { timeoutMs: 1000 });
    const conn = report.components.find((c) => c.component === "connectors");
    expect(conn?.status).toBe("ok");
    expect(conn?.detail.toLowerCase()).toContain("no connectors");
  });

  it("reports inference mode in the detail for a healthy byo provider", async () => {
    const probes = healthyProbes();
    probes.inference = async () => ({ mode: "byo", reachable: true });
    const report = await collectComponentHealth(probes, { timeoutMs: 1000 });
    const inf = report.components.find((c) => c.component === "inference");
    expect(inf?.status).toBe("ok");
    expect(inf?.detail.toLowerCase()).toContain("byo");
  });
});
