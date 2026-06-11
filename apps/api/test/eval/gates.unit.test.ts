// Unit: the intent-routing gate has TEETH on arg-binding (M6 FIX-1).
//
// The gate is now fed the args the router ACTUALLY EXECUTED (captured at the
// dispatch seam in run-eval.ts), not a copy of the golden seed. This unit test
// proves the gate logic FAILS when the executed bound args diverge from the
// golden expectation, in the exact ways a router arg-binding regression would
// manifest:
//   - a REQUIRED bound arg is dropped / defaulted to the wrong value (e.g. the
//     `as_of` tool stops threading the golden `asOf` instant);
//   - a bound arg is renamed;
//   - a foreign `workspaceId` is smuggled into the executed args (a strip
//     regression: the router failed to delete the server-bound key).
// And it PASSES when the executed args match the golden expectation, so the
// gate is not merely always-failing.
//
// No em dashes (CLAUDE.md).

import { describe, expect, it } from "vitest";
import {
  intentRoutingGate,
  faithfulnessGate,
  declineClassGate,
} from "../../src/application/services/eval/gates.js";
import type { EvalReport, EvalRowResult } from "../../src/application/services/eval/run-eval.js";
import type { GoldenRow } from "../../src/application/services/eval/types.js";

// A minimal golden row whose expectedTools[0] is the `as_of` tool bound to a
// specific golden instant, mirroring the real golden temporal-positive row.
function asOfRow(): GoldenRow {
  return {
    id: "temporal-positive-0",
    intentGroup: "temporal",
    flavor: "positive",
    phrasing: "What was the Initech deal stage as of mid April?",
    workspace: "ws-acme",
    expectedTools: [{ name: "as_of", args: { asOf: "2026-04-20T00:00:00Z" } }],
    expectedMembership: ["fct_demo"],
  };
}

// Build a one-row EvalReport whose ROUTED (executed) tool/args are supplied by
// the caller, so we can simulate what runEval captured at the dispatch seam.
function reportWith(routedTool: string, routedArgs: Record<string, unknown>): EvalReport {
  const row = asOfRow();
  const result: EvalRowResult = {
    row,
    routedTool,
    routedArgs,
    declined: false,
    citedIds: ["fct_demo"],
    citationProviders: ["GMAIL"],
    answer: "stage was Negotiation [fct_demo]",
    providers: ["GMAIL"],
    staleByProvider: {},
  };
  return { rows: [result] };
}

describe("intentRoutingGate teeth (arg-binding)", () => {
  it("PASSES when the executed args match the golden expectation", () => {
    const gate = intentRoutingGate(reportWith("as_of", { asOf: "2026-04-20T00:00:00Z" }));
    expect(gate.passed).toBe(true);
    expect(gate.failures).toHaveLength(0);
  });

  it("FAILS when the router DROPPED the bound arg (as_of executed WITHOUT asOf)", () => {
    // A router regression: as_of's required `asOf` defaulted to "now" instead of
    // threading the golden instant. Executed args == {} (or a wrong instant) !=
    // golden { asOf: "2026-04-20T00:00:00Z" }.
    const gate = intentRoutingGate(reportWith("as_of", {}));
    expect(gate.passed).toBe(false);
    expect(gate.failures.some((f) => f.rowId === "temporal-positive-0")).toBe(true);
  });

  it("FAILS when the router substituted the WRONG bound instant for asOf", () => {
    const gate = intentRoutingGate(reportWith("as_of", { asOf: "2099-01-01T00:00:00Z" }));
    expect(gate.passed).toBe(false);
    expect(gate.failures[0]?.detail).toMatch(/routed args/);
  });

  it("FAILS when the router RENAMED the bound arg", () => {
    const gate = intentRoutingGate(reportWith("as_of", { as_of_instant: "2026-04-20T00:00:00Z" }));
    expect(gate.passed).toBe(false);
  });

  it("FAILS when a foreign workspaceId was SMUGGLED into the executed args (strip regression)", () => {
    // The router is supposed to delete a model-smuggled workspaceId before
    // dispatch. If it failed to, the executed args carry a foreign workspaceId,
    // and the gate (executed != golden, which has no workspaceId) catches it.
    const gate = intentRoutingGate(
      reportWith("as_of", { asOf: "2026-04-20T00:00:00Z", workspaceId: "ws-globex" }),
    );
    expect(gate.passed).toBe(false);
    expect(gate.failures[0]?.detail).toMatch(/workspaceId/);
  });
});

describe("faithfulnessGate clarify handling (S5)", () => {
  // A CLARIFY result: the loop asked one bounded question (declined:false, clarifying:true) and grounded
  // NOTHING (zero citations). The gate must NOT flag it as an unbacked answer.
  function clarifyResult(clarifying: boolean): EvalReport {
    const row: GoldenRow = {
      id: "clarify-row-0",
      intentGroup: "entity",
      flavor: "positive",
      phrasing: "who owns it?",
      workspace: "ws-acme",
      expectedTools: [{ name: "get_entity", args: { name: "acme" } }],
      expectedMembership: "NOT_FOUND",
    };
    const result: EvalRowResult = {
      row,
      routedTool: "get_entity",
      routedArgs: { name: "acme" },
      declined: false,
      ...(clarifying ? { clarifying: true } : {}),
      citedIds: [],
      citationProviders: [],
      answer: "Which Acme do you mean?",
      providers: [],
      staleByProvider: {},
    };
    return { rows: [result] };
  }

  it("a clarify (declined:false, clarifying:true, zero citations) PASSES the faithfulness gate", () => {
    expect(faithfulnessGate(clarifyResult(true)).passed).toBe(true);
  });

  it("the SAME shape WITHOUT clarifying FAILS (proves the guard is load-bearing, not vacuous)", () => {
    const gate = faithfulnessGate(clarifyResult(false));
    expect(gate.passed).toBe(false);
    expect(gate.failures.some((f) => f.rowId === "clarify-row-0")).toBe(true);
  });
});

describe("declineClassGate (S1c: the decline is the RIGHT class)", () => {
  // A minimal decline-flavor row + result. `expectedDecline` is optional on the row; the result's
  // `declineReason` is what the router actually emitted.
  const baseRow: Omit<GoldenRow, "id" | "expectedDecline"> = {
    intentGroup: "fact_filter",
    flavor: "decline",
    phrasing: "What came up in Slack?",
    workspace: "ws-acme",
    expectedTools: [{ name: "semantic_search", args: { query: "Slack channel decisions", topK: 10 } }],
    expectedMembership: "DECLINE",
  };
  const baseResult: Omit<EvalRowResult, "row" | "declined" | "declineReason"> = {
    routedTool: "semantic_search",
    routedArgs: { query: "Slack channel decisions", topK: 10 },
    citedIds: [],
    citationProviders: [],
    answer: "",
    providers: [],
    staleByProvider: {},
  };

  it("PASSES when a declined row's reason equals its expectedDecline class", () => {
    const report: EvalReport = {
      rows: [
        {
          row: { ...baseRow, id: "cap-0", expectedDecline: "capability-gap" },
          declined: true,
          declineReason: "capability-gap",
          ...baseResult,
        },
      ],
    };
    expect(declineClassGate(report).passed).toBe(true);
  });

  it("FAILS (teeth) when a capability-gap row declines with a generic no-grounding", () => {
    const report: EvalReport = {
      rows: [
        {
          row: { ...baseRow, id: "cap-1", expectedDecline: "capability-gap" },
          declined: true,
          declineReason: "no-grounding",
          ...baseResult,
        },
      ],
    };
    const res = declineClassGate(report);
    expect(res.passed).toBe(false);
    expect(res.failures[0]?.rowId).toBe("cap-1");
    expect(res.failures[0]?.detail).toContain("capability-gap");
  });

  it("SKIPS a decline row that did not decline (faithfulnessGate owns that)", () => {
    const report: EvalReport = {
      rows: [
        {
          row: { ...baseRow, id: "cap-2", expectedDecline: "capability-gap" },
          declined: false,
          ...baseResult,
        },
      ],
    };
    expect(declineClassGate(report).passed).toBe(true);
  });

  it("SKIPS a declined row with no authored expectedDecline", () => {
    const report: EvalReport = {
      rows: [
        {
          row: { ...baseRow, id: "cap-3" },
          declined: true,
          declineReason: "no-grounding",
          ...baseResult,
        },
      ],
    };
    expect(declineClassGate(report).passed).toBe(true);
  });

  it("is class-agnostic: a coverage-limit row declining as stale FAILS while a correct row PASSES", () => {
    // The gate is plain reason equality, not capability-gap-specific. A mixed report must collect a
    // failure ONLY for the mismatched row and leave the correctly-classed row untouched.
    const report: EvalReport = {
      rows: [
        {
          row: { ...baseRow, id: "cov-ok", expectedDecline: "coverage-limit" },
          declined: true,
          declineReason: "coverage-limit",
          ...baseResult,
        },
        {
          row: { ...baseRow, id: "cov-bad", expectedDecline: "coverage-limit" },
          declined: true,
          declineReason: "stale",
          ...baseResult,
        },
      ],
    };
    const res = declineClassGate(report);
    expect(res.passed).toBe(false);
    expect(res.failures).toHaveLength(1);
    expect(res.failures[0]?.rowId).toBe("cov-bad");
    expect(res.failures[0]?.detail).toContain("coverage-limit");
  });

  it("accumulates one failure per mismatched row (no early return)", () => {
    const report: EvalReport = {
      rows: [
        {
          row: { ...baseRow, id: "bad-0", expectedDecline: "capability-gap" },
          declined: true,
          declineReason: "no-grounding",
          ...baseResult,
        },
        {
          row: { ...baseRow, id: "bad-1", expectedDecline: "coverage-limit" },
          declined: true,
          declineReason: "no-grounding",
          ...baseResult,
        },
      ],
    };
    const res = declineClassGate(report);
    expect(res.passed).toBe(false);
    expect(res.failures.map((f) => f.rowId).sort()).toEqual(["bad-0", "bad-1"]);
  });
});
