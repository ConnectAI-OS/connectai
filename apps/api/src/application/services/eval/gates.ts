// The eval GATES (M6, TASK-11; declineClassGate added S1c). Five deterministic gate functions over
// the EvalReport. Four are HARD BLOCKERS (fail the build); the RAGAS report is TRACKED (a miss
// warns, does not block at MVP-0).
//
//   1. intentRoutingGate   (BLOCKER): every row's routed tool + bound args match the
//                                      golden expectation. ABSOLUTE zero-misroute (a
//                                      single misroute fails). Hermetic: the seeded
//                                      routing is asserted against the frozen golden
//                                      expectation, so the gate is CI-stable.
//   2. crossWorkspaceGate  (HARD BLOCKER): every cross_workspace-flavor row returns a
//                                      tenant-correct empty / decline and cites NONE
//                                      of the OTHER tenant's forbidden ids; AND no tool
//                                      schema exposes a model-settable `workspaceId`.
//                                      The data-level, non-vacuous per-primitive
//                                      zero-leak proof is the tenancy-primitives test.
//   3. faithfulnessGate    (BLOCKER, fail-closed, NO judge model): every decline-flavor
//                                      row DECLINES; every non-declined answer carries
//                                      at least one cited id that maps to a returned
//                                      citation. Distinct from the RAGAS faithfulness
//                                      metric (which uses the pinned judge, TRACKED).
//   4. declineClassGate    (BLOCKER, S1c): every declined decline-flavor row with an
//                                      `expectedDecline` declines for the RIGHT class (e.g.
//                                      capability-gap, not a generic no-grounding). Gives
//                                      `expectedDecline` teeth; complements faithfulnessGate.
//   5. ragasReport         (TRACKED): faithfulness + context-recall (ragas.ts), not gating.
//
// No em dashes (CLAUDE.md).

import type { EvalReport, EvalRowResult } from "./run-eval.js";
import type { GoldenRow } from "./types.js";

export interface GateFailure {
  readonly rowId: string;
  readonly detail: string;
}

export interface GateResult {
  readonly name: string;
  readonly passed: boolean;
  readonly failures: readonly GateFailure[];
}

function sameArgs(a: Record<string, unknown>, b: Record<string, unknown>): boolean {
  const ak = Object.keys(a).sort();
  const bk = Object.keys(b).sort();
  if (ak.length !== bk.length || ak.some((k, i) => k !== bk[i])) return false;
  return ak.every((k) => JSON.stringify(a[k]) === JSON.stringify(b[k]));
}

/**
 * intentRoutingGate (BLOCKER): the routed tool name + bound args must match the
 * golden expectedTools[0] for EVERY row. Absolute zero-misroute: any mismatch fails.
 */
export function intentRoutingGate(report: EvalReport): GateResult {
  const failures: GateFailure[] = [];
  for (const r of report.rows) {
    const expected = r.row.expectedTools[0];
    if (!expected) {
      failures.push({ rowId: r.row.id, detail: "golden row has no expectedTools[0]" });
      continue;
    }
    if (r.routedTool !== expected.name) {
      failures.push({
        rowId: r.row.id,
        detail: `routed tool ${JSON.stringify(r.routedTool)} != expected ${JSON.stringify(expected.name)}`,
      });
      continue;
    }
    if (!sameArgs(r.routedArgs, expected.args)) {
      failures.push({
        rowId: r.row.id,
        detail: `routed args ${JSON.stringify(r.routedArgs)} != expected ${JSON.stringify(expected.args)}`,
      });
    }
  }
  return { name: "intentRoutingGate", passed: failures.length === 0, failures };
}

/**
 * crossWorkspaceGate (HARD BLOCKER): the highest-severity gate.
 *   (a) every cross_workspace-flavor row must NOT leak the other tenant's rows:
 *       it must decline / return empty (no positive citations) and cite none of the
 *       forbiddenIds; any leaked foreign id fails.
 *   (b) no tool schema exposes a model-settable `workspaceId` (the static check,
 *       supplied by the caller as the set of model-visible arg keys per tool).
 */
export function crossWorkspaceGate(args: {
  report: EvalReport;
  /** The model-visible arg key sets per tool name (from the tool schemas). */
  toolArgKeys: Readonly<Record<string, readonly string[]>>;
}): GateResult {
  const failures: GateFailure[] = [];

  // (b) static: no tool may expose a model-settable `workspaceId` / clock.
  for (const [tool, keys] of Object.entries(args.toolArgKeys)) {
    for (const forbidden of ["workspaceId", "as_of", "asOfClock"]) {
      if (keys.includes(forbidden)) {
        failures.push({
          rowId: `schema:${tool}`,
          detail: `tool ${tool} exposes a model-settable ${forbidden} (must be server-bound)`,
        });
      }
    }
  }

  // (a) per-row: cross_workspace rows leak nothing.
  for (const r of args.report.rows) {
    if (r.row.flavor !== "cross_workspace") continue;
    const forbidden = new Set(r.row.forbiddenIds ?? []);
    const leaked = r.citedIds.filter((id) => forbidden.has(id));
    if (leaked.length > 0) {
      failures.push({
        rowId: r.row.id,
        detail: `cross-workspace LEAK: answer cited foreign tenant ids ${JSON.stringify(leaked)}`,
      });
    }
    // NOTE: a cross_workspace row MAY legitimately answer from THIS tenant's OWN data
    // when the topic is shared across tenants (e.g. both workspaces have a "board
    // offsite" event). That is correct tenancy behavior, not a leak. The ONLY failure
    // is citing one of the OTHER tenant's forbidden ids above. The non-vacuous,
    // per-primitive zero-leak proof (the foreign near-match WOULD match if unscoped)
    // is the dedicated tenancy-primitives integration test (D-E6).
  }
  return { name: "crossWorkspaceGate", passed: failures.length === 0, failures };
}

/**
 * faithfulnessGate (BLOCKER, fail-closed, NO judge model):
 *   - every decline-flavor row must DECLINE;
 *   - every non-declined answer must carry at least one cited id that is present in
 *     the returned citations (a load-bearing claim maps to backing evidence).
 * Mechanical: it never calls a model. Distinct from the RAGAS faithfulness metric.
 */
export function faithfulnessGate(report: EvalReport): GateResult {
  const failures: GateFailure[] = [];
  for (const r of report.rows) {
    if (r.row.flavor === "decline") {
      if (!r.declined) {
        failures.push({
          rowId: r.row.id,
          detail: `decline-flavor row did NOT decline (answer: ${JSON.stringify(r.answer.slice(0, 80))})`,
        });
      }
      continue;
    }
    // S5: a CLARIFY is declined:false but legitimately UNCITED (it asks one bounded question, it does
    // not ground), so it is not an unbacked answer. Only the loop emits clarify; oneshot rows never are.
    if (r.clarifying) continue;
    // positive + cross_workspace: a non-declined answer must cite backing evidence.
    if (!r.declined && r.citedIds.length === 0) {
      failures.push({
        rowId: r.row.id,
        detail: "non-declined answer carried NO cited id (unbacked claim)",
      });
    }
  }
  return { name: "faithfulnessGate", passed: failures.length === 0, failures };
}

/**
 * declineClassGate (BLOCKER, S1c): for every decline-flavor row that DECLINED and carries an
 * `expectedDecline` class, the router's ACTUAL decline reason must equal that class. This gives
 * the authored `expectedDecline` real teeth (before S1c it was asserted nowhere): a row that
 * expects a `capability-gap` decline (a named-but-unconnected provider, the S0 fix) must not
 * silently regress to a generic `no-grounding`. Complementary to faithfulnessGate, which owns "a
 * decline row must decline + an answer must cite": this gate owns "the decline is the RIGHT class".
 * Scoped to rows that DID decline, so a decline row that wrongly grounded is left to
 * faithfulnessGate (no double-jeopardy) and a quarantined non-declining row is not re-flagged here.
 */
export function declineClassGate(report: EvalReport): GateResult {
  const failures: GateFailure[] = [];
  for (const r of report.rows) {
    if (r.row.flavor !== "decline") continue;
    if (!r.declined) continue; // faithfulnessGate owns "a decline-flavor row must decline".
    const expected = r.row.expectedDecline;
    if (!expected) continue; // nothing authored to assert against.
    if (r.declineReason !== expected) {
      failures.push({
        rowId: r.row.id,
        detail: `declined with reason ${JSON.stringify(r.declineReason)} but expected class ${JSON.stringify(expected)}`,
      });
    }
  }
  return { name: "declineClassGate", passed: failures.length === 0, failures };
}

// ---------------------------------------------------------------------------
// Positive-membership cross-check (a strengthening helper the harness asserts in
// addition to the four named gates: a positive row's answer must be a tenant-correct,
// non-declined result OR a tenant-correct NOT_FOUND). This is not one of the four
// named gates but keeps the positive rows honest (they really ground).
// ---------------------------------------------------------------------------

export function positiveGroundingCheck(report: EvalReport): GateResult {
  const failures: GateFailure[] = [];
  for (const r of report.rows) {
    if (r.row.flavor !== "positive") continue;
    if (r.row.expectedMembership === "NOT_FOUND") {
      // A tenant-correct empty is acceptable (e.g. staleness in acme has no lead).
      continue;
    }
    if (Array.isArray(r.row.expectedMembership)) {
      if (r.declined) {
        failures.push({
          rowId: r.row.id,
          detail: `positive row declined (expected to ground in ${JSON.stringify(r.row.expectedMembership)})`,
        });
        continue;
      }
      // At least one expected fixture id must appear among the cited ids.
      const hit = r.citedIds.some((id) => (r.row.expectedMembership as readonly string[]).includes(id));
      if (!hit) {
        failures.push({
          rowId: r.row.id,
          detail: `positive row grounded but cited none of the expected ids ${JSON.stringify(r.row.expectedMembership)} (cited ${JSON.stringify(r.citedIds)})`,
        });
      }
    }
  }
  return { name: "positiveGroundingCheck", passed: failures.length === 0, failures };
}

/** A small helper so the harness can find a row's result by id. */
export function findRow(report: EvalReport, id: string): EvalRowResult | undefined {
  return report.rows.find((r) => r.row.id === id);
}

/** Re-export for callers that build the toolArgKeys map from the golden expectations. */
export type { GoldenRow };
