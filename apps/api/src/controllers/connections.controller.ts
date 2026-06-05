// Connections controller (M5a). GET /connections -> listConnections.
//
// workspaceId is bound from the verified session (the auth hook stashed it on
// the ApiRequest AND set the ALS tenant context, SR-1), NEVER from input. The
// query carries no fields. The handler reads the workspace's ProviderConnection
// rows and maps them to the minimal, privacy-safe { provider, status } shape.
//
// TENANCY (SR-2 default-deny): the @connectai/database $extends backstop REJECTS a
// bare findMany even inside the ALS workspace context; every query must carry an
// explicit where that scopes every matched row to the active workspace. So this
// passes `where: { workspaceId: req.workspaceId }` (req.workspaceId is the
// session-bound tenant the auth hook resolved, never client input). This mirrors
// the F4 callback route's workspace-scoped findFirst.
//
// PRIVACY (BINDING, database.md section 2): this returns provider + status
// ONLY. The accountLabel column embeds the mailbox address (e.g. "Gmail -
// x@y.com"), so it is DELIBERATELY excluded from the select and the payload. No
// mailbox address, no display name, ever crosses to the SPA.

import type { PrismaClient } from "@connectai/database";
import type { ApiRequest, ApiResponse } from "../transport/types.js";
import type {
  GetConnectionsSchema,
  DeleteConnectionSchema,
  PostConnectGranolaSchema,
} from "../openapi/registry.js";
import { disconnectProvider } from "../application/services/connections/disconnect.js";
import { connectGranolaWithKey } from "../application/services/connections/connect-granola.js";

export function createConnectionsController(prisma: PrismaClient) {
  return {
    async list(
      req: ApiRequest<GetConnectionsSchema>,
    ): Promise<ApiResponse<GetConnectionsSchema>> {
      // The where scopes to the session's workspace (SR-1 + SR-2 default-deny).
      // The select is the privacy chokepoint: provider + status only, NEVER
      // accountLabel / accountUrl / credentialId / metadata (any of which could
      // leak the mailbox).
      const rows = await prisma.providerConnection.findMany({
        where: { workspaceId: req.workspaceId },
        select: { provider: true, status: true },
        orderBy: { provider: "asc" },
      });

      // M5b: deepen with lastSyncedAt + freshness. The OAuth-side
      // ProviderConnection (provider + status) is joined to the brain-side
      // Connection (lastSyncAt lives there, on the connectorType key) on
      // (workspace, provider). This is the same model split loadFreshness
      // (services/query/freshness.ts) reads, so the freshness stamp on /query
      // and the per-source pill on /connections agree (REQ-S4, useFreshness).
      // Still NON-PII: only a timestamp + a coarse verdict cross to the SPA.
      const brainConnections = await prisma.connection.findMany({
        where: { workspaceId: req.workspaceId },
        select: {
          id: true,
          lastSyncAt: true,
          connectorType: { select: { key: true } },
        },
      });

      // B2: the episodes-ingested ("threads scanned") count per connection,
      // derived (no new column). Episode.connectionId references the brain
      // Connection; we group by it, then fold into the per-provider total below.
      // A count of synthesized episode units, never raw content (privacy-safe).
      const episodeCounts = await prisma.episode.groupBy({
        by: ["connectionId"],
        where: { workspaceId: req.workspaceId },
        _count: { _all: true },
      });
      const countByConnectionId = new Map(
        episodeCounts.map((g) => [g.connectionId, g._count._all]),
      );

      // Map an OAuth provider enum to the brain connector key substring. FIX-5:
      // an EXPLICIT map keyed by the ExternalProvider enum (mirrors the SPA's
      // SLUG_BY_PROVIDER). The seeds use connectorType.key "gmail" and
      // "google_calendar"; we match case-insensitively on a substring. A provider
      // with NO entry returns null (fail-closed): a new source must be mapped
      // here deliberately rather than silently bucketing as Calendar.
      const KEY_SUBSTRING_BY_PROVIDER: Record<string, string> = {
        GMAIL: "gmail",
        GOOGLE_CALENDAR: "calendar",
        GRANOLA: "granola",
        SLACK: "slack",
        NOTION: "notion",
      };
      // The brain connections backing an OAuth provider (substring match on the
      // connector key). One place both lastSyncByProvider and episodeCountForProvider
      // resolve the set, so the matching rule cannot drift between them. An unmapped
      // provider returns [] (fail-closed: a new source must be added to the map).
      const connectionsForProvider = (provider: string): typeof brainConnections => {
        const want = KEY_SUBSTRING_BY_PROVIDER[provider];
        if (!want) return [];
        return brainConnections.filter((c) => c.connectorType.key.toLowerCase().includes(want));
      };
      const lastSyncByProvider = (provider: string): Date | null => {
        let latest: Date | null = null;
        for (const c of connectionsForProvider(provider)) {
          if (c.lastSyncAt && (!latest || c.lastSyncAt > latest)) {
            latest = c.lastSyncAt;
          }
        }
        return latest;
      };

      // Coarse freshness verdict the UI maps to a status-token pill. NEVER render
      // ACTION_REQUIRED data as current (REQ-S2): an ACTION_REQUIRED source is
      // "stale" regardless of a stale sync stamp.
      const freshnessOf = (
        status: string,
        lastSyncedAt: Date | null,
      ): "fresh" | "pending" | "stale" => {
        if (status === "ACTION_REQUIRED") return "stale";
        if (status !== "READY") return "pending";
        return lastSyncedAt ? "fresh" : "pending";
      };

      // B2: sum the per-connection episode counts into a per-provider total over
      // the SAME provider->connections resolution used for freshness.
      const episodeCountForProvider = (provider: string): number =>
        connectionsForProvider(provider).reduce(
          (total, c) => total + (countByConnectionId.get(c.id) ?? 0),
          0,
        );

      return {
        ok: true,
        data: {
          connections: rows.map((r) => {
            const lastSyncedAt = lastSyncByProvider(r.provider);
            return {
              provider: r.provider,
              status: r.status,
              lastSyncedAt: lastSyncedAt ? lastSyncedAt.toISOString() : null,
              freshness: freshnessOf(r.status, lastSyncedAt),
              // B2: episodes ingested for this source (the "threads scanned" count).
              episodeCount: episodeCountForProvider(r.provider),
            };
          }),
        },
      };
    },

    // DELETE /connections/:provider (M8-3). Disconnects the source: flips status
    // to NOT_CONNECTED, drops the vault credential (mandatory), best-effort
    // revokes the Google token, keeps the derived brain (default). Session-scoped
    // (req.workspaceId is the session-bound tenant, SR-1, never input): a
    // workspace cannot disconnect another's connection (the service finds nothing
    // in scope and returns CONNECTION_NOT_FOUND -> a 404 envelope).
    async disconnect(
      req: ApiRequest<DeleteConnectionSchema>,
    ): Promise<ApiResponse<DeleteConnectionSchema>> {
      const result = await disconnectProvider(prisma, {
        workspaceId: req.workspaceId,
        provider: req.params.provider,
        // AppLogger exposes only `error`; a soft warning (best-effort revoke
        // failure, or a credential-drop failure) is logged through it. The
        // service builds only non-sensitive strings: a Credential ROW id + a
        // generic "vault secret drop failed" message, never the cred_<id> vault
        // key name nor the raw vault cause.message (FIX-2).
        onWarn: (m) => req.logger?.error({ provider: req.params.provider }, m),
      });
      if (!result.ok) {
        return {
          ok: false,
          error: {
            code: result.error.code,
            message: result.error.message,
            statusHint: result.error.statusHint,
          },
        };
      }
      return { ok: true, data: result.data };
    },

    // POST /connections/granola: paste-key onboarding for the Granola connector.
    // Validates the grn_ key (live ping), vaults it, and creates the READY
    // connection + brain Connection. workspaceId is session-bound (req.workspaceId,
    // SR-1), never from the body; the key is request-only and never echoed back.
    async connectGranola(
      req: ApiRequest<PostConnectGranolaSchema>,
    ): Promise<ApiResponse<PostConnectGranolaSchema>> {
      const result = await connectGranolaWithKey(prisma, {
        workspaceId: req.workspaceId,
        apiKey: req.body.apiKey,
      });
      if (!result.ok) {
        return {
          ok: false,
          error: {
            code: result.error.code,
            message: result.error.message,
            statusHint: result.error.statusHint,
          },
        };
      }
      return { ok: true, data: result.data };
    },
  };
}
