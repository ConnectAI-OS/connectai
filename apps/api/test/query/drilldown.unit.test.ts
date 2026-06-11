// Unit (S4): the per-provider drill-down helpers. applyPinnedSourceTypes pins the semantic_search
// source scope deterministically (the "search deeper in X" mechanism); thinPassDrillDown lists the
// connected providers a thin pass can be deepened in. No em dashes (CLAUDE.md).
import { describe, it, expect } from "vitest";
import {
  applyPinnedSourceTypes,
  __thinPassDrillDown_FOR_TESTS as thinPassDrillDown,
} from "../../src/application/services/query/router.js";
import type { ConnectionContext } from "../../src/application/services/query/connection-context.js";

describe("applyPinnedSourceTypes", () => {
  it("PINS semantic_search sourceTypes to the scope, overriding any classifier value", () => {
    const args: Record<string, unknown> = { query: "q", sourceTypes: ["GMAIL"] };
    applyPinnedSourceTypes("semantic_search", args, ["SLACK"]);
    expect(args["sourceTypes"]).toEqual(["SLACK"]);
  });

  it("sets sourceTypes when the classifier chose none", () => {
    const args: Record<string, unknown> = { query: "q" };
    applyPinnedSourceTypes("semantic_search", args, ["NOTION"]);
    expect(args["sourceTypes"]).toEqual(["NOTION"]);
  });

  it("is a NO-OP for a non-semantic_search tool (drill-down only scopes recall)", () => {
    const args: Record<string, unknown> = { name: "initech" };
    applyPinnedSourceTypes("get_entity", args, ["SLACK"]);
    expect(args["sourceTypes"]).toBeUndefined();
  });

  it("is a NO-OP when no pin is supplied (default traffic byte-identical)", () => {
    const args: Record<string, unknown> = { query: "q" };
    applyPinnedSourceTypes("semantic_search", args, undefined);
    applyPinnedSourceTypes("semantic_search", args, []);
    expect(args["sourceTypes"]).toBeUndefined();
  });

  it("copies the scope (no shared reference to the caller's array)", () => {
    const pin = ["SLACK"];
    const args: Record<string, unknown> = { query: "q" };
    applyPinnedSourceTypes("semantic_search", args, pin);
    expect(args["sourceTypes"]).not.toBe(pin);
    expect(args["sourceTypes"]).toEqual(pin);
  });
});

describe("thinPassDrillDown", () => {
  const ctx = (connected: Array<{ provider: string; displayName: string }>): ConnectionContext =>
    ({ connected: connected.map((c) => ({ ...c, kinds: [], status: "READY" })), availableKinds: new Set() }) as unknown as ConnectionContext;

  it("lists every connected provider as a { provider, displayName } drill-down option", () => {
    const out = thinPassDrillDown(ctx([{ provider: "GMAIL", displayName: "Gmail" }, { provider: "SLACK", displayName: "Slack" }]));
    expect(out).toEqual([
      { provider: "GMAIL", displayName: "Gmail" },
      { provider: "SLACK", displayName: "Slack" },
    ]);
  });

  it("returns [] when nothing is connected (the connected==0 setup decline owns that case)", () => {
    expect(thinPassDrillDown(ctx([]))).toEqual([]);
  });
});
