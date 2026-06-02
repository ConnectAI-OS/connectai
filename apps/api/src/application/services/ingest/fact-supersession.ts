// Bi-temporal fact supersession (M1; engineering.md ADR-3 / TR-3). Replaces the
// gmail-live spike's "skip if factKey exists" with valid-time interval-splitting
// so the temporal record stays correct, including under out-of-order async
// backfill (which arrives in M3 but whose supersession logic ships here).
//
// MODEL: a BrainFact is an assertion valid over [validFrom, validTo). validTo
// IS NULL marks the OPEN (currently-valid) interval. The invariant is: at most
// ONE open interval per (workspaceId, factKey). The partial unique index
// `brainfact_one_open_interval_per_key` (manual-indexes.sql) is the HARD backstop.
//
// SUPERSESSION RULES (interval-splitting, NOT blind-close):
//   - New fact is NEWER than the current open row (newValidFrom >= openValidFrom):
//     close the open row (validTo = newValidFrom, link supersededBy) and insert
//     the new fact as the new OPEN row. This is the common forward case.
//   - No open row exists: insert the new fact as the OPEN row.
//   - New fact is OLDER than the current open row (out-of-order backfill,
//     newValidFrom < openValidFrom): DO NOT touch the open row. Insert the
//     backfilled fact as a CLOSED historical interval [newValidFrom, openValidFrom)
//     between the existing intervals. The latest open row stays open. This is the
//     load-bearing "a backfilled OLDER fact never blindly closes the current open
//     row" behavior.
//   - Idempotent re-ingest: if an OPEN row already exists with the same statement
//     at the same validFrom, it is a no-op (no duplicate open row).
//
// PRIVACY: factKey + statement are DERIVED, no-PII content (deriveFactKey hashes
// the derived statement, not a name/address). Every BrainFact carries the thread
// breadcrumb. This module persists only derived statements.

import type { LakeRecord } from "@cobrain/connectors-core";

export type BrainFactKind =
  | "VOICE"
  | "POLICY"
  | "PREFERENCE"
  | "DECISION"
  | "PATTERN"
  | "CONTEXT";

/** The minimal shape of an existing open fact row this logic needs. */
export interface OpenFactRow {
  readonly id: string;
  readonly validFrom: Date;
  readonly statement: string;
}

/** A new fact to supersede-insert. */
export interface SupersedeFactInput {
  readonly workspaceId: string;
  readonly factKey: string;
  readonly statement: string;
  readonly kind: BrainFactKind;
  readonly confidence: number;
  readonly validFrom: Date;
  readonly breadcrumb: LakeRecord["breadcrumb"];
  readonly episodeId?: string;
}

/** The data for a single BrainFact insert. validTo null = open interval. */
export interface FactInsert {
  readonly workspaceId: string;
  readonly factKey: string;
  readonly statement: string;
  readonly kind: BrainFactKind;
  readonly confidence: number;
  readonly validFrom: Date;
  readonly validTo: Date | null;
  readonly breadcrumb: LakeRecord["breadcrumb"];
  readonly episodeId?: string;
  /** When set, this insert supersedes that prior fact id (the closed open row). */
  readonly supersedesId?: string;
}

/** Injected effects so the interval logic is unit-testable with no DB. */
export interface SupersedeFactEffects {
  /** Return the current OPEN row (validTo IS NULL) for (workspaceId, factKey), or null. */
  findOpenFact: (workspaceId: string, factKey: string) => Promise<OpenFactRow | null>;
  /** Close an open row: set validTo and (when newId is known) supersededBy linkage. */
  closeOpenFact: (factId: string, validTo: Date) => Promise<void>;
  /** Insert a new BrainFact row. Returns the new row id (for supersedesId linkage). */
  insertFact: (insert: FactInsert) => Promise<string>;
}

export type SupersedeOutcome =
  | { kind: "INSERTED_OPEN" } // first/forward case: new open row
  | { kind: "SUPERSEDED"; closedId: string } // closed prior open + inserted new open
  | { kind: "BACKFILLED_CLOSED" } // out-of-order older fact inserted as a closed interval
  | { kind: "NOOP_DUPLICATE" }; // identical open row already present

/**
 * Apply valid-time interval-splitting supersession for one fact. Pure of DB:
 * all effects are injected. Returns what it did (for assertions / counts).
 */
export async function supersedeFact(
  input: SupersedeFactInput,
  effects: SupersedeFactEffects,
): Promise<SupersedeOutcome> {
  const open = await effects.findOpenFact(input.workspaceId, input.factKey);

  // No open interval yet: this fact becomes the open row.
  if (!open) {
    await effects.insertFact(buildInsert(input, null, undefined));
    return { kind: "INSERTED_OPEN" };
  }

  // Idempotent re-ingest: an identical open row at the same validFrom is a no-op
  // (do not create a second open row, which the partial unique index forbids).
  if (
    open.statement.trim() === input.statement.trim() &&
    open.validFrom.getTime() === input.validFrom.getTime()
  ) {
    return { kind: "NOOP_DUPLICATE" };
  }

  // Out-of-order OLDER backfill: insert as a CLOSED interval ending where the
  // current open interval begins; never touch the open row. (ADR-3 / M3.)
  if (input.validFrom.getTime() < open.validFrom.getTime()) {
    await effects.insertFact(buildInsert(input, open.validFrom, undefined));
    return { kind: "BACKFILLED_CLOSED" };
  }

  // Forward case: close the current open row at the new validFrom, then insert
  // the new fact as the new open row, linked via supersedesId. Close FIRST so
  // the partial unique index never sees two open rows for the key.
  await effects.closeOpenFact(open.id, input.validFrom);
  await effects.insertFact(buildInsert(input, null, open.id));
  return { kind: "SUPERSEDED", closedId: open.id };
}

function buildInsert(
  input: SupersedeFactInput,
  validTo: Date | null,
  supersedesId: string | undefined,
): FactInsert {
  return {
    workspaceId: input.workspaceId,
    factKey: input.factKey,
    statement: input.statement,
    kind: input.kind,
    confidence: input.confidence,
    validFrom: input.validFrom,
    validTo,
    breadcrumb: input.breadcrumb,
    ...(input.episodeId ? { episodeId: input.episodeId } : {}),
    ...(supersedesId ? { supersedesId } : {}),
  };
}
