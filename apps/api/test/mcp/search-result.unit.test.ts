// toSearchToolResult: mapping a semantic_search tool-bus result to a
// CallToolResult (raw text blocks + resource_link citations + structuredContent;
// in-band tool error with no internal leak on failure).

import { describe, expect, it } from "vitest";
import { toSearchToolResult } from "../../src/routes/mcp/search-result.js";
import type { AppResult } from "../../src/application/result.js";

const freshness = { state: "fresh", lastSyncAt: "2026-06-01T00:00:00.000Z" } as never;

function okResult(): AppResult<unknown> {
  return {
    ok: true,
    data: {
      passages: [
        {
          chunkId: "chunk_1",
          text: "The forearm cramp starts in my left forearm after long typing sessions.",
          score: 0.91,
          sourceType: "GMAIL",
          occurredAt: new Date("2026-05-20T10:00:00.000Z"),
          citation: { provider: "GMAIL", externalId: "t1", permalink: "https://mail.example/t1" },
        },
        {
          chunkId: "chunk_2",
          text: "No permalink on this one.",
          score: 0.7,
          sourceType: "SLACK",
          occurredAt: new Date("2026-05-21T10:00:00.000Z"),
          citation: { provider: "SLACK", externalId: "s1" },
        },
      ],
      freshness,
    },
  };
}

describe("toSearchToolResult", () => {
  it("maps passages to a summary + raw text blocks + resource_link citations", () => {
    const r = toSearchToolResult("forearm cramp", okResult());
    expect(r.isError).toBeFalsy();

    const content = r.content as Array<Record<string, unknown>>;
    // summary + 2 text blocks + 1 resource_link (only chunk_1 has a permalink).
    const texts = content.filter((c) => c["type"] === "text");
    const links = content.filter((c) => c["type"] === "resource_link");
    expect(texts.length).toBe(3); // summary + 2 passages
    expect(links.length).toBe(1);
    expect(links[0]!["uri"]).toBe("https://mail.example/t1");
    expect(links[0]!["name"]).toBe("GMAIL t1");

    // The RAW passage text is present (governed-raw egress, default raw).
    expect(texts.some((t) => String(t["text"]).includes("left forearm"))).toBe(true);
  });

  it("mirrors passages + freshness into structuredContent (occurredAt ISO-serialized)", () => {
    const r = toSearchToolResult("forearm cramp", okResult());
    const sc = r.structuredContent as { passages: Array<Record<string, unknown>>; freshness: unknown };
    expect(sc.passages).toHaveLength(2);
    expect(sc.passages[0]!["chunkId"]).toBe("chunk_1");
    expect(sc.passages[0]!["text"]).toContain("left forearm");
    expect(sc.passages[0]!["occurredAt"]).toBe("2026-05-20T10:00:00.000Z");
    expect((sc.passages[0]!["breadcrumb"] as Record<string, unknown>)["permalink"]).toBe(
      "https://mail.example/t1",
    );
    expect(sc.freshness).toBe(freshness);
  });

  it("maps a dispatch error to an in-band tool error with NO internal leak", () => {
    const errResult: AppResult<unknown> = {
      ok: false,
      error: {
        code: "SEMANTIC_SEARCH_FAILED",
        message: "Hybrid retrieval failed: connection refused at 10.0.0.5:5432",
        statusHint: 500,
        details: { stack: "secret internals" },
      },
    };
    const r = toSearchToolResult("x", errResult);
    expect(r.isError).toBe(true);
    const blob = JSON.stringify(r);
    expect(blob).not.toContain("connection refused");
    expect(blob).not.toContain("10.0.0.5");
    expect(blob).not.toContain("secret internals");
    expect(blob).not.toContain("SEMANTIC_SEARCH_FAILED");
    expect(r.structuredContent).toBeUndefined();
  });

  it("handles an empty passage set", () => {
    const r = toSearchToolResult("nothing", { ok: true, data: { passages: [], freshness } });
    expect(r.isError).toBeFalsy();
    const content = r.content as Array<Record<string, unknown>>;
    expect(content).toHaveLength(1); // summary only
    expect(String(content[0]!["text"])).toContain("Found 0 passages");
  });

  it("derived-only (rawEgress=false): withholds the raw text but keeps chunkIds + breadcrumb links", () => {
    const r = toSearchToolResult("forearm cramp", okResult(), false);
    expect(r.isError).toBeFalsy();
    const content = r.content as Array<Record<string, unknown>>;
    // No raw text block; the raw body must not have crossed the boundary.
    const blob = JSON.stringify(r);
    expect(blob).not.toContain("left forearm");
    // The breadcrumb link is still present (the agent can navigate to the source).
    expect(content.filter((c) => c["type"] === "resource_link").length).toBeGreaterThanOrEqual(1);
    const sc = r.structuredContent as { passages: Array<Record<string, unknown>>; rawEgress: boolean };
    expect(sc.rawEgress).toBe(false);
    expect(sc.passages[0]!["text"]).toBeUndefined(); // text withheld
    expect(sc.passages[0]!["chunkId"]).toBe("chunk_1"); // id kept
    // The summary discloses the withholding.
    expect(String(content[0]!["text"]).toLowerCase()).toContain("withheld");
  });

  it("raw (rawEgress=true, default): the raw text IS present", () => {
    const r = toSearchToolResult("forearm cramp", okResult(), true);
    expect(JSON.stringify(r)).toContain("left forearm");
    expect((r.structuredContent as { rawEgress: boolean }).rawEgress).toBe(true);
  });

  it("does not throw on a malformed ok-result (null data / non-array passages)", () => {
    const nullData = toSearchToolResult("x", { ok: true, data: undefined as unknown });
    expect(nullData.isError).toBeFalsy();
    expect((nullData.structuredContent as { passages: unknown[] }).passages).toHaveLength(0);
    // freshness falls back to null when data is absent.
    expect((nullData.structuredContent as { freshness: unknown }).freshness).toBeNull();

    const badPassages = toSearchToolResult("x", { ok: true, data: { passages: "nope", freshness } as unknown });
    expect(badPassages.isError).toBeFalsy();
    expect((badPassages.structuredContent as { passages: unknown[] }).passages).toHaveLength(0);
  });
});
