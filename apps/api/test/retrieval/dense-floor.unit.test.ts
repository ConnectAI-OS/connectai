// Unit: the TWO-TIER dense relevance floor (S5b). HERMETIC (pure function over synthetic distance-ordered
// rows, no DB). Pins the precision/recall boundary the floor enforces so a future tune cannot silently
// break ground-or-decline: (1) every candidate within the tight CEILING is kept unconditionally; (2) the
// nearest DENSE_RESCUE_TOPK candidates between the CEILING and the looser RESCUE_DISTANCE are rescued, but
// no more; (3) everything beyond RESCUE_DISTANCE is dropped, so a fully off-topic query yields an EMPTY
// dense leg (the dense query is ORDER BY distance, so the rescue rank is a prefix rank). No em dashes.
import { describe, expect, it } from "vitest";
import {
  applyDenseRelevanceFloor,
  DENSE_DISTANCE_CEILING,
  DENSE_RESCUE_DISTANCE,
  DENSE_RESCUE_TOPK,
} from "../../src/application/services/retrieval/hybrid-search.js";

// Build a distance-ascending row list (the contract the function assumes). `id` lets us assert identity.
const row = (id: string, distance: number): { id: string; distance: number } => ({ id, distance });

describe("two-tier dense relevance floor", () => {
  it("keeps EVERY candidate within the tight CEILING unconditionally (even past DENSE_RESCUE_TOPK)", () => {
    // More than DENSE_RESCUE_TOPK rows all inside the ceiling: the rescue top-K cap must NOT clip the
    // ceiling tier, so all of them survive.
    const inside = DENSE_DISTANCE_CEILING - 0.05;
    const rows = Array.from({ length: DENSE_RESCUE_TOPK + 3 }, (_, i) => row(`c${i}`, inside));
    const kept = applyDenseRelevanceFloor(rows);
    expect(kept).toHaveLength(DENSE_RESCUE_TOPK + 3);
  });

  it("rescues ONLY the nearest DENSE_RESCUE_TOPK candidates in the (CEILING, RESCUE_DISTANCE] band", () => {
    // All rows in the rescue band (above the ceiling, within rescue distance), ordered nearest-first.
    const band = (DENSE_DISTANCE_CEILING + DENSE_RESCUE_DISTANCE) / 2;
    const rows = Array.from({ length: DENSE_RESCUE_TOPK + 4 }, (_, i) => row(`b${i}`, band + i * 0.001));
    const kept = applyDenseRelevanceFloor(rows);
    // Exactly the first DENSE_RESCUE_TOPK survive (the nearest), the rest are starved.
    expect(kept.map((r) => r.id)).toEqual(Array.from({ length: DENSE_RESCUE_TOPK }, (_, i) => `b${i}`));
  });

  it("ceiling rows OCCUPY the nearest-rank rescue slots (kept = nearest DENSE_RESCUE_TOPK, ceiling-first)", () => {
    // The invariant is "within ceiling, OR among the nearest DENSE_RESCUE_TOPK within rescue distance".
    // Ceiling rows are nearest, so they consume the leading ranks: with 2 ceiling rows, only the next
    // (DENSE_RESCUE_TOPK - 2) pure-rescue rows survive on the rank test. This pins that the rescue cap
    // counts ceiling rows. Parametric in DENSE_RESCUE_TOPK so it holds across config changes: 2 ceiling
    // rows + DENSE_RESCUE_TOPK rescue rows (all within rescue distance), so the i<TOPK rank cut bites the
    // tail rescue rows.
    const ceil = DENSE_DISTANCE_CEILING - 0.1;
    const band = (DENSE_DISTANCE_CEILING + DENSE_RESCUE_DISTANCE) / 2;
    const rescueCount = DENSE_RESCUE_TOPK; // strictly more than (TOPK - 2) so the rank cut drops the tail
    const rows = [
      row("ceil0", ceil),
      row("ceil1", ceil + 0.01),
      ...Array.from({ length: rescueCount }, (_, i) => row(`resc${i}`, band + i * 0.001)),
    ];
    const kept = applyDenseRelevanceFloor(rows).map((r) => r.id);
    // Both ceiling rows kept unconditionally; they occupy ranks 0-1, so only the first (TOPK - 2)
    // pure-rescue rows survive the i < TOPK cut.
    const expected = [
      "ceil0",
      "ceil1",
      ...Array.from({ length: DENSE_RESCUE_TOPK - 2 }, (_, i) => `resc${i}`),
    ];
    expect(kept).toEqual(expected);
    expect(kept).toHaveLength(DENSE_RESCUE_TOPK);
  });

  it("keeps ALL ceiling rows even when they exceed DENSE_RESCUE_TOPK (ceiling is unconditional)", () => {
    // TOPK+2 ceiling rows plus a rescue-band row: every ceiling row survives (the ceiling clause is
    // unconditional, independent of rank), and the rescue-band row at rank > TOPK is dropped.
    const ceil = DENSE_DISTANCE_CEILING - 0.05;
    const band = (DENSE_DISTANCE_CEILING + DENSE_RESCUE_DISTANCE) / 2;
    const rows = [
      ...Array.from({ length: DENSE_RESCUE_TOPK + 2 }, (_, i) => row(`ceil${i}`, ceil + i * 0.001)),
      row("resc-late", band),
    ];
    const kept = applyDenseRelevanceFloor(rows).map((r) => r.id);
    expect(kept).toHaveLength(DENSE_RESCUE_TOPK + 2); // all ceiling rows, no rescue (resc-late rank > TOPK)
    expect(kept).not.toContain("resc-late");
  });

  it("drops EVERYTHING beyond RESCUE_DISTANCE: an off-topic query yields an EMPTY dense leg", () => {
    const off = DENSE_RESCUE_DISTANCE + 0.05;
    const rows = Array.from({ length: 6 }, (_, i) => row(`o${i}`, off + i * 0.01));
    expect(applyDenseRelevanceFloor(rows)).toHaveLength(0);
  });

  it("a row exactly AT each threshold is kept (inclusive <=) and just past it is dropped", () => {
    const rows = [
      row("at-ceiling", DENSE_DISTANCE_CEILING),
      row("at-rescue", DENSE_RESCUE_DISTANCE),
      row("just-past-rescue", DENSE_RESCUE_DISTANCE + 0.0001),
    ];
    const kept = applyDenseRelevanceFloor(rows).map((r) => r.id);
    expect(kept).toContain("at-ceiling"); // <= CEILING
    expect(kept).toContain("at-rescue"); // <= RESCUE_DISTANCE, within top-K
    expect(kept).not.toContain("just-past-rescue");
  });

  it("an empty candidate set yields an empty result (no crash)", () => {
    expect(applyDenseRelevanceFloor([])).toEqual([]);
  });
});
