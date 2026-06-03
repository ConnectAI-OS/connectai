// Sync phases + the persisted Connection.syncCursor shape (M3).
//
// The sync unit is a CONNECTION. A sync runs in exactly one PHASE, which selects the read window:
//   - COLD_START_RECENT: the bounded recent window, synthesized in MINUTES (the AC-1 gate). Sets
//     Connection.coverageWindowStart so the answer surface can say "answerable from <date>".
//   - BACKFILL:          one bounded backward page of accessible history, budget-gated, resumable.
//   - INCREMENTAL:       the changed-only delta since the persisted historyId cursor (the cheap,
//     scheduled re-sync). Unchanged episodes are NEVER re-derived.
//   - RECONCILE:         a bounded full date-window pass (the daily backstop + the expired-historyId
//     fallback) that re-seeds the cursor.
//
// PRIVACY: none of these phases changes WHAT a single episode's synthesis produces (that is M1's
// derive). They only decide WHEN and HOW MUCH it runs. The cursor holds ONLY non-sensitive
// orchestration state (an opaque historyId, ISO dates), never a body / subject / address.

export type SyncPhase =
  | "COLD_START_RECENT"
  | "BACKFILL"
  | "INCREMENTAL"
  | "RECONCILE";

// The JSON persisted in Connection.syncCursor. All fields optional so a never-synced connection has
// an absent / empty cursor, and adding a field needs no migration (the column is Json?).
export interface SyncCursor {
  // The Gmail historyId watermark the next INCREMENTAL read starts from. Opaque, non-sensitive.
  historyId?: string;
  // ISO timestamp of how far back the brain has synthesized (mirrors Connection.coverageWindowStart,
  // kept here too so a single read of the cursor carries the full orchestration state).
  coverageWindowStart?: string;
  // ISO timestamp of the last bounded full-window reconcile (so the daily reconcile cadence is
  // computable without a separate column).
  lastReconcileAt?: string;
}

// The default cold-start recent window (the AC-1 lever). Small enough that phase-1 synthesis
// completes in MINUTES on local Ollama, large enough to answer a real first question. A TUNABLE
// (env COBRAIN_COLD_START_WINDOW_DAYS), not a hard constant: it is a product-felt knob.
export const COLD_START_WINDOW_DAYS_DEFAULT = 14;

// The default backfill page size (threads synthesized per budget-gated page). Sized so one page
// stays well under a sane dailySynthesisBudget so a single page never overshoots the budget.
export const BACKFILL_PAGE_SIZE_DEFAULT = 10;

// The default reconcile window (the bounded full-window backstop), in days. Larger than the
// cold-start window so the daily pass catches anything the incremental delta missed.
export const RECONCILE_WINDOW_DAYS_DEFAULT = 30;

export function coldStartWindowDays(): number {
  const raw = process.env["COBRAIN_COLD_START_WINDOW_DAYS"];
  const n = raw ? Number(raw) : NaN;
  return Number.isFinite(n) && n > 0 ? Math.floor(n) : COLD_START_WINDOW_DAYS_DEFAULT;
}

export function backfillPageSize(): number {
  const raw = process.env["COBRAIN_BACKFILL_PAGE_SIZE"];
  const n = raw ? Number(raw) : NaN;
  return Number.isFinite(n) && n > 0 ? Math.floor(n) : BACKFILL_PAGE_SIZE_DEFAULT;
}

export function reconcileWindowDays(): number {
  const raw = process.env["COBRAIN_RECONCILE_WINDOW_DAYS"];
  const n = raw ? Number(raw) : NaN;
  return Number.isFinite(n) && n > 0 ? Math.floor(n) : RECONCILE_WINDOW_DAYS_DEFAULT;
}

export function daysAgo(days: number, now: Date = new Date()): Date {
  return new Date(now.getTime() - days * 24 * 60 * 60 * 1000);
}

/** Parse a Connection.syncCursor JSON value defensively into a SyncCursor (never throws). */
export function parseSyncCursor(value: unknown): SyncCursor {
  if (!value || typeof value !== "object") return {};
  const rec = value as Record<string, unknown>;
  const out: SyncCursor = {};
  if (typeof rec["historyId"] === "string") out.historyId = rec["historyId"];
  if (typeof rec["coverageWindowStart"] === "string")
    out.coverageWindowStart = rec["coverageWindowStart"];
  if (typeof rec["lastReconcileAt"] === "string") out.lastReconcileAt = rec["lastReconcileAt"];
  return out;
}
