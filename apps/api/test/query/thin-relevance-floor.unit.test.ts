// Unit (S3, D1): the thin-relevance-floor gate logic. The router attempts a best-effort-with-caveat
// answer (instead of an honest decline) ONLY when the best-candidate relevance is at/above the floor.
// This pins the pure pieces of that gate: the max-relevance reducer (undefined when no citation carries
// a similarity) and the env-tunable floor (with the conservative 0.5 default from the design spec).
import { describe, it, expect, afterEach } from "vitest";
import {
  __bestRelevanceOf_FOR_TESTS as bestRelevanceOf,
  __thinRelevanceFloor_FOR_TESTS as thinRelevanceFloor,
  __CAVEAT_TEXT_FOR_TESTS as CAVEAT_TEXT,
} from "../../src/application/services/query/router.js";

type Cite = { id: string; statement: string; breadcrumb: unknown; relevance?: number };
const c = (id: string, relevance?: number): Cite => ({
  id,
  statement: id,
  breadcrumb: null,
  ...(relevance !== undefined ? { relevance } : {}),
});

afterEach(() => {
  delete process.env["COBRAIN_THIN_RELEVANCE_FLOOR"];
});

describe("bestRelevanceOf", () => {
  it("returns the MAX relevance over the cited set", () => {
    expect(bestRelevanceOf([c("a", 0.3), c("b", 0.72), c("c", 0.5)])).toBe(0.72);
  });

  it("returns undefined when NO citation carries a relevance (exact-lookup tools)", () => {
    expect(bestRelevanceOf([c("a"), c("b")])).toBeUndefined();
  });

  it("ignores citations without relevance and maxes over those that have it", () => {
    expect(bestRelevanceOf([c("a"), c("b", 0.41), c("c")])).toBe(0.41);
  });

  it("returns undefined for an empty set", () => {
    expect(bestRelevanceOf([])).toBeUndefined();
  });

  it("the gate: best-effort iff bestRelevance is defined AND >= the floor (else honest decline)", () => {
    const floor = thinRelevanceFloor();
    const gate = (cites: Cite[]) => {
      const best = bestRelevanceOf(cites);
      return best !== undefined && best >= floor;
    };
    expect(gate([c("a", 0.72)])).toBe(true); // relevant -> best-effort
    expect(gate([c("a", 0.3)])).toBe(false); // off-topic -> honest decline
    expect(gate([c("a")])).toBe(false); // no similarity signal -> honest decline
    expect(gate([])).toBe(false); // nothing -> honest decline
  });
});

describe("thinRelevanceFloor", () => {
  it("defaults to the conservative 0.5 (design spec)", () => {
    expect(thinRelevanceFloor()).toBe(0.5);
  });

  it("reads COBRAIN_THIN_RELEVANCE_FLOOR from env at call time", () => {
    process.env["COBRAIN_THIN_RELEVANCE_FLOOR"] = "0.35";
    expect(thinRelevanceFloor()).toBe(0.35);
  });

  it("honors a legitimate 0 from env (uses Number.isFinite, not truthiness)", () => {
    process.env["COBRAIN_THIN_RELEVANCE_FLOOR"] = "0";
    expect(thinRelevanceFloor()).toBe(0);
  });

  it("falls back to the default on a non-numeric env value", () => {
    process.env["COBRAIN_THIN_RELEVANCE_FLOOR"] = "abc";
    expect(thinRelevanceFloor()).toBe(0.5);
  });
});

describe("CAVEAT_TEXT", () => {
  it("is a fixed, non-empty, non-model-authored sentence (no em dashes)", () => {
    expect(CAVEAT_TEXT.length).toBeGreaterThan(0);
    expect(CAVEAT_TEXT).not.toContain("—");
    expect(CAVEAT_TEXT.toLowerCase()).toContain("best-effort");
  });
});
