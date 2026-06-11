// toGenericToolResult + toAskResult: the M3 generic result mappers.

import { describe, expect, it } from "vitest";
import { toGenericToolResult, toAskResult } from "../../src/routes/mcp/tool-result.js";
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

describe("toAskResult", () => {
  it("returns the composed answer as text + citation links", () => {
    const r = toAskResult({
      ok: true,
      data: {
        answer: "Acme renews in Q4 and is healthy.",
        citations: [{ statement: "Acme renews in Q4.", breadcrumb: { provider: "GMAIL", externalId: "t1", permalink: "https://m/t1" } }],
        freshness: { state: "fresh" },
        coverage: {},
        declined: false,
      },
    });
    expect(r.isError).toBeFalsy();
    expect((r.content as Array<Record<string, unknown>>)[0]!["text"]).toContain("Acme renews in Q4");
    const links = (r.content as Array<Record<string, unknown>>).filter((c) => c["type"] === "resource_link");
    expect(links).toHaveLength(1);
  });

  it("maps an error to a generic in-band error", () => {
    const r = toAskResult({ ok: false, error: { code: "X", message: "boom" } });
    expect(r.isError).toBe(true);
    expect(JSON.stringify(r)).not.toContain("boom");
  });

  it("S3: a best-effort answer surfaces the caveat in BOTH the text block and structuredContent (agent-native parity)", () => {
    const r = toAskResult({
      ok: true,
      data: {
        answer: "Best-effort: a database outage occurred.",
        caveat: "Heads up: this is a best-effort answer from limited information.",
        citations: [{ statement: "outage", breadcrumb: { provider: "GMAIL", externalId: "t1", permalink: "https://m/t1" } }],
        freshness: { state: "fresh" },
        coverage: {},
        declined: false,
      },
    });
    const text = (r.content as Array<Record<string, unknown>>)[0]!["text"] as string;
    // A text-only MCP agent sees the caveat (not just the structuredContent reader).
    expect(text).toContain("Best-effort answer");
    expect(text).toContain("limited information");
    expect(text).toContain("a database outage occurred");
    expect((r.structuredContent as Record<string, unknown>)["caveat"]).toBe(
      "Heads up: this is a best-effort answer from limited information.",
    );
  });

  it("S4: a clarify renders the question as text plus the option labels, and carries the chips in structuredContent", () => {
    const r = toAskResult({
      ok: true,
      data: {
        answer: "Which account do you mean?",
        citations: [],
        freshness: {},
        coverage: {},
        declined: false,
        clarifying: true,
        options: [{ label: "Acme Corp", ref: "acme" }, { label: "Acme LLC", ref: "acme-llc" }],
      },
    });
    const text = (r.content as Array<Record<string, unknown>>)[0]!["text"] as string;
    expect(text).toContain("Which account do you mean?");
    expect(text).toContain("Acme Corp");
    expect(text).toContain("Acme LLC");
    const sc = r.structuredContent as { clarifying?: boolean; options?: Array<{ label: string }> };
    expect(sc.clarifying).toBe(true);
    expect(sc.options?.map((o) => o.label)).toEqual(["Acme Corp", "Acme LLC"]);
  });

  it("S4: a clarify with NO options (free-text) renders the bare question, no dangling 'Options:' suffix", () => {
    const r = toAskResult({
      ok: true,
      data: { answer: "What specifically do you mean?", citations: [], freshness: {}, coverage: {}, declined: false, clarifying: true, options: [] },
    });
    const text = (r.content as Array<Record<string, unknown>>)[0]!["text"] as string;
    expect(text).toBe("What specifically do you mean?");
    expect(text).not.toContain("Options:");
    expect((r.structuredContent as { options?: unknown[] }).options).toEqual([]);
  });

  it("rawEgress=false: withholds the RAW citation statements (ask routes through semantic_search)", () => {
    const result: AppResult<unknown> = {
      ok: true,
      data: {
        answer: "Acme renews in Q4.",
        citations: [
          { statement: "RAW EMAIL BODY: ...starts in my left forearm", breadcrumb: { provider: "GMAIL", externalId: "t1", permalink: "https://m/t1" } },
        ],
        freshness: {},
        declined: false,
      },
    };
    const off = toAskResult(result, false);
    const blob = JSON.stringify(off);
    expect(blob).not.toContain("left forearm"); // raw body withheld
    expect((off.structuredContent as { rawEgress: boolean }).rawEgress).toBe(false);
    const sc = off.structuredContent as { citations: Array<Record<string, unknown>> };
    expect(sc.citations[0]!["statement"]).toBeUndefined();
    expect((sc.citations[0]!["breadcrumb"] as Record<string, unknown>)["permalink"]).toBe("https://m/t1");
    // The breadcrumb link is still present.
    expect((off.content as Array<Record<string, unknown>>).filter((c) => c["type"] === "resource_link")).toHaveLength(1);

    // rawEgress=true (default) keeps the raw statement.
    expect(JSON.stringify(toAskResult(result, true))).toContain("left forearm");
  });
});
