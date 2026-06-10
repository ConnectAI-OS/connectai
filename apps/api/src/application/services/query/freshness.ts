// Freshness + coverage stamp (REQ-S4, M2).
//
// loadFreshness reads, for a workspace, the per-Connection last-sync timestamps
// (unioned with OAuth-only ProviderConnection sources whose brain Connection has
// not been created yet, stamped as never-synced/pending, so the freshness signal
// agrees with loadConnectionContext on what is connected)
// and the per-Episode coverageState (RECENT_WINDOW vs BACKFILLED), and assembles
// the stamp the router puts on EVERY answer and EVERY decline ("as of last
// sync", plus the coverage window). A stale / action-required source is flagged
// so a contributing source is never silently presented as current.
//
// M3 DEPENDENCY (documented): M3 owns WRITING the sync timestamps (the
// connect -> ingest sync loop sets Connection.lastSyncAt / coverageWindowStart
// and stamps Episode.coverageState). M3 is NOT merged into this stage's base, so
// at M2 those columns may be null/default for a freshly-seeded brain. This
// reader DEGRADES gracefully: when no Connection carries a lastSyncAt it stamps
// `pending: true` and a "as of last sync (pending)" label rather than failing or
// fabricating a timestamp. When M3 lands, the same reader surfaces real stamps
// with no code change here.
//
// TENANCY: every read carries `workspaceId` and runs under the ALS context, so
// the @connectai/database $extends backstop covers it (these are typed-client
// reads, not raw SQL).

import { prisma, ConnectionStatus, type PrismaClient } from "@connectai/database";
import {
  CONNECTOR_CATALOG,
  PROVIDER_TO_CONNECTOR_KEY,
  isConnectionPresent,
} from "./connection-context.js";

export interface PerSourceFreshness {
  readonly provider: string;
  readonly status: string;
  /** The connection's last successful sync, or null if never synced (M3 pending). */
  readonly lastSyncedAt: Date | null;
  /** True when the connection needs owner attention (reconnect), so any answer it backs is flagged stale. */
  readonly actionRequired: boolean;
  /**
   * M6 (REQ-S2, degrade honestly): true when this source is ACTION_REQUIRED, so any
   * answer drawing on it is flagged STALE and answered from last-synced data, never
   * presented as current. A healthy (READY) source is `stale: false`. Staleness is a
   * QUERY-TIME flag: the brain still holds the last-synced derived rows; we never
   * delete them and never silently drop the source.
   */
  readonly stale: boolean;
  /**
   * M6 (REQ-W3): a short, no-PII reconnect prompt the UI surfaces verbatim when this
   * source is stale (ACTION_REQUIRED). Present only when `stale` is true.
   */
  readonly reconnectPrompt?: string;
}

export interface CoverageInfo {
  /** Earliest episode occurrence synthesized so far (the coverage floor). Null when empty. */
  readonly earliestCovered: Date | null;
  /** True while a backfill is still extending coverage backward (any BACKFILLED episode present). */
  readonly backfilling: boolean;
}

export interface Freshness {
  /** Per-connected-source last-sync + status. */
  readonly perSource: readonly PerSourceFreshness[];
  /** The server-bound as_of clock the answer was composed at. */
  readonly asOfClock: Date;
  /** The synthesized coverage window. */
  readonly coverage: CoverageInfo;
  /**
   * True when NO source carries a real last-sync timestamp yet (M3's sync
   * stamps absent). The router labels the stamp "as of last sync (pending)".
   */
  readonly pending: boolean;
  /** A short human-readable label the router can surface verbatim. */
  readonly label: string;
}

/**
 * Load the freshness + coverage stamp for a workspace. Best-effort and
 * degrade-honest: missing M3 sync stamps yield `pending: true` rather than a
 * fabricated timestamp.
 */
export async function loadFreshness(
  workspaceId: string,
  asOfClock: Date,
  client: PrismaClient = prisma,
): Promise<Freshness> {
  // The two connection models key differently (brain Connection.connectorType.key vs OAuth
  // ProviderConnection.provider), so a source can be CONNECTED via OAuth while its brain Connection
  // does not exist yet (the cold-start sync has not run). loadConnectionContext already unions both
  // sides; the freshness stamp MUST agree, else an OAuth-connected workspace whose brain Connections
  // lag is falsely stamped "nothing connected" (perSource empty -> the UI's "Nothing is connected
  // yet" decline copy) even though it has connected sources. So we read both and union by provider.
  const [connections, providerConnections] = await Promise.all([
    client.connection.findMany({
      where: { workspaceId },
      select: {
        lastSyncAt: true,
        status: true,
        coverageWindowStart: true,
        connectorType: { select: { key: true, displayName: true } },
      },
    }),
    client.providerConnection.findMany({
      where: { workspaceId },
      select: { provider: true, status: true },
    }),
  ]);

  const perSource: PerSourceFreshness[] = connections.map((c) => {
    const actionRequired = c.status === ConnectionStatus.ACTION_REQUIRED;
    // REQ-S2 / W3: an ACTION_REQUIRED source is STALE. The answer still draws on its
    // last-synced rows (we never delete them), but it is flagged stale and carries a
    // reconnect prompt so it is never presented as current.
    return {
      provider: c.connectorType.key,
      status: c.status,
      lastSyncedAt: c.lastSyncAt ?? null,
      actionRequired,
      stale: actionRequired,
      ...(actionRequired
        ? {
            reconnectPrompt: `Your ${c.connectorType.displayName} connection needs to be reconnected. This answer draws on the last synced data and may be out of date.`,
          }
        : {}),
    };
  });

  // Union in OAuth-only sources: a present ProviderConnection whose provider has NO brain Connection
  // yet. It has never synced (lastSyncedAt: null -> it does NOT flip `pending` to false below), so it
  // is an honest "connected, sync pending" entry, not a fabricated last-sync.
  //
  // Dedupe by the brain ConnectorType.key (NOT the provider): a source with BOTH a brain Connection and
  // a ProviderConnection is counted once, and reconciliation happens on the exact key string the rest
  // of the system joins on (PROVIDER_TO_CONNECTOR_KEY[provider] == the seeded brain key for every
  // catalog connector). Keying on the connector id rather than the ExternalProvider means an OAuth
  // source can never phantom-duplicate a brain row that already carries the same key, and it drops the
  // forward CONNECTOR_ID_TO_PROVIDER lookup entirely. The brain row wins (it carries the real lastSyncAt).
  const coveredKeys = new Set<string>(connections.map((c) => c.connectorType.key));
  for (const pc of providerConnections) {
    if (!isConnectionPresent(pc.status)) continue;
    const key = PROVIDER_TO_CONNECTOR_KEY[pc.provider] ?? pc.provider.toLowerCase();
    if (coveredKeys.has(key)) continue;
    coveredKeys.add(key); // dedupe duplicate ProviderConnection rows for the same provider
    const actionRequired = pc.status === ConnectionStatus.ACTION_REQUIRED;
    const displayName = CONNECTOR_CATALOG[pc.provider]?.displayName ?? pc.provider;
    perSource.push({
      provider: key,
      status: pc.status,
      lastSyncedAt: null,
      actionRequired,
      stale: actionRequired,
      ...(actionRequired
        ? {
            reconnectPrompt: `Your ${displayName} connection needs to be reconnected. This answer draws on the last synced data and may be out of date.`,
          }
        : {}),
    });
  }

  // Coverage floor: the earliest episode occurrence synthesized so far, and
  // whether any episode is still in the BACKFILLED window (backfill ongoing).
  const earliest = await client.episode.findFirst({
    where: { workspaceId },
    orderBy: { occurredAt: "asc" },
    select: { occurredAt: true },
  });
  const backfilledCount = await client.episode.count({
    where: { workspaceId, coverageState: "BACKFILLED" },
  });

  const anyRealSync = perSource.some((s) => s.lastSyncedAt !== null);
  const pending = !anyRealSync;

  const label = pending
    ? "as of last sync (pending)"
    : `as of last sync ${latestSync(perSource)?.toISOString() ?? ""}`.trim();

  return {
    perSource,
    asOfClock,
    coverage: {
      earliestCovered: earliest?.occurredAt ?? null,
      backfilling: backfilledCount > 0,
    },
    pending,
    label,
  };
}

function latestSync(perSource: readonly PerSourceFreshness[]): Date | null {
  let latest: Date | null = null;
  for (const s of perSource) {
    if (s.lastSyncedAt && (!latest || s.lastSyncedAt > latest)) {
      latest = s.lastSyncedAt;
    }
  }
  return latest;
}
