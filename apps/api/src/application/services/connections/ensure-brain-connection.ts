// Ensure the BRAIN Connection for an OAuth-connected provider exists and is READY.
//
// Extracted from the OAuth callback so the create-or-reactivate flow AND the missing-catalog sad path
// are unit-testable in isolation (the callback itself is a large Fastify handler). The ingest scheduler
// (sync.tick) scans brain Connection rows for due work, so a first-time OAuth connect MUST create the
// brain Connection (mirroring connect-granola.ts), not merely updateMany: a workspace without a brain
// Connection row would otherwise never be picked up for sync. A reconnect updates the existing row back
// to READY. No em dashes (CLAUDE.md).

import { Prisma, type ExternalProvider } from "@connectai/database";
import { brainConnectorKeyForProvider } from "./health-check.js";

/** The minimal logger surface this helper needs (satisfied by the Fastify request logger). */
export interface EnsureBrainConnectionLogger {
  error(obj: Record<string, unknown>, msg: string): void;
}

/**
 * The DB client this helper runs on: either the base PrismaClient or an interactive-transaction client
 * (Prisma.TransactionClient). Typed as the transaction client so the OAuth callback can run the
 * ProviderConnection write AND this brain-Connection write inside one `prisma.$transaction`, keeping the
 * two sides atomic (a full PrismaClient is assignable to Prisma.TransactionClient).
 */
export type BrainConnectionDb = Prisma.TransactionClient;

/**
 * Resolve (creating or reactivating) the brain Connection for `provider` in `workspaceId`, returning its
 * id. Returns null when the provider's ConnectorType catalog row is absent: that is NOT benign (the
 * OAuth side is READY but no brain Connection exists, so the ingest scheduler never picks the source up
 * and it silently never syncs), so it is logged loudly. A missing row means the ConnectorType catalog
 * was not seeded for this environment (run `db:seed:catalog`; prod boot does this automatically).
 */
export async function ensureBrainConnection(
  prisma: BrainConnectionDb,
  args: { workspaceId: string; provider: ExternalProvider; logger: EnsureBrainConnectionLogger },
): Promise<string | null> {
  const { workspaceId, provider, logger } = args;
  const connectorKey = brainConnectorKeyForProvider(provider);
  const connectorType = await prisma.connectorType.findUnique({
    where: { key: connectorKey },
    select: { id: true },
  });
  if (!connectorType) {
    logger.error(
      { provider, connectorKey, workspaceId },
      "no ConnectorType row for connector key: brain Connection NOT created and this source will NOT sync (seed the connector catalog)",
    );
    return null;
  }

  // updateMany (not update-by-id): the tenant guard (SR-2 default-deny) requires the where to scope
  // every matched row to the active workspace, which a bare unique-id where cannot.
  const existing = await prisma.connection.findFirst({
    where: { workspaceId, connectorTypeId: connectorType.id },
    select: { id: true },
  });
  if (existing) {
    await prisma.connection.updateMany({
      where: { workspaceId, connectorTypeId: connectorType.id },
      data: { status: "READY" },
    });
    return existing.id;
  }
  const created = await prisma.connection.create({
    data: { workspaceId, connectorTypeId: connectorType.id, status: "READY", config: {} },
    select: { id: true },
  });
  return created.id;
}
