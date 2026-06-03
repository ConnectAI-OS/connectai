// Procedural supersession + AC-7 deference (M10). The append-and-supersede logic
// for the ProceduralRecord store, with the binding SR-5 / AC-7 rules baked in.
//
// THE INVARIANT (mirrors the BrainFact one-open-interval discipline): at most ONE
// isCurrent row per (workspaceId, procedureKey). The current row has validTo:null.
// Supersession is CLOSE-FIRST: close the prior current (validTo + supersededAt +
// isCurrent:false) BEFORE inserting the new current, so the store never shows two
// current rows for a key, even momentarily inside the transaction.
//
// SR-5 (binding): a freshly-DERIVED draft is status:PROPOSED and is NOT
// authoritative. Only an owner CONFIRM/EDIT promotes a draft to APPROVED current,
// which is the one record lookup_policy answers with.
//
// AC-7 DEFERENCE (the load-bearing learning rule). When a NEW derived PROPOSED
// draft arrives for a procedureKey:
//   - prior current is PROPOSED  -> supersede it (the newer draft wins; the store
//     keeps one PROPOSED current). Draft-over-draft is fine, no owner intent yet.
//   - prior current is APPROVED (owner-confirmed) -> DEFER. The derivation must NOT
//     overwrite or contradict the owner's confirmed version. Two sub-cases:
//       (a) the new derived statement is materially the SAME as the confirmed one
//           -> NO-OP: the confirmed APPROVED version stays current. Nothing written.
//       (b) the new derivation genuinely DIFFERS (a real update) -> supersede, but
//           carry the owner's CONFIRMED statement FORWARD as the base of the new
//           PROPOSED draft (so the next version VISIBLY reflects the confirmation,
//           it does NOT revert to a from-scratch contradiction). The new draft is
//           PROPOSED again (it still needs re-confirmation), and the supersession
//           chain (new PROPOSED supersedes the APPROVED) is the visible learning
//           record. (NOTE: the existing LearningSignal model is rigidly
//           insight+proposedAction-keyed and does not fit policy confirmation; the
//           ProceduralRecord supersession chain IS the learning record here.
//           LearningSignal remains the action-surface model.)
//
// PRIVACY (.claude/rules/database.md): procedureKey is a hash of the derived
// title (no PII); title + statement are stripEmails-guarded derived text; every
// row carries the source breadcrumb.
//
// Pure of DB: all effects are injected, so the deference rules are unit-testable
// with no database. No em dashes (CLAUDE.md).

import type { LakeRecord } from "@connectai/connectors-core";

export type ProcedureStatus = "PROPOSED" | "APPROVED" | "REJECTED";

/** The minimal current-row shape the supersession logic needs. */
export interface CurrentProcedureRow {
  readonly id: string;
  readonly status: ProcedureStatus;
  readonly title: string;
  readonly statement: string;
  readonly validFrom: Date;
}

/** A new procedure insert. validTo null = current open row. */
export interface ProcedureInsert {
  readonly workspaceId: string;
  readonly procedureKey: string;
  readonly title: string;
  readonly statement: string;
  readonly status: ProcedureStatus;
  readonly isCurrent: boolean;
  readonly validFrom: Date;
  readonly validTo: Date | null;
  readonly breadcrumb: LakeRecord["breadcrumb"];
  /** When set, this insert supersedes that prior row id. */
  readonly supersedesId?: string;
}

/** A new DERIVED draft to supersede-insert (always PROPOSED per SR-5). */
export interface DeriveProcedureInput {
  readonly workspaceId: string;
  readonly procedureKey: string;
  readonly title: string;
  readonly statement: string;
  readonly validFrom: Date;
  readonly breadcrumb: LakeRecord["breadcrumb"];
}

/** Injected effects so the deference logic is unit-testable with no DB. */
export interface ProcedureSupersedeEffects {
  /** Return the current row (isCurrent:true, validTo:null) for (workspaceId, procedureKey), or null. */
  findCurrent: (
    workspaceId: string,
    procedureKey: string,
  ) => Promise<CurrentProcedureRow | null>;
  /** Close a current row: set validTo + supersededAt + isCurrent:false. Targets one row. */
  closeCurrent: (id: string, supersededAt: Date) => Promise<void>;
  /** Insert a new ProceduralRecord row. Returns the new id (for supersedesId linkage). */
  insert: (insert: ProcedureInsert) => Promise<string>;
}

export type DeriveProcedureOutcome =
  | { kind: "INSERTED_FIRST" } // no prior current: new PROPOSED becomes current
  | { kind: "SUPERSEDED_DRAFT"; closedId: string } // prior PROPOSED draft superseded
  | { kind: "DEFERRED_NOOP" } // prior APPROVED, new derivation materially same: no-op
  | { kind: "SUPERSEDED_CARRY_FORWARD"; closedId: string }; // prior APPROVED, real update: carry confirmed wording forward

/**
 * Materially-same comparison for the AC-7 defer no-op. Conservative: a derived
 * draft that, normalized, equals the confirmed statement is the SAME policy
 * (defer, no-op). Anything else is treated as a genuine update (carry-forward).
 * Normalizes whitespace + case so trivial re-phrasing of the same text no-ops.
 */
export function isMateriallySame(a: string, b: string): boolean {
  const norm = (s: string) => s.trim().toLowerCase().replace(/\s+/g, " ");
  return norm(a) === norm(b);
}

/**
 * Apply the AC-7-aware supersede for ONE newly-derived draft. Pure of DB. A
 * derived draft is ALWAYS PROPOSED (SR-5): it never lands as APPROVED. Returns
 * what it did (for counts / assertions).
 */
export async function supersedeDerivedProcedure(
  input: DeriveProcedureInput,
  effects: ProcedureSupersedeEffects,
): Promise<DeriveProcedureOutcome> {
  const current = await effects.findCurrent(input.workspaceId, input.procedureKey);

  // No prior current: the derived draft becomes the (PROPOSED) current row.
  if (!current) {
    await effects.insert(buildDerivedInsert(input, input.statement, undefined));
    return { kind: "INSERTED_FIRST" };
  }

  // Prior current is an owner-CONFIRMED (APPROVED) version: DEFER (AC-7).
  if (current.status === "APPROVED") {
    // (a) The new derivation is materially the same as the confirmed version:
    //     no-op. The confirmed APPROVED version stays current (the learning held).
    if (isMateriallySame(input.statement, current.statement)) {
      return { kind: "DEFERRED_NOOP" };
    }
    // (b) A genuine update: supersede the APPROVED version with a NEW PROPOSED
    //     draft, but CARRY THE OWNER'S CONFIRMED WORDING FORWARD as the base, so
    //     the next version reflects the confirmation (it does not contradict it
    //     from scratch). The new draft still needs re-confirmation (PROPOSED).
    //     The carried-forward statement is the confirmed wording; we keep the
    //     confirmed TITLE too (the owner's authoritative label). close-first.
    await effects.closeCurrent(current.id, new Date());
    await effects.insert(
      buildDerivedInsert(
        { ...input, title: current.title },
        current.statement,
        current.id,
      ),
    );
    return { kind: "SUPERSEDED_CARRY_FORWARD", closedId: current.id };
  }

  // Prior current is a PROPOSED draft. If the new derivation is materially the
  // same, it is an idempotent re-ingest: no-op (do not churn the chain).
  if (isMateriallySame(input.statement, current.statement)) {
    return { kind: "DEFERRED_NOOP" };
  }

  // Draft-over-draft update: supersede the prior PROPOSED draft (close-first),
  // the newer draft becomes the PROPOSED current. No owner intent to preserve yet.
  await effects.closeCurrent(current.id, new Date());
  await effects.insert(buildDerivedInsert(input, input.statement, current.id));
  return { kind: "SUPERSEDED_DRAFT", closedId: current.id };
}

function buildDerivedInsert(
  input: DeriveProcedureInput,
  statement: string,
  supersedesId: string | undefined,
): ProcedureInsert {
  return {
    workspaceId: input.workspaceId,
    procedureKey: input.procedureKey,
    title: input.title,
    statement,
    status: "PROPOSED", // SR-5: a derived draft is never authoritative.
    isCurrent: true,
    validFrom: input.validFrom,
    validTo: null,
    breadcrumb: input.breadcrumb,
    ...(supersedesId ? { supersedesId } : {}),
  };
}
