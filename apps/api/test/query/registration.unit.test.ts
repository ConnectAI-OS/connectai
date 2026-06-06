// Unit: the 8 real query-tool bodies register cleanly, with the model surface
// (names + schemas) in lockstep with the tool-bus contract, and the registry's
// forbidden-field guard stays the enforcement (no workspaceId / as_of field).

import { describe, expect, it, beforeEach } from "vitest";
import {
  __resetRegistryForTests,
  isToolRegistered,
  getToolMetadata,
  registerTool,
  defineTool,
  ForbiddenSchemaFieldError,
} from "@connectai/tool-bus";
import { z } from "zod";
import {
  QUERY_TOOL_BODIES,
  QUERY_TOOL_NAMES,
  registerQueryToolBodies,
} from "../../src/application/services/query/tools/index.js";

const EXPECTED_NAMES = [
  "semantic_search",
  "query_facts",
  "get_entity",
  "get_entity_history",
  "whats_changed",
  "as_of",
  "find_stale",
  "lookup_policy",
  "structured_query",
];

beforeEach(() => {
  __resetRegistryForTests();
});

describe("query tool registration", () => {
  it("exposes exactly the 9 spec-vocabulary tool names", () => {
    expect([...QUERY_TOOL_NAMES].sort()).toEqual([...EXPECTED_NAMES].sort());
    expect(QUERY_TOOL_BODIES).toHaveLength(9);
  });

  it("registers all 9 real bodies exactly once, no duplicate-registration throw", () => {
    expect(() => registerQueryToolBodies()).not.toThrow();
    for (const name of EXPECTED_NAMES) {
      expect(isToolRegistered(name)).toBe(true);
    }
    // Idempotent: a second call (a second buildServer in tests) does not throw.
    expect(() => registerQueryToolBodies()).not.toThrow();
  });

  it("every registered query tool is kind QUERY with a brain.read READ requirement", () => {
    registerQueryToolBodies();
    for (const name of EXPECTED_NAMES) {
      const view = getToolMetadata(name);
      expect(view?.kind).toBe("QUERY");
      expect(view?.requirements?.capability).toBe("brain.read");
      expect(view?.requirements?.access).toBe("READ");
    }
  });

  it("NO query tool schema declares workspaceId or the as_of clock", () => {
    registerQueryToolBodies();
    for (const meta of QUERY_TOOL_BODIES) {
      const keys = Object.keys(meta.inputSchema ?? {});
      expect(keys).not.toContain("workspaceId");
      expect(keys).not.toContain("as_of");
      expect(keys).not.toContain("asOfClock");
    }
  });

  it("the registry STILL rejects a tool that declares a forbidden server-bound field", () => {
    // The ForbiddenSchemaFieldError path stays green: a tool that smuggles a
    // workspaceId into its schema fails at registration.
    const bad = defineTool({
      name: "bad_query",
      kind: "QUERY",
      requirements: { capability: "brain.read", access: "READ" },
      description: "x",
      inputSchema: { workspaceId: z.string() },
      audit: { externalSystem: null, verbInferrer: () => "QUERY", entityIdInferrer: () => null },
      requiresApproval: false,
      execute: async () => ({ ok: true, data: {} }),
    });
    expect(() => registerTool(bad)).toThrow(ForbiddenSchemaFieldError);
  });
});
