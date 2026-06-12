// Unit: the source-type filter must produce exactly ONE normalized provider predicate.
//
// Regression for the double-filter bug: sharedPredicates pushed a second predicate over the
// RAW, un-normalized sourceTypes alongside the normalized one. normalizeSourceType maps
// "CALENDAR" -> "GOOGLE_CALENDAR", so the two `provider IN (...)` predicates AND'd to the empty
// set and deterministically zeroed out every source-scoped query (the screenshot's "AsterOps
// meetings" decline). This pins it deterministically with no database.
import { describe, it, expect } from "vitest";
import { sharedPredicates } from "../../src/application/services/retrieval/hybrid-search.js";

describe("sharedPredicates source-type filter", () => {
  it("emits a single normalized provider predicate, never the raw alias", () => {
    const preds = sharedPredicates("ws_1", { query: "what meetings are coming up", sourceTypes: ["CALENDAR"] });
    const boundValues = preds.flatMap((p) => p.values as unknown[]);

    // The canonical provider must be present as a bound filter value...
    expect(boundValues).toContain("GOOGLE_CALENDAR");
    // ...and the raw, un-normalized alias must NOT appear as a second contradictory predicate.
    expect(boundValues).not.toContain("CALENDAR");
  });

  it("preserves an already-canonical provider and dedupes aliases to one predicate", () => {
    const preds = sharedPredicates("ws_1", { query: "q", sourceTypes: ["CALENDAR", "GOOGLE_CALENDAR"] });
    const boundValues = preds.flatMap((p) => p.values as unknown[]);
    // Both inputs normalize to GOOGLE_CALENDAR; the Set dedupes to a single bound value.
    expect(boundValues.filter((v) => v === "GOOGLE_CALENDAR")).toHaveLength(1);
    expect(boundValues).not.toContain("CALENDAR");
  });

  it("still scopes by workspace and applies date bounds when present", () => {
    const preds = sharedPredicates("ws_42", {
      query: "q",
      sourceTypes: ["GMAIL"],
      dateFrom: "2026-01-01T00:00:00.000Z",
      dateTo: "2026-02-01T00:00:00.000Z",
    });
    const boundValues = preds.flatMap((p) => p.values as unknown[]);
    expect(boundValues).toContain("ws_42");
    expect(boundValues).toContain("GMAIL");
    // two Date bounds present
    expect(boundValues.filter((v) => v instanceof Date)).toHaveLength(2);
  });
});
