// Unit (S0.5): the retrieval knobs are now runtime config, not bare constants, so the recall floor
// and fan-out can be calibrated without a code edit + redeploy. Covers the default, the env override,
// the test-only override seam, and that applyDenseRelevanceFloor honors a non-default config.
import { describe, it, expect, afterEach } from "vitest";
import {
  getRetrievalConfig,
  __setRetrievalConfigForTests,
  applyDenseRelevanceFloor,
  DENSE_DISTANCE_CEILING,
  DENSE_RESCUE_DISTANCE,
  DENSE_RESCUE_TOPK,
  DEFAULT_TOPK,
  DEFAULT_EVIDENCE_BYTE_BUDGET,
} from "../../src/application/services/retrieval/hybrid-search.js";

const ENV_KEYS = [
  "COBRAIN_DENSE_CEILING",
  "COBRAIN_DENSE_RESCUE_DISTANCE",
  "COBRAIN_DENSE_RESCUE_TOPK",
  "COBRAIN_RETRIEVAL_TOPK",
  "COBRAIN_EVIDENCE_BYTE_BUDGET",
] as const;

afterEach(() => {
  __setRetrievalConfigForTests(null);
  for (const k of ENV_KEYS) delete process.env[k];
});

describe("getRetrievalConfig", () => {
  it("returns the documented defaults when nothing overrides", () => {
    expect(getRetrievalConfig()).toEqual({
      denseCeiling: DENSE_DISTANCE_CEILING,
      denseRescueDistance: DENSE_RESCUE_DISTANCE,
      denseRescueTopK: DENSE_RESCUE_TOPK,
      topK: DEFAULT_TOPK,
      evidenceByteBudget: DEFAULT_EVIDENCE_BYTE_BUDGET,
    });
  });

  it("reads the evidence-byte budget from env at call time (S2)", () => {
    process.env["COBRAIN_EVIDENCE_BYTE_BUDGET"] = "5000";
    expect(getRetrievalConfig().evidenceByteBudget).toBe(5000);
  });

  it("reads env overrides at call time (no redeploy / no module reload)", () => {
    process.env["COBRAIN_DENSE_CEILING"] = "0.6";
    process.env["COBRAIN_RETRIEVAL_TOPK"] = "20"; // distinct from DEFAULT_TOPK (12) so the env wins is observable
    const cfg = getRetrievalConfig();
    expect(cfg.denseCeiling).toBe(0.6);
    expect(cfg.topK).toBe(20);
    // Untouched knobs keep their defaults.
    expect(cfg.denseRescueDistance).toBe(DENSE_RESCUE_DISTANCE);
  });

  it("ignores a non-numeric / empty env value (falls back to default)", () => {
    process.env["COBRAIN_DENSE_CEILING"] = "not-a-number";
    process.env["COBRAIN_RETRIEVAL_TOPK"] = "";
    const cfg = getRetrievalConfig();
    expect(cfg.denseCeiling).toBe(DENSE_DISTANCE_CEILING);
    expect(cfg.topK).toBe(DEFAULT_TOPK);
  });

  it("the test override wins over env and defaults", () => {
    process.env["COBRAIN_DENSE_CEILING"] = "0.6";
    __setRetrievalConfigForTests({ denseCeiling: 0.9, topK: 3 });
    const cfg = getRetrievalConfig();
    expect(cfg.denseCeiling).toBe(0.9);
    expect(cfg.topK).toBe(3);
  });

  it("a PARTIAL override does not clear an env value on a different key", () => {
    process.env["COBRAIN_DENSE_RESCUE_DISTANCE"] = "0.85";
    __setRetrievalConfigForTests({ denseCeiling: 0.9 }); // override only one key
    const cfg = getRetrievalConfig();
    expect(cfg.denseCeiling).toBe(0.9); // from override
    expect(cfg.denseRescueDistance).toBe(0.85); // still from env
    expect(cfg.topK).toBe(DEFAULT_TOPK); // still default
  });

  it("honors a legitimate 0 from env (uses ?? not truthiness)", () => {
    process.env["COBRAIN_DENSE_RESCUE_TOPK"] = "0";
    expect(getRetrievalConfig().denseRescueTopK).toBe(0);
  });

  it("is provider-uniform today (two workspaceIds return equal config)", () => {
    // Pins the pre-per-workspace-override behavior so the follow-on is a deliberate test change.
    expect(getRetrievalConfig("ws-a")).toEqual(getRetrievalConfig("ws-b"));
  });

  it("__setRetrievalConfigForTests throws under production NODE_ENV (fail-closed boundary)", () => {
    const prev = process.env["NODE_ENV"];
    process.env["NODE_ENV"] = "production";
    try {
      expect(() => __setRetrievalConfigForTests({ topK: 1 })).toThrow(/production/);
    } finally {
      process.env["NODE_ENV"] = prev;
    }
  });
});


describe("applyDenseRelevanceFloor honors the config", () => {
  const rows = [{ distance: 0.4 }, { distance: 0.6 }, { distance: 0.8 }];

  it("default config: keeps within-ceiling + rescue, drops beyond rescue distance", () => {
    // ceiling 0.5 keeps 0.4; rescue 0.75 admits 0.6 (rank 1 < rescueTopK 8); 0.8 > 0.75 is dropped.
    const kept = applyDenseRelevanceFloor(rows).map((r) => r.distance);
    expect(kept).toEqual([0.4, 0.6]);
  });

  it("a looser config keeps more (proves the knob is live)", () => {
    const kept = applyDenseRelevanceFloor(rows, {
      denseCeiling: 0.7,
      denseRescueDistance: 0.9,
      denseRescueTopK: 4,
      topK: 8,
    }).map((r) => r.distance);
    expect(kept).toEqual([0.4, 0.6, 0.8]);
  });
});
