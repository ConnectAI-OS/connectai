// In-memory concurrency control for in-flight syncs (M3). Lifted-adapted from the F8/predecessor
// cancel-registry + run-executor: a Map<connectionSyncId, AbortController>, a per-replica
// MAX_CONCURRENT_SYNCS cap, and the SIGTERM drain set. Crash-blows-it-away: the DURABLE truth is the
// pg-boss job + ConnectionSyncClaim, so this is purely an in-process bound + a cancellation handle.
//
// PRIVACY: holds only opaque ids + AbortControllers. No bodies.

export const MAX_CONCURRENT_SYNCS_DEFAULT = 4;

export function maxConcurrentSyncs(): number {
  const raw = process.env["COBRAIN_MAX_CONCURRENT_SYNCS"];
  const n = raw ? Number(raw) : NaN;
  return Number.isFinite(n) && n > 0 ? Math.floor(n) : MAX_CONCURRENT_SYNCS_DEFAULT;
}

// The in-memory registry of in-flight syncs. One per replica process.
export class SyncConcurrencyRegistry {
  private readonly inFlight = new Map<string, AbortController>();
  private readonly cap: number;
  // When draining, no new sync may begin; begin() returns null.
  private draining = false;

  constructor(cap: number = maxConcurrentSyncs()) {
    this.cap = cap;
  }

  // Try to begin a sync for an opaque key (connection sync id). Returns an AbortController when there
  // is capacity and we are not draining; null when at the cap (the caller defers / re-enqueues) or
  // draining. Re-begin of a key already in flight returns null (single-flight is also enforced
  // durably by the claim; this is the in-process belt).
  begin(key: string): AbortController | null {
    if (this.draining) return null;
    if (this.inFlight.has(key)) return null;
    if (this.inFlight.size >= this.cap) return null;
    const controller = new AbortController();
    this.inFlight.set(key, controller);
    return controller;
  }

  // Mark a sync done (success or failure). Idempotent.
  end(key: string): void {
    this.inFlight.delete(key);
  }

  get size(): number {
    return this.inFlight.size;
  }

  isDraining(): boolean {
    return this.draining;
  }

  // Begin draining: stop accepting new syncs, abort every in-flight sync's signal, and return a
  // promise the caller awaits until the in-flight set empties (or a timeout elapses). The durable
  // pg-boss job re-delivers an aborted sync's work on restart (idempotent on the episode upsert key).
  async drain(timeoutMs = 30_000): Promise<void> {
    this.draining = true;
    for (const controller of this.inFlight.values()) {
      controller.abort();
    }
    const deadline = Date.now() + timeoutMs;
    while (this.inFlight.size > 0 && Date.now() < deadline) {
      await new Promise((r) => setTimeout(r, 100));
    }
  }
}
