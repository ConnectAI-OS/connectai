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
  DECAY,
  TIME_UNIT_MS,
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

  it("VALUE-PINNED: a known (sim, accessCount, ageDays) triple yields the exact blended score", () => {
    // A regression pin on the EXACT blend, so a future drift in the B formula or the
    // SIM_WEIGHT / ACT_WEIGHT / DECAY / TIME_UNIT_MS constants is caught (the other
    // tests only assert ORDERING). Triple: sim=0.6, accessCount=8, last access 24h ago.
    const sim = 0.6;
    const accessCount = 8;
    const ageHours = 24; // 24 TIME_UNIT_MS units (the unit is one hour)
    const lastAccessedAt = new Date(NOW.getTime() - ageHours * 60 * 60 * 1000);

    // Hand-computed with the documented formula B = ln(n) - DECAY*ln(t), where
    // t = age / TIME_UNIT_MS = 24, n = 8, DECAY = 0.5:
    //   B   = ln(8) - 0.5*ln(24)   = 2.0794415417 - 1.5890269151 = 0.4904146265
    //   sigma(B)                    = 1 / (1 + e^-0.4904146265)   = 0.6202041029
    //   final = 0.7*0.6 + 0.3*0.6202041029 = 0.42 + 0.1860612309 = 0.6060612309
    const EXPECTED_B = 0.4904146265;
    const EXPECTED_SIGMA_B = 0.6202041029;
    const EXPECTED_FINAL = 0.6060612309;

    // Guard the pinned literal against the SHIPPED constants: if a constant moves,
    // both the literal AND this recomputation move, and the assertions below catch
    // the literal drift (the literal is the immovable pin).
    expect(SIM_WEIGHT).toBeCloseTo(0.7, 12);
    expect(ACT_WEIGHT).toBeCloseTo(0.3, 12);
    expect(DECAY).toBeCloseTo(0.5, 12);
    expect(TIME_UNIT_MS).toBe(60 * 60 * 1000);

    const B = baseLevelActivation(accessCount, lastAccessedAt, NOW);
    expect(B).toBeCloseTo(EXPECTED_B, 9);
    expect(sigma(B)).toBeCloseTo(EXPECTED_SIGMA_B, 9);

    const ranked = actrRerank([{ chunkId: "pin", sim, accessCount, lastAccessedAt }], NOW);
    expect(ranked[0]!.baseLevel).toBeCloseTo(EXPECTED_B, 9);
    expect(ranked[0]!.finalScore).toBeCloseTo(EXPECTED_FINAL, 9);
  });
});
