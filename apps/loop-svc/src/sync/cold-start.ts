// Cold-start (M3; ADR-7 phase 1; the AC-1 gate). On connect, synthesize the bounded RECENT window
// FIRST so the first grounded answer lands in MINUTES, set Connection.coverageWindowStart, then
// signal the caller to enqueue an async sync.backfill job (phase 2 expands coverage behind it).
//
// This is a thin wrapper over syncConnectionCore(phase=COLD_START_RECENT): the heavy lifting (the
// windowed read + M1 derive + coverage stamp) is in the core. The function returns the phase-1
// result; the pg-boss handler (or the dev CLI) then enqueues sync.backfill. Keeping the enqueue in
// the handler keeps this module engine-agnostic (a pivot to a different scheduler stays contained).
//
// CONNECT-TIME TRIGGER SEAM: phase 1 should fire on connect (the F4 OAuth-callback completion). For
// MVP-0 the dev CLI fires it explicitly (scripts/dev/ingest-gmail.ts --phase COLD_START_RECENT); the
// in-product connect hook is finalized with M5 (browser connect). The scheduled tick also picks up a
// newly-READY connection with a null lastSyncAt, so a connection that missed the connect hook still
// cold-starts on the next tick (it just runs INCREMENTAL, which with no cursor reconciles the recent
// window). The dedicated COLD_START_RECENT phase is the fast path the connect hook uses.

import { type AppResult } from "@connectai/result";
import {
  syncConnectionCore,
  type SyncConnectionEffects,
  type SyncConnectionResult,
} from "./sync-connection.js";

export interface ColdStartResult {
  phase1: SyncConnectionResult;
  // The caller should enqueue a sync.backfill job for this connection (phase 2).
  enqueueBackfill: { workspaceId: string; connectionId: string };
}

export async function coldStart(
  args: { workspaceId: string; connectionId: string },
  effects: SyncConnectionEffects,
): Promise<AppResult<ColdStartResult>> {
  const phase1 = await syncConnectionCore(
    { workspaceId: args.workspaceId, connectionId: args.connectionId, phase: "COLD_START_RECENT" },
    effects,
  );
  if (!phase1.ok) return phase1;

  return {
    ok: true,
    data: {
      phase1: phase1.data,
      enqueueBackfill: { workspaceId: args.workspaceId, connectionId: args.connectionId },
    },
  };
}
