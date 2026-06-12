// The REAL demo-seed effects: idempotent Workspace/Connection upserts + the real ingest pipeline
// (ingestRecords + buildBrainSinks) over the @connectai/database prisma, with the inference chokepoint
// routed to local Ollama. Every write runs inside runWithWorkspace so the RLS $extends backstop sees
// the tenant context (mirrors scripts/dev/ingest-gmail.ts). The connector seeds inject a mock token
// repository, so no vault credential is needed: this seeds synthetic data through the genuine derive
// pipeline (Chunk.rawText + real Ollama embeddings + derived facts). No em dashes (CLAUDE.md).
import { prisma, runWithWorkspace, seedConnectorCatalog } from "@connectai/database";
import {
  dispatchLLMCall,
  embed as inferenceEmbed,
  embedRaw as inferenceEmbedRaw,
  governedRawEnabled,
} from "@connectai/inference";

import { ingestRecords } from "../../../apps/api/src/application/services/ingest/ingest-records.js";
import { buildBrainSinks } from "../../../apps/api/src/application/services/ingest/brain-sinks.js";
import type {
  IngestDispatch,
  IngestEmbed,
  IngestEmbedRaw,
} from "../../../apps/api/src/application/services/ingest/ingest-gmail.js";

import type { DemoSeedEffects } from "./framework.js";

/** The demo workspace. Named "AsterOps" so the query workspace-identity context resolves to it. */
export const DEMO_WORKSPACE_ID = "wsp_demo_asterops";
export const DEMO_WORKSPACE_NAME = "AsterOps";

// Inference chokepoint adapters (identical to apps/loop-svc/src/sync/live.ts; inlined so this script
// does not pull in the whole live composition root). Routing to Ollama is by COBRAIN_INFERENCE_PROVIDER.
const dispatch: IngestDispatch = (input) =>
  dispatchLLMCall({
    workspaceId: input.workspaceId,
    system: input.system,
    messages: input.messages,
    kind: input.kind,
    maxTokens: input.maxTokens,
  });
const embed: IngestEmbed = (input) => inferenceEmbed({ workspaceId: input.workspaceId, texts: input.texts });
const embedRaw: IngestEmbedRaw = (input) => inferenceEmbedRaw({ workspaceId: input.workspaceId, texts: input.texts });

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
      // findFirst + create (never upsert/update by bare id): the RLS backstop (SR-2 default-deny)
      // requires every where to scope by workspaceId, which a unique-by-id upsert cannot express.
      await runWithWorkspace(workspaceId, async () => {
        const existing = await prisma.connection.findFirst({
          where: { id: connectionId, workspaceId },
          select: { id: true },
        });
        if (existing) {
          await prisma.connection.updateMany({
            where: { id: connectionId, workspaceId },
            data: { status: "READY", lastSyncAt: new Date() },
          });
          return;
        }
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
      });
      return { connectionId, providerAccountId: `pa_demo_${connectorKey}` };
    },

    ingest: async ({ workspaceId, connectorId, connectionId, records }) => {
      const sinks = buildBrainSinks({ prisma, workspaceId, connectionId });
      const result = await runWithWorkspace(workspaceId, () =>
        ingestRecords({
          workspaceId,
          connectorId,
          records,
          dispatch,
          embed,
          ...(governedRawEnabled() ? { embedRaw } : {}),
          sinks,
        }),
      );
      if (!result.ok) {
        throw new Error(`ingest failed for '${connectorId}': ${JSON.stringify(result.error)}`);
      }
      return { episodes: result.data.episodesWritten, chunks: result.data.chunksWritten };
    },
  };
}
