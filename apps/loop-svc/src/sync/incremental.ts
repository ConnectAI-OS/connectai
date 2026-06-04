// Phase -> read window resolution (M3).
//
// Given a phase + the connection's persisted cursor + (for backfill) the backfill watermark, compute
// the ReadWindow the orchestrator passes to the connector's read(). This is the single place that
// turns orchestration state into a concrete window, so the windowing logic is unit-testable in
// isolation (no DB, no connector).
//
// INCREMENTAL: if the cursor has a historyId, the window carries sinceCursor=historyId (the
// connector takes its changed-only delta path). The expired-historyId fallback is handled inside the
// connector (it 404s the historyId and reconciles over the supplied date window, setting
// cursorReset); to keep that bounded we ALSO pass a reconcile date-window on the incremental window
// so an expired cursor reconciles over a sane range rather than the whole mailbox.
//
// PRIVACY: a window carries only an opaque cursor + dates + a page cap. Never a body / subject /
// address. It never reaches a durable row.

import type { ReadWindow } from "@connectai/connectors-core";
import {
  type SyncCursor,
  type SyncPhase,
  coldStartWindowDays,
  reconcileWindowDays,
  backfillPageSize,
  daysAgo,
} from "./phases.js";

export interface ResolveWindowArgs {
  phase: SyncPhase;
  cursor: SyncCursor;
  // The backward-paging watermark for BACKFILL: synthesize threads strictly before this instant
  // (the page boundary). On the first backfill page it is the cold-start window start.
  backfillBefore?: Date;
  now?: Date;
}

export function resolveReadWindow(args: ResolveWindowArgs): ReadWindow {
  const now = args.now ?? new Date();
  switch (args.phase) {
    case "COLD_START_RECENT":
      // The bounded recent window: everything after (now - coldStartWindowDays).
      return { after: daysAgo(coldStartWindowDays(), now) };

    case "INCREMENTAL": {
      // Changed-only since the persisted historyId. If there is no historyId yet (never went
      // incremental), fall back to a bounded reconcile date-window so the tick still makes progress
      // and seeds a cursor on its way out.
      if (args.cursor.historyId) {
        return {
          sinceCursor: args.cursor.historyId,
          // Bound the expired-historyId fallback reconcile (the connector uses this date-window when
          // it 404s the cursor) to a sane range, not the whole mailbox.
          after: daysAgo(reconcileWindowDays(), now),
        };
      }
      return { after: daysAgo(reconcileWindowDays(), now) };
    }

    case "RECONCILE":
      // A bounded full date-window pass (the daily backstop). Re-reads the recent reconcile window
      // and re-seeds the cursor from the profile historyId watermark the connector returns.
      return { after: daysAgo(reconcileWindowDays(), now) };

    case "BACKFILL": {
      // One bounded backward page: threads BEFORE the current backfill watermark (or the cold-start
      // window start, the first page boundary), capped at the page size. The orchestrator advances
      // the watermark to the earliest synthesized episode after each page.
      const before = args.backfillBefore ?? daysAgo(coldStartWindowDays(), now);
      return { before, limit: backfillPageSize() };
    }
  }
}
