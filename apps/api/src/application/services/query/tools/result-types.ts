// Shared result-shape types for the 8 query-tool bodies (M2).
//
// Every tool returns a typed result carrying CITATIONS (the derived statement
// + its breadcrumb, never a raw body/subject/name/address per
// .claude/rules/database.md) and a FRESHNESS stamp. The router composes its
// grounded answer ONLY from these returned results and runs its deterministic
// faithfulness check against the citation ids here.

import type { Freshness } from "../freshness.js";

/**
 * A single grounding citation: the DERIVED statement the answer can lean on,
 * its breadcrumb for best-effort re-fetch, and a stable id so the router's
 * faithfulness gate can map a load-bearing claim to backing evidence.
 */
export interface ToolCitation {
  /** Stable id of the backing row (Chunk / BrainFact / ProceduralRecord id). */
  readonly id: string;
  /** The derived statement / passage text (never a raw provider body). */
  readonly statement: string;
  /** { provider, externalId, permalink } for best-effort live re-fetch. */
  readonly breadcrumb: unknown;
  /**
   * S4: the item's occurrence time (ISO), when the backing row has one (a semantic_search passage
   * over a dated Episode). Folded into the compose evidence so an answer to a listing question
   * ("what meetings do I have coming up") can state the TIME of each item, not just its title.
   * Derived metadata (a timestamp), never a raw body.
   */
  readonly occurredAt?: string;
}

/** Common envelope fields every tool result carries. */
export interface ToolResultBase {
  readonly citations: readonly ToolCitation[];
  readonly freshness: Freshness;
}

/** A typed decline a tool can return in-band (e.g. lookup_policy with no confirmed version). */
export interface ToolDecline extends ToolResultBase {
  readonly declined: true;
  /** The decline reason class, so the router can give the decline texture. */
  readonly reason: "no-grounding" | "coverage-limit" | "stale" | "ambiguous";
  /** A short human-readable explanation (no fabricated content). */
  readonly detail: string;
}
