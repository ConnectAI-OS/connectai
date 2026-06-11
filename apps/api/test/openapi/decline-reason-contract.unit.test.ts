import { describe, expect, it } from "vitest";
import { QueryDataSchema } from "../../src/openapi/registry.js";
import { DECLINE_REASONS } from "../../src/application/services/query/router.js";

// The load-bearing runtime surface of the S1a drift fix is the READ path: a persisted
// decline snapshot is validated against the public QueryAnswer OpenAPI schema
// (QueryDataSchema, bound to POST /query and the chat answerSnapshot), so if its `reason`
// enum lags the router's RoutedDecline union a real capability-gap answer fails response
// validation on read. These tests couple the enum to the router's single source of truth
// (DECLINE_REASONS) so the two cannot drift again.

function declineAnswer(reason: string) {
  return {
    answer: "n/a",
    citations: [],
    freshness: { label: "as of now", pending: false, asOfClock: "2026-06-08T00:00:00.000Z", perSource: [] },
    coverage: { earliestCovered: null, backfilling: false },
    declined: true,
    reason,
  };
}

describe("QueryAnswer decline-reason contract", () => {
  it("the OpenAPI QueryAnswer schema accepts EVERY router decline reason (drift guard)", () => {
    for (const reason of DECLINE_REASONS) {
      const parsed = QueryDataSchema.safeParse(declineAnswer(reason));
      expect(parsed.success, `reason '${reason}' must be accepted by the QueryAnswer contract`).toBe(true);
    }
  });

  it("accepts capability-gap, the reason the contract previously dropped on the read path", () => {
    expect(DECLINE_REASONS).toContain("capability-gap");
    expect(QueryDataSchema.safeParse(declineAnswer("capability-gap")).success).toBe(true);
  });

  it("rejects an unknown decline reason (the enum stays closed)", () => {
    expect(QueryDataSchema.safeParse(declineAnswer("totally-made-up")).success).toBe(false);
  });

  it("the contract enum is EXACTLY the router's reason set (bidirectional lockstep)", () => {
    // The accept/reject cases prove DECLINE_REASONS is a subset of the enum; this asserts
    // the reverse too, so an enum value the router can never emit (over-permissive drift)
    // is also caught. Now the two are mechanically identical sets, matching the comments.
    const enumOptions = QueryDataSchema.shape.reason.unwrap().options;
    expect([...enumOptions].sort()).toEqual([...DECLINE_REASONS].sort());
  });
});

describe("QueryAnswer clarify variant contract (S4)", () => {
  function clarifyAnswer(extra: Record<string, unknown> = {}) {
    return {
      answer: "Which account do you mean?",
      citations: [],
      freshness: { label: "as of now", pending: false, asOfClock: "2026-06-09T00:00:00.000Z", perSource: [] },
      coverage: { earliestCovered: null, backfilling: false },
      declined: false,
      clarifying: true,
      options: [{ label: "Acme", ref: "acme" }, { label: "Beta", ref: "beta" }],
      ...extra,
    };
  }

  it("accepts a clarify answer with question + option chips on the read path", () => {
    const parsed = QueryDataSchema.safeParse(clarifyAnswer());
    expect(parsed.success).toBe(true);
  });

  it("accepts a clarify with no options (free-text answer expected)", () => {
    expect(QueryDataSchema.safeParse(clarifyAnswer({ options: [] })).success).toBe(true);
  });

  it("rejects a malformed option chip (missing ref)", () => {
    expect(QueryDataSchema.safeParse(clarifyAnswer({ options: [{ label: "Acme" }] })).success).toBe(false);
  });

  it("a normal answer omits the clarify fields and still validates", () => {
    const { clarifying, options, ...rest } = clarifyAnswer();
    void clarifying;
    void options;
    expect(QueryDataSchema.safeParse({ ...rest, answer: "Here is your answer [c1]" }).success).toBe(true);
  });
});

describe("QueryAnswer caveat variant contract (S3, D1)", () => {
  function baseAnswer(extra: Record<string, unknown> = {}) {
    return {
      answer: "Best-effort: a database outage occurred [c1]",
      citations: [{ statement: "outage report", breadcrumb: { provider: "GMAIL", externalId: "x", permalink: "https://x" } }],
      freshness: { label: "as of now", pending: false, asOfClock: "2026-06-11T00:00:00.000Z", perSource: [] },
      coverage: { earliestCovered: null, backfilling: false },
      declined: false,
      ...extra,
    };
  }

  it("accepts a best-effort answer carrying a caveat (declined === false)", () => {
    const parsed = QueryDataSchema.safeParse(baseAnswer({ caveat: "Heads up: this is a best-effort answer." }));
    expect(parsed.success).toBe(true);
  });

  it("a confident answer omits caveat and still validates", () => {
    expect(QueryDataSchema.safeParse(baseAnswer()).success).toBe(true);
  });

  it("rejects a non-string caveat (the field is typed string)", () => {
    expect(QueryDataSchema.safeParse(baseAnswer({ caveat: 42 })).success).toBe(false);
  });
});
