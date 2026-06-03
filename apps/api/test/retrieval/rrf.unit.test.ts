// Unit: Reciprocal Rank Fusion (pure, DB-free).

import { describe, expect, it } from "vitest";
import { reciprocalRankFusion } from "../../src/application/services/retrieval/rrf.js";

describe("reciprocalRankFusion", () => {
  it("a candidate ranked high in BOTH legs outranks one ranked high in only one", () => {
    // dense: A best, then B, then C. lexical: B best, then A, then D.
    // A appears at rank 0 and rank 1; B at rank 1 and rank 0 -> A and B both
    // score in both legs. C and D appear in only one leg each. So A and B must
    // outrank C and D.
    const dense = ["A", "B", "C"];
    const lexical = ["B", "A", "D"];
    const fused = reciprocalRankFusion([dense, lexical], { k: 60 });
    const order = fused.map((f) => f.id);

    expect(order.slice(0, 2).sort()).toEqual(["A", "B"]);
    expect(order.indexOf("A")).toBeLessThan(order.indexOf("C"));
    expect(order.indexOf("A")).toBeLessThan(order.indexOf("D"));
    expect(order.indexOf("B")).toBeLessThan(order.indexOf("C"));
    expect(order.indexOf("B")).toBeLessThan(order.indexOf("D"));
  });

  it("computes scores as the sum of 1/(k+rank) across lists", () => {
    const fused = reciprocalRankFusion([["A", "B"], ["A"]], { k: 10 });
    const a = fused.find((f) => f.id === "A");
    const b = fused.find((f) => f.id === "B");
    // A: rank 0 in both lists -> 1/10 + 1/10 = 0.2. B: rank 1 in one -> 1/11.
    expect(a?.score).toBeCloseTo(0.2, 10);
    expect(b?.score).toBeCloseTo(1 / 11, 10);
    expect(fused[0]?.id).toBe("A");
  });

  it("dedups by id and truncates to topK", () => {
    const fused = reciprocalRankFusion(
      [["A", "B", "C", "D"], ["A", "B"]],
      { k: 60, topK: 2 },
    );
    expect(fused).toHaveLength(2);
    expect(new Set(fused.map((f) => f.id)).size).toBe(2);
    expect(fused.map((f) => f.id)).toEqual(["A", "B"]);
  });

  it("breaks score ties deterministically by first appearance", () => {
    // X and Y each appear once at rank 0 in their own list -> equal score.
    // X appears first overall, so it wins the tie.
    const fused = reciprocalRankFusion([["X"], ["Y"]], { k: 60 });
    expect(fused.map((f) => f.id)).toEqual(["X", "Y"]);
  });

  it("rejects a non-positive k", () => {
    expect(() => reciprocalRankFusion([["A"]], { k: 0 })).toThrow(/k must be > 0/);
  });
});
