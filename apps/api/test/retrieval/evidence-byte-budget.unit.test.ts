// Unit (S2): the post-expand evidence-byte budget. A PURE helper so the budgeting boundary is
// hermetically testable: recall applies it to the final passages so the wider candidate set cannot
// blow up compose input. Drops lowest-ranked WHOLE passages to fit; truncates a single oversized
// leading passage byte-safely (never returns zero passages for a non-empty input); preserves order
// and every kept passage's non-text fields.
import { describe, it, expect } from "vitest";
import { enforceEvidenceByteBudget } from "../../src/application/services/retrieval/hybrid-search.js";

const bytes = (s: string): number => Buffer.byteLength(s, "utf8");

function p(id: string, text: string): { chunkId: string; text: string; sim: number } {
  return { chunkId: id, text, sim: 0.5 };
}

describe("enforceEvidenceByteBudget", () => {
  it("returns ALL passages unchanged when their total text is within budget", () => {
    const rows = [p("a", "alpha"), p("b", "bravo"), p("c", "charlie")];
    const total = rows.reduce((n, r) => n + bytes(r.text), 0);
    const kept = enforceEvidenceByteBudget(rows, total + 10);
    expect(kept).toEqual(rows);
  });

  it("drops lowest-ranked WHOLE passages from the tail to fit the budget", () => {
    const rows = [p("a", "aaaa"), p("b", "bbbb"), p("c", "cccc")]; // 4 bytes each
    // Budget fits exactly two passages (8 bytes), not the third.
    const kept = enforceEvidenceByteBudget(rows, 8);
    expect(kept.map((r) => r.chunkId)).toEqual(["a", "b"]);
    // Every kept passage is intact (non-text fields preserved, order preserved).
    expect(kept[0]).toEqual(rows[0]);
    expect(kept[1]).toEqual(rows[1]);
  });

  it("truncates a single leading passage that ALONE exceeds the budget (never returns zero)", () => {
    const rows = [p("big", "x".repeat(100)), p("b", "bravo")];
    const kept = enforceEvidenceByteBudget(rows, 20);
    expect(kept).toHaveLength(1);
    expect(kept[0]!.chunkId).toBe("big");
    expect(bytes(kept[0]!.text)).toBeLessThanOrEqual(20);
    expect(kept[0]!.text.length).toBeGreaterThan(0);
    // Non-text fields of the truncated passage are preserved.
    expect(kept[0]!.sim).toBe(0.5);
  });

  it("truncates byte-safely for multibyte UTF-8 (never splits a codepoint, stays within budget)", () => {
    // Each "e" with combining acute is multi-byte; ensure we never exceed the byte budget nor emit a
    // lone surrogate / broken codepoint.
    const rows = [p("u", "café-".repeat(20))]; // 'é' is 2 bytes in UTF-8
    const kept = enforceEvidenceByteBudget(rows, 15);
    expect(kept).toHaveLength(1);
    expect(bytes(kept[0]!.text)).toBeLessThanOrEqual(15);
    // The truncated string round-trips through UTF-8 without replacement chars from a split codepoint.
    expect(kept[0]!.text).toBe(Buffer.from(kept[0]!.text, "utf8").toString("utf8"));
  });

  it("treats a non-positive budget as DISABLED (returns all passages)", () => {
    const rows = [p("a", "aaaa"), p("b", "bbbb")];
    expect(enforceEvidenceByteBudget(rows, 0)).toEqual(rows);
    expect(enforceEvidenceByteBudget(rows, -1)).toEqual(rows);
  });

  it("returns [] for an empty input (no crash)", () => {
    expect(enforceEvidenceByteBudget([], 100)).toEqual([]);
  });
});
