import { describe, it, expect } from "vitest";
import { evaluateCapacity, type CapacityUsage } from "./counters.js";
import type { LicenseLimits } from "./types.js";

const limits: LicenseLimits = { max_workspaces: 5, max_seats: 25, max_connectors: 10 };

describe("evaluateCapacity (block N+1, keep N)", () => {
  it("allows creating below the limit", () => {
    const usage: CapacityUsage = { workspaces: 2, seats: 10, connectors: 9 };
    expect(evaluateCapacity(limits, "connectors", usage).allowCreate).toBe(true);
  });

  it("blocks creating the N+1 item at the limit", () => {
    const usage: CapacityUsage = { workspaces: 5, seats: 25, connectors: 10 };
    const d = evaluateCapacity(limits, "connectors", usage);
    expect(d.allowCreate).toBe(false);
    expect(d.reason).toBe("at_limit");
  });

  it("never blocks reads of the existing N (over-limit only blocks new creates)", () => {
    // Already over the limit (e.g. limit lowered on renewal): existing items are
    // untouched; only the next create is blocked.
    const usage: CapacityUsage = { workspaces: 9, seats: 25, connectors: 10 };
    expect(evaluateCapacity(limits, "workspaces", usage).allowCreate).toBe(false);
  });

  it("treats a missing limits block as unmetered", () => {
    const usage: CapacityUsage = { workspaces: 999, seats: 999, connectors: 999 };
    const d = evaluateCapacity(undefined, "seats", usage);
    expect(d.allowCreate).toBe(true);
    expect(d.limit).toBeNull();
  });
});
