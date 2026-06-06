// PARENT RETRIEVAL (S8): unit tests for the pure relevance-selection/reassembly logic. No DB.
import { describe, expect, it } from "vitest";
import {
  selectRelevantChunks,
  reassembleParent,
  type ScoredChunk,
} from "../../src/application/services/retrieval/parent-expand.js";

// Build chunks with explicit seq + distance (smaller distance = more similar to the query).
function chunk(seq: number, rawText: string, distance: number): ScoredChunk {
  return { id: `c${seq}`, seq, rawText, distance };
}

describe("selectRelevantChunks", () => {
  it("includes the answer chunk even when it sits FAR (in seq) from the best chunk (the real bug)", () => {
    // The best-matching chunk is at seq 10; the answer ("forearm") is at seq 1. An adjacency window
    // around seq 10 would miss seq 1 -- similarity selection keeps it (it is the 2nd most similar).
    const chunks = [
      chunk(0, "intro about cramping", 0.353),
      chunk(1, "the cramp starts in the left forearm", 0.324), // 2nd most similar
      chunk(2, "more detail", 0.387),
      chunk(10, "cramps are the next frontier", 0.316), // most similar (anchor)
      ...Array.from({ length: 6 }, (_, i) => chunk(3 + i, `filler ${i}`, 0.9)),
    ];
    const sel = selectRelevantChunks(chunks, { maxChunks: 8, maxChars: 6000 });
    const text = reassembleParent(sel);
    expect(text).toContain("left forearm");
    expect(text).toContain("next frontier");
    // Reassembled in SEQ order (seq 0,1,2,10 come before filler in seq, filler has high distance).
    const seqs = sel.map((c) => c.seq);
    expect(seqs).toEqual([...seqs].sort((a, b) => a - b));
  });

  it("orders the reassembled selection by seq, not by similarity", () => {
    const chunks = [chunk(5, "E", 0.1), chunk(1, "A", 0.2), chunk(3, "C", 0.3)];
    const sel = selectRelevantChunks(chunks, { maxChunks: 8, maxChars: 6000 });
    expect(sel.map((c) => c.seq)).toEqual([1, 3, 5]);
    expect(reassembleParent(sel)).toBe("A\n\nC\n\nE");
  });

  it("always keeps the single most-similar chunk even if it alone exceeds maxChars", () => {
    const chunks = [chunk(0, "x".repeat(9000), 0.1), chunk(1, "y", 0.2)];
    const sel = selectRelevantChunks(chunks, { maxChunks: 8, maxChars: 6000 });
    expect(sel.map((c) => c.id)).toContain("c0");
  });

  it("stops adding once maxChunks is reached (most-similar first)", () => {
    const chunks = Array.from({ length: 10 }, (_, i) => chunk(i, `c${i}`, i / 100));
    const sel = selectRelevantChunks(chunks, { maxChunks: 3, maxChars: 6000 });
    expect(sel.length).toBe(3);
    // The 3 smallest distances are seq 0,1,2 -> kept, in seq order.
    expect(sel.map((c) => c.seq)).toEqual([0, 1, 2]);
  });

  it("respects the char budget for chunks after the first, skipping oversized ones to fit smaller", () => {
    const chunks = [
      chunk(0, "a".repeat(100), 0.1), // top-1, kept (100 chars)
      chunk(1, "b".repeat(9000), 0.2), // too big, skipped
      chunk(2, "c".repeat(50), 0.3), // fits, kept
    ];
    const sel = selectRelevantChunks(chunks, { maxChunks: 8, maxChars: 5000 });
    expect(sel.map((c) => c.id).sort()).toEqual(["c0", "c2"]);
  });

  it("returns empty for empty input", () => {
    expect(selectRelevantChunks([])).toEqual([]);
  });

  it("ALWAYS includes the anchor chunk even when it is not among the most-similar (cor-2)", () => {
    // The anchor (c9) is the WORST cosine match of its episode (a lexical/RRF winner), yet its cited
    // text must still be in the reassembled parent.
    const chunks = [
      ...Array.from({ length: 8 }, (_, i) => chunk(i, `sim-${i}`, i / 100)), // c0..c7 are the closest
      chunk(9, "ANCHOR_TEXT", 0.99), // farthest by distance
    ];
    const sel = selectRelevantChunks(chunks, { maxChunks: 8, maxChars: 100000 }, "c9");
    expect(sel.map((c) => c.id)).toContain("c9");
    expect(reassembleParent(sel)).toContain("ANCHOR_TEXT");
  });

  it("orders deterministically and seq-ordered on a distance tie", () => {
    const chunks = [chunk(2, "B", 0.5), chunk(0, "A", 0.5), chunk(1, "C", 0.5)];
    const sel = selectRelevantChunks(chunks, { maxChunks: 8, maxChars: 6000 });
    expect(sel.map((c) => c.seq)).toEqual([0, 1, 2]);
  });
});
