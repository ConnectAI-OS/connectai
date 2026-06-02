// Connections controller (M5a). GET /connections -> listConnections.
//
// workspaceId is bound from the verified session (the auth hook stashed it on
// the ApiRequest AND set the ALS tenant context, SR-1), NEVER from input. The
// query carries no fields. The handler reads the workspace's ProviderConnection
// rows and maps them to the minimal, privacy-safe { provider, status } shape.
//
// TENANCY (SR-2 default-deny): the @cobrain/database $extends backstop REJECTS a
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

import type { PrismaClient } from "@cobrain/database";
import type { ApiRequest, ApiResponse } from "../transport/types.js";
import type { GetConnectionsSchema } from "../openapi/registry.js";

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

      return {
        ok: true,
        data: {
          connections: rows.map((r) => ({
            provider: r.provider,
            status: r.status,
          })),
        },
      };
    },
  };
}
