// Unit: the M10 procedural supersession + AC-7 deference logic, with no DB (all
// effects are injected). Asserts:
//   - first derive inserts a PROPOSED current row (no prior);
//   - a draft-over-draft (PROPOSED current) supersedes close-first;
//   - a derived draft against an APPROVED current DEFERS: a materially-same
//     derivation is a NO-OP (the confirmed version stays current); a genuine
//     update supersedes but CARRIES THE CONFIRMED WORDING FORWARD (not a
//     from-scratch contradiction), as a new PROPOSED draft;
//   - exactly one current row is asserted by the close-first ordering (close
//     happens BEFORE the insert).
//
// No em dashes (CLAUDE.md).

import { describe, expect, it } from "vitest";
import {
  supersedeDerivedProcedure,
  isMateriallySame,
  type CurrentProcedureRow,
  type ProcedureInsert,
  type ProcedureSupersedeEffects,
} from "../../src/application/services/ingest/procedural-supersession.js";

const BREADCRUMB = { provider: "GMAIL", externalId: "thread-x", permalink: "https://x" };

/** A recording effects harness: tracks the ORDER of close/insert calls + the rows. */
function harness(current: CurrentProcedureRow | null) {
  const calls: string[] = [];
  const inserted: ProcedureInsert[] = [];
  let closedId: string | null = null;
  const effects: ProcedureSupersedeEffects = {
    findCurrent: async () => current,
    closeCurrent: async (id) => {
      calls.push(`close:${id}`);
      closedId = id;
    },
    insert: async (ins) => {
      calls.push("insert");
      inserted.push(ins);
      return `new-${inserted.length}`;
    },
  };
  return { effects, calls, inserted, get closedId() { return closedId; } };
}

function input(statement: string, title = "Refund policy") {
  return {
    workspaceId: "ws-1",
    procedureKey: "gmail:policy:abc",
    title,
    statement,
    validFrom: new Date("2026-05-20T10:00:00Z"),
    breadcrumb: BREADCRUMB,
  };
}

describe("supersedeDerivedProcedure (AC-5 / AC-7)", () => {
  it("inserts a PROPOSED current row when there is no prior", async () => {
    const h = harness(null);
    const out = await supersedeDerivedProcedure(input("Refunds within 30 days."), h.effects);
    expect(out.kind).toBe("INSERTED_FIRST");
    expect(h.calls).toEqual(["insert"]);
    expect(h.inserted[0]?.status).toBe("PROPOSED");
    expect(h.inserted[0]?.isCurrent).toBe(true);
    expect(h.inserted[0]?.validTo).toBeNull();
  });

  it("supersedes a prior PROPOSED draft close-first (draft over draft)", async () => {
    const prior: CurrentProcedureRow = {
      id: "draft-1",
      status: "PROPOSED",
      title: "Refund policy",
      statement: "Refunds within 14 days.",
      validFrom: new Date("2026-05-10T10:00:00Z"),
    };
    const h = harness(prior);
    const out = await supersedeDerivedProcedure(input("Refunds within 30 days."), h.effects);
    expect(out.kind).toBe("SUPERSEDED_DRAFT");
    // Close BEFORE insert (the one-current invariant is never momentarily violated).
    expect(h.calls).toEqual(["close:draft-1", "insert"]);
    expect(h.inserted[0]?.status).toBe("PROPOSED");
    expect(h.inserted[0]?.supersedesId).toBe("draft-1");
    expect(h.inserted[0]?.statement).toBe("Refunds within 30 days.");
  });

  it("idempotent re-derive of an identical PROPOSED draft is a no-op", async () => {
    const prior: CurrentProcedureRow = {
      id: "draft-1",
      status: "PROPOSED",
      title: "Refund policy",
      statement: "Refunds within 30 days.",
      validFrom: new Date("2026-05-10T10:00:00Z"),
    };
    const h = harness(prior);
    const out = await supersedeDerivedProcedure(input("Refunds within 30 days."), h.effects);
    expect(out.kind).toBe("DEFERRED_NOOP");
    expect(h.calls).toEqual([]); // nothing written
  });

  it("DEFERS to an APPROVED current: a materially-same derivation is a NO-OP", async () => {
    const confirmed: CurrentProcedureRow = {
      id: "approved-1",
      status: "APPROVED",
      title: "Refund policy",
      statement: "We refund within 30 days of purchase.",
      validFrom: new Date("2026-05-10T10:00:00Z"),
    };
    const h = harness(confirmed);
    // A re-derivation that says the same thing (modulo whitespace/case) must NOT
    // clobber the confirmed version.
    const out = await supersedeDerivedProcedure(
      input("we refund within 30 days of purchase."),
      h.effects,
    );
    expect(out.kind).toBe("DEFERRED_NOOP");
    expect(h.calls).toEqual([]); // the confirmed APPROVED version stays current, untouched
  });

  it("DEFERS to an APPROVED current: a genuine update CARRIES THE CONFIRMED WORDING FORWARD", async () => {
    const confirmed: CurrentProcedureRow = {
      id: "approved-1",
      status: "APPROVED",
      title: "Refund policy (owner wording)",
      statement: "We refund within 30 days of purchase, no questions asked.",
      validFrom: new Date("2026-05-10T10:00:00Z"),
    };
    const h = harness(confirmed);
    // A from-scratch re-derivation that CONTRADICTS the confirmed wording.
    const out = await supersedeDerivedProcedure(
      input("Refunds are only offered within 7 days.", "Refund policy"),
      h.effects,
    );
    expect(out.kind).toBe("SUPERSEDED_CARRY_FORWARD");
    expect(h.calls).toEqual(["close:approved-1", "insert"]);
    const row = h.inserted[0];
    // The next version must reflect the owner's confirmed wording, NOT the
    // contradicting from-scratch draft. It carries the confirmed statement + title.
    expect(row?.statement).toBe("We refund within 30 days of purchase, no questions asked.");
    expect(row?.title).toBe("Refund policy (owner wording)");
    // It is a NEW PROPOSED draft (still needs re-confirmation) superseding the approved one.
    expect(row?.status).toBe("PROPOSED");
    expect(row?.supersedesId).toBe("approved-1");
    // It explicitly does NOT carry the contradicting derived statement.
    expect(row?.statement).not.toContain("7 days");
  });
});

describe("isMateriallySame", () => {
  it("normalizes whitespace + case", () => {
    expect(isMateriallySame("We refund  within 30 DAYS.", "we refund within 30 days.")).toBe(true);
    expect(isMateriallySame("Refund within 30 days.", "Refund within 7 days.")).toBe(false);
  });
});
