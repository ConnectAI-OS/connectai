// The loop-svc replica registry (M3). A tiny holder for the per-replica identity + the in-process
// concurrency registry, so the pg-boss handlers + the drain path share one instance. Lifted spirit
// from F8's registry: the durable truth lives in pg-boss + ConnectionSyncClaim; this is the
// in-process handle (replica id for fenced claim release, the AbortController map).
//
// PRIVACY: holds only an opaque replicaId + the concurrency registry. No bodies.

import { randomUUID } from "node:crypto";
import { SyncConcurrencyRegistry } from "./concurrency.js";

export interface LoopReplica {
  // Opaque per-process id, used to fence claim releases (WHERE replicaId = self).
  readonly replicaId: string;
  readonly concurrency: SyncConcurrencyRegistry;
}

let replica: LoopReplica | undefined;

// Resolve (or lazily create) the singleton replica for this process. COBRAIN_REPLICA_ID overrides
// the generated id (useful in tests for a deterministic fenced-release assertion).
export function getReplica(): LoopReplica {
  if (!replica) {
    replica = {
      replicaId: process.env["COBRAIN_REPLICA_ID"] ?? `loop-${randomUUID()}`,
      concurrency: new SyncConcurrencyRegistry(),
    };
  }
  return replica;
}

// Build a fresh replica (tests that need an isolated identity / concurrency cap).
export function makeReplica(args?: { replicaId?: string; cap?: number }): LoopReplica {
  return {
    replicaId: args?.replicaId ?? `loop-${randomUUID()}`,
    concurrency: new SyncConcurrencyRegistry(args?.cap),
  };
}
