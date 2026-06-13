// The REAL demo-seed effects: idempotent Workspace/Connection upserts + the real ingest pipeline
// (ingestRecords + buildBrainSinks) over the @connectai/database prisma, with the inference chokepoint
// routed to local Ollama. The dispatch/embed adapters are the SAME liveDispatch/liveEmbed/
// liveEmbedRawIfEnabled the production loop uses (apps/loop-svc/src/sync/live.ts), so the demo seed
// cannot drift from the live inference wiring. Every write runs inside runWithWorkspace so the RLS
// $extends backstop sees the tenant context (mirrors scripts/dev/ingest-gmail.ts). The connector seeds
// inject a mock token repository, so no vault credential is needed. No em dashes (CLAUDE.md).
import { prisma, runWithWorkspace, seedConnectorCatalog, Prisma, ExternalProvider } from "@connectai/database";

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

// connectorKey (ConnectorType.key) -> ExternalProvider enum, for the OAuth-side ProviderConnection row
// that makes the workspace "look connected" (the web Connections page + the MCP list_sources read it).
const CONNECTOR_TO_PROVIDER: Record<string, ExternalProvider> = {
  gmail: ExternalProvider.GMAIL,
  google_calendar: ExternalProvider.GOOGLE_CALENDAR,
  slack: ExternalProvider.SLACK,
  granola: ExternalProvider.GRANOLA,
  notion: ExternalProvider.NOTION,
  linear: ExternalProvider.LINEAR,
  github: ExternalProvider.GITHUB,
  stripe: ExternalProvider.STRIPE,
  hubspot: ExternalProvider.HUBSPOT,
  intercom: ExternalProvider.INTERCOM,
};

/**
 * Delete the demo workspace's brain rows so `--reset` re-seeds a clean substrate. Scoped to the demo
 * workspace only; the catalog + Workspace + User rows are kept (ensureWorkspace re-runs anyway).
 *
 * The brain FKs have NO cascade (verified against the init migration: ON DELETE RESTRICT / SET NULL),
 * so this deletes children before parents. The whole sweep runs in ONE transaction, so an ordering
 * miss fails loudly and atomically instead of half-clearing. EVERY workspace-scoped table that FKs into
 * the parents below is included (even ones the demo path does not currently write, e.g. EpisodeRaw /
 * ProviderAccount / LearningSignal) so the reset is robust if this is ever pointed at a richer
 * workspace. ConnectionSession has no workspaceId column, so it is cleared via its Connection relation.
 * No em dashes (CLAUDE.md).
 */
export async function resetWorkspaceBrain(workspaceId: string): Promise<void> {
  await runWithWorkspace(workspaceId, async () => {
    await prisma.$transaction(async (tx) => {
      const where = { workspaceId };
      // Action/learning rows first: LearningSignal RESTRICT-FKs Insight / ProposedAction /
      // ActionLedgerEntry, and ProposedAction RESTRICT-FKs Insight, so the chain is
      // learningSignal -> actionLedgerEntry/proposedAction -> insight (each before its parent).
      await tx.learningSignal.deleteMany({ where });
      await tx.actionLedgerEntry.deleteMany({ where });
      await tx.proposedAction.deleteMany({ where });
      await tx.insight.deleteMany({ where });
      // Episode children (all RESTRICT-FK Episode), then Episode.
      await tx.embedding.deleteMany({ where });
      await tx.chunk.deleteMany({ where });
      await tx.episodeRaw.deleteMany({ where });
      await tx.episodeParticipant.deleteMany({ where });
      await tx.entityEdge.deleteMany({ where });
      await tx.brainFact.deleteMany({ where });
      await tx.summary.deleteMany({ where });
      await tx.proceduralRecord.deleteMany({ where });
      await tx.derivedEntity.deleteMany({ where });
      await tx.episode.deleteMany({ where });
      // Connection children, then Connection. ConnectionSession has no workspaceId (cleared via its
      // Connection relation). ProviderAccount/ProviderConnection are Workspace-scoped OAuth rows the
      // demo never writes; cleared for robustness (account before its parent providerConnection).
      await tx.connectionSession.deleteMany({ where: { connection: { workspaceId } } });
      await tx.connectionSyncClaim.deleteMany({ where });
      await tx.providerAccount.deleteMany({ where });
      await tx.providerConnection.deleteMany({ where });
      await tx.connection.deleteMany({ where });
    });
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
      // Mirror an OAuth-side ProviderConnection so the workspace looks connected on the Connections page
      // and the MCP list_sources tool (both read ProviderConnection, not the brain Connection).
      // Idempotent by (workspaceId, provider); reset clears it.
      //
      // DEMO RECORDING MODE (CON-89): when COBRAIN_DEMO_CONNECT_MOCK=1 we DELIBERATELY skip the
      // ProviderConnection mirror so the brain corpus is pre-seeded but every connector starts
      // DISCONNECTED on the Connections page. The demo video then connects each one on camera through
      // the real UI (the API's env-gated mock-connect path creates the READY ProviderConnection). The
      // brain Connection + episodes above are still seeded, so retrieval/ask answer the moment a
      // connector flips READY. No flag => the live behavior (mirror READY immediately) is unchanged.
      const provider = CONNECTOR_TO_PROVIDER[connectorKey];
      const startDisconnected = process.env["COBRAIN_DEMO_CONNECT_MOCK"] === "1";
      if (provider && !startDisconnected) {
        await runWithWorkspace(workspaceId, async () => {
          const existing = await prisma.providerConnection.findFirst({
            where: { workspaceId, provider },
            select: { id: true },
          });
          if (!existing) {
            await prisma.providerConnection.create({ data: { workspaceId, provider, status: "READY" } });
          }
        });
      }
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
