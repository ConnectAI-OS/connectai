// Unit: the structured_query citation STATEMENT rendering. A bare "[sq_agg] episodes
// count: 12" is too cryptic for a local compose model: a live-Ollama probe found qwen3.5
// either abstains (INSUFFICIENT_EVIDENCE) or hedges, because nothing in the statement
// connects "episodes" to the owner's "emails" question. Folding the query CONTEXT
// (filters + timeRange + groupBy) into the statement lets the model map a precomputed
// count/ranking to the question (provider=GMAIL -> emails) and answer consistently. These
// deterministic assertions lock that rendering. It stays SOURCE-AGNOSTIC (no hardcoded
// email/sender words) and PII-SAFE (only allowlisted q_* columns: providers, enums,
// opaque handles, dates). No DB, no model. No em dashes (CLAUDE.md).

import { describe, expect, it } from "vitest";
import {
  __renderAggregateStatement_FOR_TESTS as renderAggregateStatement,
  __renderGroupedRow_FOR_TESTS as renderGroupedRow,
  structuredQueryToolBody,
} from "../../src/application/services/query/tools/structured-query.js";
import type { SqSpec } from "../../src/application/services/query/tools/compile-structured-query.js";

describe("structured_query citation statement rendering", () => {
  it("a bare count folds the provider filter + timeRange into a readable statement", () => {
    const spec: SqSpec = {
      source: "episodes",
      filters: [{ field: "provider", op: "eq", value: "GMAIL" }],
      timeRange: { field: "occurredAt", from: "2026-01-01" },
      aggregate: { fn: "count" },
    };
    const s = renderAggregateStatement(spec, 12);
    expect(s).toBe(
      "count of episodes where provider = GMAIL, occurredAt on or after 2026-01-01: 12",
    );
    // The load-bearing bits the compose model needs: the source, the GMAIL bridge, the value.
    expect(s).toContain("provider = GMAIL");
    expect(s).toMatch(/:\s*12$/);
  });

  it("a count with no filters and no timeRange has no WHERE clause", () => {
    const spec: SqSpec = { source: "facts", aggregate: { fn: "count" } };
    expect(renderAggregateStatement(spec, 7)).toBe("count of facts: 7");
  });

  it("renders both timeRange bounds (from and to) as on-or-after / on-or-before", () => {
    const spec: SqSpec = {
      source: "episodes",
      aggregate: { fn: "count" },
      timeRange: { field: "occurredAt", from: "2026-01-01", to: "2026-06-04" },
    };
    expect(renderAggregateStatement(spec, 10)).toBe(
      "count of episodes where occurredAt on or after 2026-01-01, occurredAt on or before 2026-06-04: 10",
    );
  });

  it("an aggregate with a field reads 'fn of field over source'", () => {
    const spec: SqSpec = {
      source: "episodes",
      aggregate: { fn: "sum", field: "messageCount" },
      filters: [{ field: "provider", op: "eq", value: "GMAIL" }],
    };
    expect(renderAggregateStatement(spec, 42)).toBe(
      "sum of messageCount over episodes where provider = GMAIL: 42",
    );
  });

  it("a distinct count renders the 'distinct' qualifier", () => {
    const spec: SqSpec = {
      source: "participants",
      aggregate: { fn: "count", field: "participantHandle", distinct: true },
    };
    expect(renderAggregateStatement(spec, 3)).toBe(
      "count of distinct participantHandle over participants: 3",
    );
  });

  it("an `in` filter renders the value list", () => {
    const spec: SqSpec = {
      source: "episodes",
      aggregate: { fn: "count" },
      filters: [{ field: "kind", op: "in", value: ["EMAIL_THREAD", "CHAT_THREAD"] }],
    };
    expect(renderAggregateStatement(spec, 3)).toBe(
      "count of episodes where kind in (EMAIL_THREAD, CHAT_THREAD): 3",
    );
  });

  it("a grouped row carries the groupBy value + the shared WHERE context + the count", () => {
    const spec: SqSpec = {
      source: "participants",
      filters: [
        { field: "role", op: "eq", value: "ORIGINATOR" },
        { field: "isOwnerSide", op: "eq", value: false },
      ],
      groupBy: ["participantHandle"],
      aggregate: { fn: "count" },
      orderBy: [{ key: "agg", dir: "desc" }],
      limit: 10,
    };
    const s = renderGroupedRow(spec, { participantHandle: "abc123", agg: 6 });
    expect(s).toBe(
      "participants where role = ORIGINATOR, isOwnerSide = false, grouped by participantHandle = abc123: count 6",
    );
    expect(s).toContain("grouped by participantHandle = abc123");
    expect(s).toContain("count 6");
  });

  it("a time-bucket row carries the bucket label so buckets are distinguishable", () => {
    // A timeBucket query (aggregate, no groupBy) emits a `bucket` column. Without the
    // bucket label every bucketed row would render as identical text and the compose
    // model could not tell which period each count belongs to.
    const spec: SqSpec = {
      source: "episodes",
      filters: [{ field: "provider", op: "eq", value: "GMAIL" }],
      aggregate: { fn: "count" },
      timeBucket: { field: "occurredAt", unit: "month" },
    };
    const mar = renderGroupedRow(spec, { bucket: "2026-03-01", agg: 4 });
    const apr = renderGroupedRow(spec, { bucket: "2026-04-01", agg: 9 });
    expect(mar).toBe(
      "episodes where provider = GMAIL, in month 2026-03-01: count 4",
    );
    expect(apr).toContain("in month 2026-04-01");
    // The load-bearing property: two buckets render distinguishably.
    expect(mar).not.toBe(apr);
  });

  it("a query with BOTH groupBy and a time bucket renders both segments", () => {
    const spec: SqSpec = {
      source: "participants",
      groupBy: ["participantHandle"],
      aggregate: { fn: "count" },
      timeBucket: { field: "occurredAt", unit: "week" },
    };
    expect(
      renderGroupedRow(spec, { participantHandle: "abc", bucket: "2026-03-02", agg: 3 }),
    ).toBe("participants, grouped by participantHandle = abc, in week 2026-03-02: count 3");
  });
});

describe("structured_query persistence.output redactor (ledger sink, .claude/rules/database.md section 4)", () => {
  // The tool's success output carries participant display LABELS in its citations
  // ("Jane Doe: 6") and name-token personKeys in its rows ("name:jane doe"). The
  // action ledger stores redacted sentinels, NOT labels (the section-3 label
  // carve-out does not extend to this durable sink). The persistence.output
  // redactor MUST strip every label/name/email and keep only counts/flags.
  const redactOutput = structuredQueryToolBody.persistence?.output;

  it("is declared (no fail-open to the registry's generic sentinel)", () => {
    expect(typeof redactOutput).toBe("function");
  });

  it("a label-bearing, name-token-bearing success output is reduced to a count-only sentinel", () => {
    const result = {
      rows: [
        { personKey: "name:jane doe", agg: 6 },
        { personKey: "name:bob smith", agg: 4 },
      ],
      citations: [
        { id: "sq_row_0", statement: "Jane Doe: 6", breadcrumb: null },
        { id: "sq_row_1", statement: "Bob Smith: 4", breadcrumb: null },
      ],
      freshness: { syncedAt: "2026-06-04T00:00:00.000Z" },
    };
    const redacted = redactOutput!(result);
    expect(redacted).toEqual({ rowCount: 2, declined: false });

    // No label / name / email text survives anywhere in the persisted shape.
    const serialized = JSON.stringify(redacted);
    expect(serialized).not.toMatch(/jane/i);
    expect(serialized).not.toMatch(/jane doe/i);
    expect(serialized).not.toMatch(/bob/i);
    expect(serialized).not.toContain("name:");
    expect(serialized).not.toContain("@");
    expect(serialized).not.toContain("statement");
    expect(serialized).not.toContain("citations");
    expect(serialized).not.toContain("rows");
  });

  it("a typed decline output is reduced to a declined flag with zero rows", () => {
    const decline = {
      citations: [],
      declined: true,
      reason: "no-grounding",
      detail: "No matching data in your connected sources.",
      freshness: { syncedAt: "2026-06-04T00:00:00.000Z" },
    };
    expect(redactOutput!(decline)).toEqual({ rowCount: 0, declined: true });
  });
});
