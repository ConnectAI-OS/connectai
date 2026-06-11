// Fix 2 (honest freshness). The per-connection freshness verdict the UI maps to a status pill. It used
// to key ONLY on status + lastSyncAt, which lies when a sync RAN but produced nothing searchable: the
// prod incident had the inference gateway out of credits, so episodes were written but every embed
// failed (0 chunks), and the connect UI still showed "synced / Data through <today>". A READY+synced
// connection whose episodes are all chunkless now reads as 'degraded' so the owner sees the truth:
// connected and syncing, but the data is not searchable yet.
//
// NEVER render an ACTION_REQUIRED source as current (REQ-S2): it is 'stale' regardless of sync stamp.
// No em dashes (CLAUDE.md).

export type FreshnessVerdict = "fresh" | "pending" | "stale" | "degraded";

/**
 * The minimum fraction of a provider's episodes that must be retrievable (have at least one durable
 * Chunk) for the source to read 'fresh'. Below this, 'degraded'. A FRACTION, not a boolean "has any
 * chunk": the prod incident had AsterOps at 4 of 110 episodes chunked (embeds failed), which a boolean
 * check would wrongly call 'fresh'. 0.5 means "a majority of what you synced is searchable"; it clears
 * a small indexing tail without nagging, and a mid-backfill source honestly reads 'degraded'
 * ("Indexing") until it catches up. Tunable here; intentionally not an env knob (a product copy
 * decision, not an ops lever).
 */
export const RETRIEVABLE_FRACTION_FLOOR = 0.5;

export interface FreshnessInputs {
  /** The OAuth-side ProviderConnection.status (READY / ACTION_REQUIRED / CONNECTING / ...). */
  readonly status: string;
  /** The brain-side Connection.lastSyncAt for this provider (null = never synced). */
  readonly lastSyncedAt: Date | null;
  /** Total ingested episodes for this provider. */
  readonly episodeCount: number;
  /** Episodes that have at least one durable Chunk (are retrievable / searchable). */
  readonly retrievableEpisodeCount: number;
}

export function freshnessVerdict(inputs: FreshnessInputs): FreshnessVerdict {
  // An unhealthy OAuth side dominates: a dead source is stale no matter how recent the last sync.
  if (inputs.status === "ACTION_REQUIRED") return "stale";
  // Anything not READY (CONNECTING, NOT_CONNECTED, ...) has no current data to vouch for.
  if (inputs.status !== "READY") return "pending";
  // READY but never synced: we have nothing to show yet.
  if (!inputs.lastSyncedAt) return "pending";
  // READY + synced, but MOST of the synced data is not searchable (episodes exist, few/none embedded):
  // the connection LOOKS healthy yet answers little. Surface it honestly instead of a green "fresh".
  // episodeCount === 0 (a legitimately empty source) is never degraded.
  if (
    inputs.episodeCount > 0 &&
    inputs.retrievableEpisodeCount / inputs.episodeCount < RETRIEVABLE_FRACTION_FLOOR
  ) {
    return "degraded";
  }
  return "fresh";
}
