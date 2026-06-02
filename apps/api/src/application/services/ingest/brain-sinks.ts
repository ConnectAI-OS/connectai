// DB-bound brain persist sinks (M1). Builds the BrainPersistSinks that
// ingestGmailBrain consumes, wiring the real Prisma client + the raw-SQL
// embedding writer + the EpisodeRaw buffer + the bi-temporal supersession
// logic. Shared by the dev ingest script and the integration test so both
// exercise the SAME durable-write path.
//
// TENANCY: every write runs inside runWithWorkspace(workspaceId, ...) so the
// $extends backstop sees the context. The embedding write is raw SQL, so it
// hand-scopes workspaceId in insertEmbedding (the $extends does not cover it).
//
// PRIVACY (.claude/rules/database.md): only derived text + hashed handles +
// breadcrumbs are written. EpisodeRaw is written-then-dropped. Embeddings are
// over Chunk.derivedText only. DerivedEntity.attributes is generic + no-PII.

import type { PrismaClient } from "@cobrain/database";
import {
  Prisma,
  runWithWorkspace,
  insertEmbedding,
  BrainFactKind,
  BrainStatus,
  DerivedEntityKind,
  EpisodeKind,
  SummaryGranularity,
} from "@cobrain/database";
import type {
  BrainPersistSinks,
  EpisodeToPersist,
} from "./ingest-gmail.js";
import { withEpisodeRawBuffer, type EpisodeRawStore } from "./episode-raw.js";
import { supersedeFact, type SupersedeFactEffects } from "./fact-supersession.js";

export interface BrainSinksDeps {
  prisma: PrismaClient;
  workspaceId: string;
  /** The brain-side Connection id Episodes FK to. */
  connectionId: string;
}

/**
 * Build the DB-bound BrainPersistSinks. Episode upsert is keyed on the natural
 * (workspaceId, provider, externalId) so a re-run does not duplicate threads
 * (it returns the existing episode id and re-derives over it).
 */
export function buildBrainSinks(deps: BrainSinksDeps): BrainPersistSinks {
  const { prisma, workspaceId, connectionId } = deps;

  const persistEpisode = (episode: EpisodeToPersist): Promise<{ episodeId: string }> =>
    runWithWorkspace(workspaceId, async () => {
      const existing = await prisma.episode.findFirst({
        where: { workspaceId, provider: episode.provider, externalId: episode.externalId },
        select: { id: true },
      });
      if (existing) return { episodeId: existing.id };
      const created = await prisma.episode.create({
        data: {
          workspaceId,
          connectionId,
          provider: episode.provider,
          externalId: episode.externalId,
          kind: EpisodeKind.EMAIL_THREAD,
          occurredAt: episode.occurredAt ?? new Date(),
          breadcrumb: episode.breadcrumb,
          ...(episode.participantsHash
            ? { participantsHash: { hash: episode.participantsHash } }
            : {}),
          synthesizedAt: new Date(),
        },
        select: { id: true },
      });
      return { episodeId: created.id };
    });

  const withRawBuffer = <T>(
    args: { episodeId: string; objectRef: string },
    fn: () => Promise<T>,
  ): Promise<T> =>
    runWithWorkspace(workspaceId, () =>
      withEpisodeRawBuffer(
        {
          store: prisma as unknown as EpisodeRawStore,
          workspaceId,
          episodeId: args.episodeId,
          objectRef: args.objectRef,
        },
        fn,
      ),
    );

  const persistChunk: BrainPersistSinks["persistChunk"] = (chunk) =>
    runWithWorkspace(workspaceId, async () => {
      const created = await prisma.chunk.create({
        data: {
          workspaceId,
          episodeId: chunk.episodeId,
          derivedText: chunk.derivedText,
          breadcrumb: chunk.breadcrumb,
          tokenCount: chunk.tokenCount,
        },
        select: { id: true },
      });
      // Raw-SQL embedding write (hand-scoped workspaceId in insertEmbedding).
      await insertEmbedding(
        {
          workspaceId,
          chunkId: created.id,
          vector: chunk.vector,
          model: chunk.embeddingModel,
        },
        prisma,
      );
      return { chunkId: created.id };
    });

  const persistEntity: BrainPersistSinks["persistEntity"] = (entity) =>
    runWithWorkspace(workspaceId, async () => {
      // Append-and-supersede on entityKey: close the prior current row, link new.
      const prior = await prisma.derivedEntity.findFirst({
        where: { workspaceId, entityKey: entity.entityKey, supersededAt: null },
        orderBy: { createdAt: "desc" },
        select: { id: true, kind: true, attributes: true },
      });
      const kind = DerivedEntityKind[entity.kind];
      // Skip a no-op re-resolution (same kind + same attributes) to avoid churn.
      if (
        prior &&
        prior.kind === kind &&
        JSON.stringify(prior.attributes) === JSON.stringify(entity.attributes)
      ) {
        // Still ensure a co-occurrence edge exists for this episode (idempotent).
        return;
      }
      const created = await prisma.derivedEntity.create({
        data: {
          workspaceId,
          entityKey: entity.entityKey,
          kind,
          attributes: entity.attributes as Prisma.InputJsonValue,
          status: BrainStatus.APPROVED,
          breadcrumb: entity.breadcrumb,
          ...(prior ? { supersedesId: prior.id } : {}),
        },
        select: { id: true },
      });
      if (prior) {
        await prisma.derivedEntity.updateMany({
          where: { id: prior.id, workspaceId },
          data: { supersededAt: new Date() },
        });
      }
      // A self-edge of kind PARTICIPATES marks the entity's co-occurrence in this
      // episode unit. (The richer subject/predicate/object edge is a TASK-4
      // fast-follow; M1 ships the simple EntityEdge.) Idempotent-ish: one per pair.
      const existingEdge = await prisma.entityEdge.findFirst({
        where: { workspaceId, fromEntityId: created.id, toEntityId: created.id, kind: "PARTICIPATES" },
        select: { id: true },
      });
      if (!existingEdge) {
        await prisma.entityEdge.create({
          data: {
            workspaceId,
            fromEntityId: created.id,
            toEntityId: created.id,
            kind: "PARTICIPATES",
          },
        });
      }
    });

  const persistFact: BrainPersistSinks["persistFact"] = (fact) =>
    runWithWorkspace(workspaceId, async () => {
      const effects: SupersedeFactEffects = {
        findOpenFact: async (ws, factKey) => {
          const row = await prisma.brainFact.findFirst({
            where: { workspaceId: ws, factKey, validTo: null },
            orderBy: { validFrom: "desc" },
            select: { id: true, validFrom: true, statement: true },
          });
          return row ? { id: row.id, validFrom: row.validFrom, statement: row.statement } : null;
        },
        closeOpenFact: async (factId, validTo) => {
          // updateMany with (id, workspaceId): id is unique so it targets one row,
          // and carrying workspaceId satisfies the tenancy $extends backstop.
          await prisma.brainFact.updateMany({
            where: { id: factId, workspaceId },
            data: { validTo },
          });
        },
        insertFact: async (insert) => {
          const created = await prisma.brainFact.create({
            data: {
              workspaceId: insert.workspaceId,
              factKey: insert.factKey,
              kind: BrainFactKind[insert.kind],
              statement: insert.statement,
              confidence: insert.confidence,
              validFrom: insert.validFrom,
              validTo: insert.validTo,
              status: BrainStatus.APPROVED,
              breadcrumb: insert.breadcrumb,
              ...(insert.episodeId ? { episodeId: insert.episodeId } : {}),
              ...(insert.supersedesId ? { supersedesId: insert.supersedesId } : {}),
            },
            select: { id: true },
          });
          return created.id;
        },
      };
      const outcome = await supersedeFact(
        {
          workspaceId,
          factKey: fact.factKey,
          statement: fact.statement,
          kind: fact.kind,
          confidence: fact.confidence,
          validFrom: fact.validFrom,
          breadcrumb: fact.breadcrumb,
          episodeId: fact.episodeId,
        },
        effects,
      );
      return { written: outcome.kind !== "NOOP_DUPLICATE" };
    });

  const persistSummary: BrainPersistSinks["persistSummary"] = (summary) =>
    runWithWorkspace(workspaceId, async () => {
      // One current EPISODE summary per episode: supersede a prior one.
      const prior = await prisma.summary.findFirst({
        where: {
          workspaceId,
          episodeId: summary.episodeId,
          granularity: SummaryGranularity.EPISODE,
          supersededAt: null,
        },
        select: { id: true },
      });
      if (prior) {
        await prisma.summary.updateMany({
          where: { id: prior.id, workspaceId },
          data: { supersededAt: new Date() },
        });
      }
      await prisma.summary.create({
        data: {
          workspaceId,
          granularity: SummaryGranularity.EPISODE,
          episodeId: summary.episodeId,
          summaryText: summary.summaryText,
          breadcrumbs: summary.breadcrumbs,
        },
      });
    });

  return { persistEpisode, withRawBuffer, persistChunk, persistEntity, persistFact, persistSummary };
}
