// The REAL demo-seed effects: idempotent Workspace/Connection upserts + the real ingest pipeline
// (ingestRecords + buildBrainSinks) over the @connectai/database prisma, with the inference chokepoint
// routed to local Ollama. The dispatch/embed adapters are the SAME liveDispatch/liveEmbed/
// liveEmbedRawIfEnabled the production loop uses (apps/loop-svc/src/sync/live.ts), so the demo seed
// cannot drift from the live inference wiring. Every write runs inside runWithWorkspace so the RLS
// $extends backstop sees the tenant context (mirrors scripts/dev/ingest-gmail.ts). The connector seeds
// inject a mock token repository, so no vault credential is needed. No em dashes (CLAUDE.md).
import { prisma, runWithWorkspace, seedConnectorCatalog, Prisma } from "@connectai/database";

import { ingestRecords } from "../../../apps/api/src/application/services/ingest/ingest-records.js";
import { buildBrainSinks } from "../../../apps/api/src/application/services/ingest/brain-sinks.js";
import {
  liveDispatch,
  liveEmbed,
  liveEmbedRawIfEnabled,
} from "../../../apps/loop-svc/src/sync/live.js";

import type { DemoSeedEffects } from "./framework.js";

/** The demo workspace. Named "AsterOps" so the query workspace-identity context resolves to it. */
export const DEMO_WORKSPACE_ID = "wsp_demo_asterops";
export const DEMO_WORKSPACE_NAME = "AsterOps";

/**
 * Delete the demo workspace's brain rows (idempotent, FK-safe order) so `--reset` re-seeds a clean
 * substrate. Scoped to the demo workspace only; every deleteMany is workspace-filtered. The catalog +
 * the Workspace row are kept (ensureWorkspace re-runs anyway). No cascade exists on the FKs, so the
 * order is children-before-parents. No em dashes (CLAUDE.md).
 */
export async function resetWorkspaceBrain(workspaceId: string): Promise<void> {
  await runWithWorkspace(workspaceId, async () => {
    const where = { workspaceId };
    await prisma.embedding.deleteMany({ where });
    await prisma.chunk.deleteMany({ where });
    await prisma.episodeParticipant.deleteMany({ where });
    await prisma.entityEdge.deleteMany({ where });
    await prisma.brainFact.deleteMany({ where });
    await prisma.summary.deleteMany({ where });
    await prisma.proceduralRecord.deleteMany({ where });
    await prisma.derivedEntity.deleteMany({ where });
    await prisma.actionLedgerEntry.deleteMany({ where });
    await prisma.proposedAction.deleteMany({ where });
    await prisma.insight.deleteMany({ where });
    await prisma.episode.deleteMany({ where });
    await prisma.connection.deleteMany({ where });
  });
}

export function buildRealEffects(): DemoSeedEffects {
  return {
    ensureWorkspace: async (workspaceId) => {
      await prisma.workspace.upsert({
        where: { id: workspaceId },
        update: { name: DEMO_WORKSPACE_NAME },
        create: { id: workspaceId, name: DEMO_WORKSPACE_NAME },
      });
      await seedConnectorCatalog(prisma);
    },

    ensureConnection: async ({ workspaceId, connectorKey }) => {
      const connectorType = await prisma.connectorType.findUnique({
        where: { key: connectorKey },
        select: { id: true },
      });
      if (!connectorType) {
        throw new Error(`connector catalog missing key '${connectorKey}' (ensureWorkspace must run first)`);
      }
      const connectionId = `conn_demo_${connectorKey}`;
      // create-then-fallback (never upsert/update by bare id): the RLS backstop (SR-2 default-deny)
      // requires every where to scope by workspaceId, which a unique-by-id upsert cannot express. The
      // create is the idempotency anchor; on a re-run (or a concurrent create) it hits the unique-id
      // constraint (P2002) and we fall through to a workspace-scoped updateMany.
      await runWithWorkspace(workspaceId, async () => {
        try {
          await prisma.connection.create({
            data: {
              id: connectionId,
              workspaceId,
              connectorTypeId: connectorType.id,
              status: "READY",
              config: {},
              lastSyncAt: new Date(),
            },
          });
        } catch (e) {
          if (e instanceof Prisma.PrismaClientKnownRequestError && e.code === "P2002") {
            await prisma.connection.updateMany({
              where: { id: connectionId, workspaceId },
              data: { status: "READY", lastSyncAt: new Date() },
            });
          } else {
            throw e;
          }
        }
      });
      return { connectionId, providerAccountId: `pa_demo_${connectorKey}` };
    },

    ingest: async ({ workspaceId, connectorKey, connectionId, records }) => {
      const sinks = buildBrainSinks({ prisma, workspaceId, connectionId });
      const embedRaw = liveEmbedRawIfEnabled();
      const result = await runWithWorkspace(workspaceId, () =>
        ingestRecords({
          workspaceId,
          connectorId: connectorKey,
          records,
          dispatch: liveDispatch,
          embed: liveEmbed,
          ...(embedRaw ? { embedRaw } : {}),
          sinks,
        }),
      );
      if (!result.ok) {
        throw new Error(`ingest failed for '${connectorKey}': ${JSON.stringify(result.error)}`);
      }
      return { episodes: result.data.episodesWritten, chunks: result.data.chunksWritten };
    },
  };
}
