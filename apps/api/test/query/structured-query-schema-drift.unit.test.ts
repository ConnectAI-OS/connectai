// Drift guard: the apps/api `structuredQuerySchema` (schemas.ts) is RE-DECLARED
// byte-identically from the tool-bus stub (packages/tool-bus queries.ts). The
// tool-bus barrel deliberately does NOT export its QUERY_TOOLS / stub schema
// (see packages/tool-bus/src/index.ts), so we cannot import the stub object
// across the package boundary to compare it directly.
//
// So this test asserts the two stay in lockstep two ways:
//   1. the apps/api schema's TOP-LEVEL key set equals the expected key set (the
//      same keys the tool-bus stub declares); byte-identity of the field bodies
//      is held by the existing registration drift coverage (registration.unit
//      registers all 9 real bodies through the same registry guards the stubs
//      pass, which would throw on a structural mismatch);
//   2. a representative set of specs (a valid count spec, a valid ranking spec,
//      and an INVALID spec that adds a server-bound `workspaceId`) parse
//      IDENTICALLY (same success / failure) under the apps/api schema, matching
//      the contract the tool-bus stub enforces.

import { describe, expect, it } from "vitest";
import { z } from "zod";
import { structuredQuerySchema } from "../../src/application/services/query/tools/schemas.js";

// The top-level keys the tool-bus stub declares (queries.ts), byte-for-byte.
const EXPECTED_KEYS = [
  "source",
  "filters",
  "timeRange",
  "groupBy",
  "aggregate",
  "timeBucket",
  "orderBy",
  "join",
  "limit",
] as const;

// A STRICT object so an extra field (e.g. a smuggled workspaceId) is a parse
// FAILURE, exactly as the registry's closed-schema guard treats the stub.
const apiObject = z.strictObject(structuredQuerySchema);

describe("structured_query schema drift (apps/api <-> tool-bus stub)", () => {
  it("apps/api schema top-level keys equal the expected (tool-bus) key set", () => {
    expect(Object.keys(structuredQuerySchema).sort()).toEqual(
      [...EXPECTED_KEYS].sort(),
    );
  });

  it("a valid count spec parses successfully", () => {
    const spec = {
      source: "episodes",
      filters: [{ field: "provider", op: "eq", value: "GMAIL" }],
      timeRange: { field: "occurredAt", from: "2026-01-01" },
      aggregate: { fn: "count" },
    };
    expect(apiObject.safeParse(spec).success).toBe(true);
  });

  it("a valid ranking spec parses successfully", () => {
    const spec = {
      source: "participants",
      filters: [{ field: "role", op: "eq", value: "ORIGINATOR" }],
      groupBy: ["participantEntityId"],
      aggregate: { fn: "count" },
      orderBy: [{ key: "agg", dir: "desc" }],
      limit: 10,
    };
    expect(apiObject.safeParse(spec).success).toBe(true);
  });

  it("an invalid spec with a smuggled workspaceId FAILS to parse", () => {
    const spec = {
      source: "episodes",
      aggregate: { fn: "count" },
      workspaceId: "ws_should_not_be_here",
    };
    expect(apiObject.safeParse(spec).success).toBe(false);
  });

  // Body-drift guards: these would FAIL if a cap / enum / default silently
  // drifted from the tool-bus stub contract, beyond the top-level key-set check.
  // (Byte-identity of the stub schema is convention-held: the tool-bus barrel
  // does not export its stub, so we assert the apps/api schema directly.)

  it("a filters array of length 10 parses but length 11 fails (.max(10) cap)", () => {
    const oneFilter = { field: "provider", op: "eq", value: "GMAIL" };
    const ten = {
      source: "episodes",
      aggregate: { fn: "count" },
      filters: Array.from({ length: 10 }, () => ({ ...oneFilter })),
    };
    const eleven = {
      source: "episodes",
      aggregate: { fn: "count" },
      filters: Array.from({ length: 11 }, () => ({ ...oneFilter })),
    };
    expect(apiObject.safeParse(ten).success).toBe(true);
    expect(apiObject.safeParse(eleven).success).toBe(false);
  });

  it("an invalid op enum value fails to parse", () => {
    const spec = {
      source: "episodes",
      aggregate: { fn: "count" },
      filters: [{ field: "provider", op: "like", value: "GMAIL" }],
    };
    expect(apiObject.safeParse(spec).success).toBe(false);
  });

  it("an omitted limit yields the default 100", () => {
    const parsed = apiObject.safeParse({
      source: "episodes",
      aggregate: { fn: "count" },
    });
    expect(parsed.success).toBe(true);
    if (parsed.success) {
      expect(parsed.data.limit).toBe(100);
    }
  });

  it("a valid pre-modeled join spec parses; an off-enum join.on fails", () => {
    const good = {
      source: "participants",
      join: {
        on: "participants_also_in",
        filters: [{ field: "provider", op: "eq", value: "GOOGLE_CALENDAR" }],
      },
      aggregate: { fn: "count", distinct: true, field: "participantHandle" },
    };
    const bad = {
      source: "participants",
      join: { on: "evil_join" },
      aggregate: { fn: "count" },
    };
    expect(apiObject.safeParse(good).success).toBe(true);
    expect(apiObject.safeParse(bad).success).toBe(false);
  });

  it("aggregate.distinct accepts a boolean and rejects a non-boolean", () => {
    const good = {
      source: "participants",
      aggregate: { fn: "count", distinct: true, field: "participantHandle" },
    };
    const bad = {
      source: "participants",
      aggregate: { fn: "count", distinct: "yes", field: "participantHandle" },
    };
    expect(apiObject.safeParse(good).success).toBe(true);
    expect(apiObject.safeParse(bad).success).toBe(false);
  });

  it("an orderBy with no dir yields the default 'desc'", () => {
    const parsed = apiObject.safeParse({
      source: "participants",
      groupBy: ["participantEntityId"],
      aggregate: { fn: "count" },
      orderBy: [{ key: "agg" }],
    });
    expect(parsed.success).toBe(true);
    if (parsed.success) {
      expect(parsed.data.orderBy?.[0]?.dir).toBe("desc");
    }
  });
});
