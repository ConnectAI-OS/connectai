// toGenericToolResult: the M3 generic result mapper.

import { describe, expect, it } from "vitest";
import { toGenericToolResult } from "../../src/routes/mcp/tool-result.js";
import type { AppResult } from "../../src/application/result.js";

const okGeneric: AppResult<unknown> = {
  ok: true,
  data: {
    facts: [{ factKey: "acme.renewal", statement: "Acme renews in Q4." }],
    citations: [
      { id: "f1", statement: "Acme renews in Q4.", breadcrumb: { provider: "GMAIL", externalId: "t1", permalink: "https://m/t1" } },
      { id: "f2", statement: "no link here", breadcrumb: { provider: "SLACK", externalId: "s1" } },
    ],
    freshness: { state: "fresh" },
  },
};

describe("toGenericToolResult", () => {
  it("puts the payload in structuredContent and one resource_link per cited breadcrumb", () => {
    const r = toGenericToolResult("Query facts", okGeneric);
    expect(r.isError).toBeFalsy();
    const sc = r.structuredContent as { facts: unknown[]; citations: unknown[] };
    expect(sc.facts).toHaveLength(1);
    const links = (r.content as Array<Record<string, unknown>>).filter((c) => c["type"] === "resource_link");
    expect(links).toHaveLength(1); // only f1 has a permalink
    expect(links[0]!["uri"]).toBe("https://m/t1");
    // The resource_link title is the human-readable label (renders in Claude/Codex/Cursor).
    expect(links[0]!["name"]).toBe("Gmail · Acme renews in Q4.");
  });

  it("normalizes every row to the shared per-item McpCitation shape (per-source attribution)", () => {
    const r = toGenericToolResult("Query facts", okGeneric);
    const sc = r.structuredContent as { citations: Array<Record<string, unknown>> };
    // Both facts are attributed, each to its OWN source (not bundled).
    expect(sc.citations).toHaveLength(2);
    expect(sc.citations[0]).toMatchObject({
      id: "f1",
      label: "Gmail · Acme renews in Q4.",
      snippet: "Acme renews in Q4.",
      breadcrumb: { provider: "GMAIL", externalId: "t1", permalink: "https://m/t1" },
    });
    expect(sc.citations[1]).toMatchObject({
      id: "f2",
      label: "Slack · no link here",
      snippet: "no link here",
      breadcrumb: { provider: "SLACK", externalId: "s1" },
    });
  });

  it("includes the occurredAt date in the label when a citation carries occurredAt", () => {
    const r = toGenericToolResult("What changed", {
      ok: true,
      data: {
        citations: [
          {
            id: "c1",
            statement: "Renewal date moved to Q4.",
            occurredAt: "2026-05-20T10:00:00.000Z",
            breadcrumb: { provider: "GMAIL", externalId: "t1", permalink: "https://m/t1" },
          },
        ],
        freshness: {},
      },
    });
    const sc = r.structuredContent as { citations: Array<Record<string, unknown>> };
    expect(sc.citations[0]!["label"]).toBe("Gmail · 2026-05-20 · Renewal date moved to Q4.");
    expect(sc.citations[0]!["occurredAt"]).toBe("2026-05-20T10:00:00.000Z");
  });

  it("maps a dispatch error to a generic in-band error with no internal leak", () => {
    const err: AppResult<unknown> = {
      ok: false,
      error: { code: "QUERY_FACTS_FAILED", message: "db error at 10.0.0.9", statusHint: 500 },
    };
    const r = toGenericToolResult("Query facts", err);
    expect(r.isError).toBe(true);
    const blob = JSON.stringify(r);
    expect(blob).not.toContain("10.0.0.9");
    expect(blob).not.toContain("QUERY_FACTS_FAILED");
    expect(r.structuredContent).toBeUndefined();
  });

  it("handles missing/empty citations", () => {
    const r = toGenericToolResult("X", { ok: true, data: { results: [], freshness: {} } });
    expect(r.isError).toBeFalsy();
    expect((r.content as Array<Record<string, unknown>>).filter((c) => c["type"] === "resource_link")).toHaveLength(0);
  });

  it("strips the router-internal retryFeedback (S3) so it never egresses to an MCP client", () => {
    const r = toGenericToolResult("Structured query", {
      ok: true,
      data: {
        citations: [],
        declined: true,
        reason: "no-grounding",
        detail: "I could not turn that into a supported query.",
        retryFeedback: "orderBy key not in the allowlist for this source",
        freshness: {},
      },
    });
    const sc = r.structuredContent as Record<string, unknown>;
    expect(sc["retryFeedback"]).toBeUndefined();
    expect(JSON.stringify(sc)).not.toContain("orderBy key");
    // the rest of the payload still surfaces
    expect(sc["declined"]).toBe(true);
  });
});
