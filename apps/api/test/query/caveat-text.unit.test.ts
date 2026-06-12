// Unit: the FIXED best-effort caveat sentence. (Formerly thin-relevance-floor.unit.test.ts; the absolute
// relevance-floor gate was removed in the floor rethink, see planning/specs/relevance-floor-llm-arbiter/
// DESIGN.md. The best-effort-vs-decline decision is now the compose model's INSUFFICIENT_EVIDENCE
// judgment, asserted at the router level in loop-s2.unit.test.ts; this file keeps the caveat contract.)
import { describe, it, expect } from "vitest";
import { __CAVEAT_TEXT_FOR_TESTS as CAVEAT_TEXT } from "../../src/application/services/query/router.js";

describe("CAVEAT_TEXT", () => {
  it("is a fixed, non-empty, non-model-authored sentence (no em dashes)", () => {
    expect(CAVEAT_TEXT.length).toBeGreaterThan(0);
    expect(CAVEAT_TEXT).not.toContain("—");
    expect(CAVEAT_TEXT.toLowerCase()).toContain("best-effort");
  });
});
