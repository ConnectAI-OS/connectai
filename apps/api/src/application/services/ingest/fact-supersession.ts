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
//     backfilled fact as a CLOSED historical interval that does NOT overlap any
//     existing interval. If it lands INSIDE an existing closed interval, that
//     interval is SPLIT (trimmed to end at newValidFrom; the backfill takes the
//     rest). If it lands in a GAP, its upper bound is the start of the next
//     interval (smallest existing validFrom strictly greater than newValidFrom).
//     So inserting open@100, backfill@10, backfill@50 yields the non-overlapping
//     [10,50), [50,100), open@100. The latest open row stays open. This is the
//     load-bearing "a backfilled OLDER fact never blindly closes the current open
//     row" behavior.
//   - Idempotent re-ingest: if an OPEN row already exists with the same statement
//     at the same validFrom, it is a no-op (no duplicate open row).
//
// PRIVACY: factKey + statement are DERIVED, no-PII content (deriveFactKey hashes
// the derived statement, not a name/address). Every BrainFact carries the thread
// breadcrumb. This module persists only derived statements.

import type { LakeRecord } from "@connectai/connectors-core";

export type BrainFactKind =
  | "VOICE"
  | "POLICY"
  | "PREFERENCE"
  | "DECISION"
  | "PATTERN"
  | "CONTEXT";

/** Owner-approval status of a fact (mirrors the BrainStatus enum). */
export type BrainFactStatus = "PROPOSED" | "APPROVED" | "REJECTED";

/** The minimal shape of an existing open fact row this logic needs. */
export interface OpenFactRow {
  readonly id: string;
  readonly validFrom: Date;
  readonly statement: string;
  /**
   * The open row's approval status, used for the SR-5/ED-10 deference rule: a
   * freshly-MINED preference (status PROPOSED) must never supersede an owner
   * confirmed (APPROVED) version of the same key. Optional so existing callers /
   * test stubs that omit it are treated as APPROVED (the prior default behavior,
   * where every fact was APPROVED and there was no deference).
   */
  readonly status?: BrainFactStatus;
}

/**
 * A CLOSED interval [validFrom, validTo) that strictly covers a point in time:
 * validFrom <= t < validTo. Used to SPLIT the containing interval when an
 * out-of-order backfill lands inside an already-closed interval.
 */
export interface CoveringInterval {
  readonly id: string;
  readonly validFrom: Date;
  readonly validTo: Date;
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
  /**
   * The owner-approval status to write (ED-10). Defaults to APPROVED so the
   * general fact extractor and every existing caller are unchanged. The preference
   * miner passes PROPOSED so a mined preference is never auto-trusted.
   */
  readonly status?: BrainFactStatus;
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
  /** Owner-approval status to persist (defaults to APPROVED at the sink when omitted). */
  readonly status?: BrainFactStatus;
  /** When set, this insert supersedes that prior fact id (the closed open row). */
  readonly supersedesId?: string;
}

/** Injected effects so the interval logic is unit-testable with no DB. */
export interface SupersedeFactEffects {
  /** Return the current OPEN row (validTo IS NULL) for (workspaceId, factKey), or null. */
  findOpenFact: (workspaceId: string, factKey: string) => Promise<OpenFactRow | null>;
  /**
   * Return the SMALLEST existing validFrom strictly greater than `after` for
   * (workspaceId, factKey), across ALL rows (closed AND open), or null when none
   * exists. This is the start of the NEXT interval, used to upper-bound a
   * backfilled older fact that falls in a GAP (no closed interval covers it), so
   * multiple out-of-order backfills never overlap.
   */
  findNextValidFromAfter: (
    workspaceId: string,
    factKey: string,
    after: Date,
  ) => Promise<Date | null>;
  /**
   * Return the CLOSED interval that strictly covers `at` (validFrom <= at <
   * validTo) for (workspaceId, factKey), or null when none does. When a backfill
   * lands INSIDE an existing closed interval, that interval is SPLIT: it is
   * trimmed to end at the backfill's validFrom, and the backfill takes the rest of
   * its span. (The open row is never returned here: its validTo is null.)
   */
  findCoveringClosedInterval: (
    workspaceId: string,
    factKey: string,
    at: Date,
  ) => Promise<CoveringInterval | null>;
  /**
   * Set a row's validTo by id (closes the open row in the forward case; trims a
   * covering closed interval in the backfill-split case). Targets exactly one row.
   */
  setFactValidTo: (factId: string, validTo: Date) => Promise<void>;
  /** Insert a new BrainFact row. Returns the new row id (for supersedesId linkage). */
  insertFact: (insert: FactInsert) => Promise<string>;
}

export type SupersedeOutcome =
  | { kind: "INSERTED_OPEN" } // first/forward case: new open row
  | { kind: "SUPERSEDED"; closedId: string } // closed prior open + inserted new open
  | { kind: "BACKFILLED_CLOSED" } // out-of-order older fact inserted as a closed interval
  | { kind: "NOOP_DUPLICATE" } // identical open row already present
  | { kind: "DEFERRED_TO_APPROVED" }; // SR-5/ED-10: a mined PROPOSED fact yielded to an owner-APPROVED open row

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

  // SR-5 / ED-10 DEFERENCE (load-bearing): a freshly-MINED preference (status
  // PROPOSED) must never alter an owner-CONFIRMED (APPROVED) version of the same
  // key. Mining runs continuously; without this guard a re-mine would close the
  // owner's approved interval and re-open a PROPOSED one, silently DEMOTING a
  // confirmed preference back to unapproved. So a PROPOSED input yields (no-op)
  // when the current open row is APPROVED. An APPROVED input (the general
  // extractor's default, and the prior behavior for every fact) never defers, so
  // existing supersession is unchanged. The open row's status defaults to APPROVED
  // when a caller's findOpenFact omits it (the pre-ED-10 world).
  const inputStatus = input.status ?? "APPROVED";
  const openStatus = open.status ?? "APPROVED";
  if (inputStatus === "PROPOSED" && openStatus === "APPROVED") {
    return { kind: "DEFERRED_TO_APPROVED" };
  }

  // Idempotent re-ingest: an identical open row at the same validFrom is a no-op
  // (do not create a second open row, which the partial unique index forbids).
  if (
    open.statement.trim() === input.statement.trim() &&
    open.validFrom.getTime() === input.validFrom.getTime()
  ) {
    return { kind: "NOOP_DUPLICATE" };
  }

  // Out-of-order OLDER backfill: insert as a CLOSED interval, never touching the
  // open row (ADR-3 / M3). The upper bound is chosen so multiple out-of-order
  // backfills never overlap:
  //   (a) If the backfill lands INSIDE an existing CLOSED interval, SPLIT it: trim
  //       the covering interval to end at the backfill's validFrom, and the
  //       backfill takes [validFrom, that interval's old validTo). So inserting
  //       open@100, backfill@10, backfill@50 yields [10,50), [50,100), open@100
  //       (the @50 backfill split the [10,100) interval), NOT the overlapping
  //       [10,100) and [50,100).
  //   (b) Otherwise the backfill lands in a GAP: its validTo is the start of the
  //       NEXT interval (smallest existing validFrom strictly greater), which is
  //       the open row's validFrom when nothing closed sits in between.
  if (input.validFrom.getTime() < open.validFrom.getTime()) {
    const covering = await effects.findCoveringClosedInterval(
      input.workspaceId,
      input.factKey,
      input.validFrom,
    );
    if (covering) {
      // Split: trim the covering interval to end at the backfill start, then the
      // backfill inherits the covering interval's old upper bound.
      await effects.setFactValidTo(covering.id, input.validFrom);
      await effects.insertFact(buildInsert(input, covering.validTo, undefined));
      return { kind: "BACKFILLED_CLOSED" };
    }
    const nextValidFrom =
      (await effects.findNextValidFromAfter(input.workspaceId, input.factKey, input.validFrom)) ??
      open.validFrom;
    await effects.insertFact(buildInsert(input, nextValidFrom, undefined));
    return { kind: "BACKFILLED_CLOSED" };
  }

  // ZERO-WIDTH INTERVAL (FIX-10): when input.validFrom === open.validFrom but the
  // statement differs, the forward branch below closes the open row at the same
  // instant it opened, producing a degenerate [vf, vf) historical interval. We
  // accept that empty historical interval deliberately rather than synthesizing a
  // tie-break offset: validFrom is event time (the connector's occurredAt), and
  // nudging it forward by an epsilon would falsify the temporal record (a fact
  // would appear valid at a time it was not) and complicate the "as-of T" query.
  // An empty [vf, vf) interval is harmless (no instant T satisfies validFrom <= T
  // < validTo), the supersession linkage still records the order, and the new row
  // becomes the correct open interval. So no tie-break: empty intervals are OK.

  // Forward case: close the current open row at the new validFrom, then insert
  // the new fact as the new open row, linked via supersedesId. Close FIRST so
  // the partial unique index never sees two open rows for the key.
  await effects.setFactValidTo(open.id, input.validFrom);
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
    ...(input.status ? { status: input.status } : {}),
    ...(supersedesId ? { supersedesId } : {}),
  };
}
