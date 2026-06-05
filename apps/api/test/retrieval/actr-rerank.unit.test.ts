// Unit: the ACT-R re-rank blend (pure, no DB). Proves recency/frequency lifts a
// near-equal-sim candidate above a cold baseline, and that the blend weights /
// base-level activation behave as documented.

import { describe, expect, it } from "vitest";
import {
  actrRerank,
  baseLevelActivation,
  sigma,
  SIM_WEIGHT,
  ACT_WEIGHT,
} from "../../src/application/services/retrieval/actr-rerank.js";

const NOW = new Date("2026-06-05T12:00:00Z");

describe("ACT-R base-level activation", () => {
  it("a never-accessed chunk has neutral activation (sigma(B)=0.5)", () => {
    const B = baseLevelActivation(0, null, NOW);
    expect(B).toBe(0);
    expect(sigma(B)).toBeCloseTo(0.5, 6);
  });

  it("a recent + frequent chunk has higher activation than an old + rare one", () => {
    const hot = baseLevelActivation(30, new Date("2026-06-05T11:00:00Z"), NOW); // 1h ago, 30 accesses
    const cold = baseLevelActivation(1, new Date("2026-01-01T00:00:00Z"), NOW); // months ago, 1 access
    expect(hot).toBeGreaterThan(cold);
  });
});

describe("ACT-R re-rank", () => {
  it("the blend weights sum to 1 (documented invariant)", () => {
    expect(SIM_WEIGHT + ACT_WEIGHT).toBeCloseTo(1, 9);
  });

  it("recency/frequency lifts a near-equal-sim chunk above the pure-similarity baseline", () => {
    // hot has a HAIR lower sim but is recent + frequent; cold has a hair higher
    // sim but is stale + rare. Pure-sim order is [cold, hot]; ACT-R flips it.
    const cands = [
      { chunkId: "cold", sim: 0.81, accessCount: 0, lastAccessedAt: new Date("2026-01-01T00:00:00Z") },
      { chunkId: "hot", sim: 0.8, accessCount: 40, lastAccessedAt: new Date("2026-06-05T11:30:00Z") },
    ];
    // Baseline: pure similarity ranks cold first.
    const bySim = [...cands].sort((a, b) => b.sim - a.sim).map((c) => c.chunkId);
    expect(bySim).toEqual(["cold", "hot"]);
    // ACT-R: the recent/frequent hot chunk wins.
    const ranked = actrRerank(cands, NOW).map((r) => r.chunkId);
    expect(ranked[0]).toBe("hot");
  });

  it("is a stable, deterministic sort (ties break on input order)", () => {
    const cands = [
      { chunkId: "a", sim: 0.5, accessCount: 0, lastAccessedAt: null },
      { chunkId: "b", sim: 0.5, accessCount: 0, lastAccessedAt: null },
    ];
    const ranked = actrRerank(cands, NOW).map((r) => r.chunkId);
    expect(ranked).toEqual(["a", "b"]);
  });
});
