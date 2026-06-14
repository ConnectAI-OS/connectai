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
// PRIVACY (.claude/rules/database.md, GOVERNED-RAW): under governed-raw (section 2,
// allowed durable: chunked raw provider content) Chunk.rawText durably holds the
// token-windowed raw substrate and the embedding is computed over THAT raw text
// (the recall substrate). Derived text + hashed handles + breadcrumbs are also
// written (derived is additive enrichment). The raw zone is encrypted at rest with
// key separation (SR-10); encryption infra is a PROD-DEPLOY precondition, DEFERRED
// off the dev code path (S2-verification.md). DerivedEntity.attributes is generic +
// no-PII. EpisodeRaw is still written-then-dropped (its removal is DEFERRED).

import type { PrismaClient } from "@connectai/database";
import type { ReadQuery } from "@connectai/connectors-core";
import {
  Prisma,
  runWithWorkspace,
  insertEmbedding,
  BrainFactKind,
  BrainStatus,
  DerivedEntityKind,
  EpisodeDirection,
  EpisodeKind,
  EpisodeParticipantRole,
  SummaryGranularity,
} from "@connectai/database";
import type {
  BrainPersistSinks,
  EpisodeToPersist,
} from "./ingest-gmail.js";
import { withEpisodeRawBuffer, type EpisodeRawStore } from "./episode-raw.js";
import { supersedeFact, type SupersedeFactEffects } from "./fact-supersession.js";
import {
  supersedeDerivedProcedure,
  type ProcedureSupersedeEffects,
  type ProcedureStatus,
} from "./procedural-supersession.js";

export interface BrainSinksDeps {
  prisma: PrismaClient;
  workspaceId: string;
  /** The brain-side Connection id Episodes FK to. */
  connectionId: string;
}

// Categorical write-boundary guard for Chunk text. A Postgres `text` column cannot store a NUL byte
// (0x00) even though it is valid UTF-8 ("invalid byte sequence for encoding UTF8: 0x00", error 22021),
// and an embedded NUL crashes chunk.create and drops the record at the derive stage. cleanRawText
// strips control chars from the raw substrate at the connector boundary, but derivedText (LLM output)
// and the ingest-side windowRawString fallback do not pass through it, so persistChunk strips NUL from
// every text field here as the last line of defense. Cheap and idempotent (no allocation when clean).
export function stripNul(s: string): string {
  const NUL = String.fromCharCode(0);
  return s.includes(NUL) ? s.split(NUL).join("") : s;
}

const EPISODE_KIND_BY_READ_KIND: Record<ReadQuery["kind"], EpisodeKind> = {
  "email.thread": EpisodeKind.EMAIL_THREAD,
  "calendar.event": EpisodeKind.CALENDAR_EVENT,
  "meeting.transcript": EpisodeKind.MEETING_TRANSCRIPT,
  "chat.thread": EpisodeKind.CHAT_THREAD,
  document: EpisodeKind.DOCUMENT,
  "issue.item": EpisodeKind.ISSUE_TRACKER_ITEM,
  // Agent-history read kinds (Paperclip CON-82): a run / approval-decision on a work item is
  // issue-tracker activity, so both persist as ISSUE_TRACKER_ITEM (no new EpisodeKind / migration; the
  // ask source-gate already covers ISSUE_TRACKER_ITEM, so runs / decisions are queryable on ingest).
  "agent.run": EpisodeKind.ISSUE_TRACKER_ITEM,
  "agent.decision": EpisodeKind.ISSUE_TRACKER_ITEM,
  "crm.record": EpisodeKind.CRM_RECORD,
  payment: EpisodeKind.PAYMENT,
  "support.ticket": EpisodeKind.SUPPORT_TICKET,
};

export function episodeKindForReadKind(recordKind?: string): EpisodeKind {
  if (!recordKind) return EpisodeKind.EMAIL_THREAD;
  if (recordKind in EPISODE_KIND_BY_READ_KIND) {
    return EPISODE_KIND_BY_READ_KIND[recordKind as ReadQuery["kind"]];
  }
  throw new Error(`Unsupported connector read kind: ${recordKind}`);
}

/**
 * Build the DB-bound BrainPersistSinks. Episode upsert is keyed on the natural
 * (workspaceId, provider, externalId) so a re-run does not duplicate threads
 * (it returns the existing episode id and re-derives over it).
 */
export function buildBrainSinks(deps: BrainSinksDeps): BrainPersistSinks {
  const { prisma, workspaceId, connectionId } = deps;

  // DERIVED thread metadata (M4): the last-message direction + message count carried on the
  // EpisodeToPersist. A direction enum + an integer (no body / subject / name), allowed durable
  // (database.md section 2). Mapped to the Prisma EpisodeDirection enum.
  const directionData = (episode: EpisodeToPersist) => ({
    ...(episode.lastMessageDirection
      ? { lastMessageDirection: EpisodeDirection[episode.lastMessageDirection] }
      : {}),
    ...(episode.messageCount !== undefined ? { messageCount: episode.messageCount } : {}),
  });

  // Persist the per-person activity-graph edges for an episode (Task 4). IDEMPOTENT: delete the
  // existing EpisodeParticipant rows for this episode, then createMany the new set, so a re-sync of
  // the same thread replaces (never duplicates) the edges. Runs on BOTH the new and re-sync paths.
  // occurredAt is denormalized from the parent Episode at write time. The handle/rawRoleTag/provider
  // stay non-PII (opaque handle, opaque role tag, coarse provider). The label MAY carry a display
  // name/email under the carve-out (database.md section 2, founder decision 2026-06-04); raw bodies /
  // subjects / transcripts stay forbidden. role + isOwnerSide are derived enums/flags. Takes the transaction
  // client (tx) so the delete-then-insert shares the persistEpisode transaction: never half-written.
  const persistParticipants = async (
    tx: Prisma.TransactionClient,
    episodeId: string,
    occurredAt: Date,
    episode: EpisodeToPersist,
  ): Promise<void> => {
    const participants = episode.participants ?? [];
    await tx.episodeParticipant.deleteMany({ where: { workspaceId, episodeId } });
    if (participants.length === 0) return;
    await tx.episodeParticipant.createMany({
      data: participants.map((p) => ({
        workspaceId,
        episodeId,
        participantHandle: p.handle,
        role: EpisodeParticipantRole[p.role],
        isOwnerSide: p.isOwnerSide,
        rawRoleTag: p.rawRoleTag ?? null,
        // The label is a display name / email from a provider header, the one durable text field that
        // does NOT pass through cleanRawText. Strip NUL so a malformed header can't trip the same
        // Postgres 22021 and roll back the whole episode transaction (keeps the guard categorical).
        label: p.label != null ? stripNul(p.label) : null,
        // The DENORMALIZED person-merge key + bulk flag (FOLLOWUP Phase 2), computed at the connector
        // seam (deriveMergeKey) where the raw identifier is available, mapped straight through here.
        // deriveMergeKey always sets personKey; the `handle:` fallback guarantees a non-null grouping
        // key so the ranking never produces a NULL bucket (the q_participants view needs no COALESCE).
        personKey: p.personKey ?? `handle:${p.handle}`,
        isBulk: p.isBulk ?? false,
        provider: episode.provider,
        occurredAt,
      })),
    });
  };

  const persistEpisode = (episode: EpisodeToPersist): Promise<{ episodeId: string }> =>
    runWithWorkspace(workspaceId, async () =>
      // The Episode upsert + the participant delete-then-insert run in a SINGLE interactive
      // transaction (mirrors clearEpisodeChunks' never-half-clear discipline) so the episode and its
      // participant edges are atomic: a re-ingest can never delete the prior edges then fail to
      // re-insert (silent edge loss). The tx client carries the same $extends tenancy backstop and
      // we stay inside runWithWorkspace. The upserted Episode id is obtained within the same tx.
      prisma.$transaction(async (tx) => {
        const existing = await tx.episode.findFirst({
          where: { workspaceId, provider: episode.provider, externalId: episode.externalId },
          select: { id: true, occurredAt: true },
        });
        if (existing) {
          // Re-sync of a known thread: refresh the derived direction/timing metadata so a NEW message
          // advances lastMessageDirection / occurredAt / messageCount (and, in turn, the M4 detector's
          // day-bucket dedupe key). Still no raw field; only the derived enum + count + timestamp.
          // The EpisodeParticipant.occurredAt mirrors the Episode.occurredAt as it stands AFTER this
          // update (the new occurredAt when supplied, else the prior stored value).
          const occurredAt = episode.occurredAt ?? existing.occurredAt;
          await tx.episode.updateMany({
            where: { id: existing.id, workspaceId },
            data: {
              ...(episode.occurredAt ? { occurredAt: episode.occurredAt } : {}),
              ...directionData(episode),
              synthesizedAt: new Date(),
            },
          });
          await persistParticipants(tx, existing.id, occurredAt, episode);
          return { episodeId: existing.id };
        }
        const occurredAt = episode.occurredAt ?? new Date();
        const created = await tx.episode.create({
          data: {
            workspaceId,
            connectionId,
            provider: episode.provider,
            externalId: episode.externalId,
            kind: episodeKindForReadKind(episode.recordKind),
            occurredAt,
            breadcrumb: episode.breadcrumb,
            ...(episode.participantsHash
              ? { participantsHash: { hash: episode.participantsHash } }
              : {}),
            ...directionData(episode),
            synthesizedAt: new Date(),
          },
          select: { id: true },
        });
        await persistParticipants(tx, created.id, occurredAt, episode);
        return { episodeId: created.id };
      }),
    );

  // Narrow adapter (FIX-9): the EpisodeRawStore interface is a deliberate SUBSET
  // of the Prisma episodeRaw delegate (narrower arg shapes + a {id} create
  // result). Rather than a `prisma as unknown as EpisodeRawStore` double cast that
  // hides any future drift, we adapt the three methods we use explicitly: each
  // forwards to the real delegate, so a signature change on the Prisma side
  // surfaces here as a type error instead of being masked.
  const episodeRawStore: EpisodeRawStore = {
    episodeRaw: {
      create: (createArgs) => prisma.episodeRaw.create({ ...createArgs, select: { id: true } }),
      updateMany: (updateArgs) => prisma.episodeRaw.updateMany(updateArgs),
      deleteMany: (deleteArgs) => prisma.episodeRaw.deleteMany(deleteArgs),
    },
  };

  const withRawBuffer = <T>(
    args: { episodeId: string; objectRef: string },
    fn: () => Promise<T>,
  ): Promise<T> =>
    runWithWorkspace(workspaceId, () =>
      withEpisodeRawBuffer(
        {
          store: episodeRawStore,
          workspaceId,
          episodeId: args.episodeId,
          objectRef: args.objectRef,
        },
        fn,
      ),
    );

  const clearEpisodeChunks: BrainPersistSinks["clearEpisodeChunks"] = (args) =>
    runWithWorkspace(workspaceId, async () => {
      // Embedding.chunkId FK is ON DELETE RESTRICT (see the init migration), so a
      // bare Chunk delete with an existing Embedding would fail. Delete the
      // Embedding rows for this episode's chunks FIRST, then the chunks. Both are
      // workspace-scoped so the $extends tenancy backstop is satisfied. Run inside
      // a transaction so a re-ingest never half-clears (chunks gone, embeddings
      // orphaned, or vice versa).
      await prisma.$transaction(async (tx) => {
        const priorChunks = await tx.chunk.findMany({
          where: { workspaceId, episodeId: args.episodeId },
          select: { id: true },
        });
        if (priorChunks.length === 0) return;
        const chunkIds = priorChunks.map((c) => c.id);
        await tx.embedding.deleteMany({
          where: { workspaceId, chunkId: { in: chunkIds } },
        });
        await tx.chunk.deleteMany({
          where: { workspaceId, episodeId: args.episodeId },
        });
      });
    });

  const persistChunk: BrainPersistSinks["persistChunk"] = (chunk) =>
    runWithWorkspace(workspaceId, async () => {
      const created = await prisma.chunk.create({
        data: {
          workspaceId,
          episodeId: chunk.episodeId,
          // PARENT RETRIEVAL (S7): the 0-based in-episode order, so recall can reassemble the parent
          // episode in document order (search small, answer big) instead of losing the answer span to
          // per-episode dedupe. Stamped from the shared windower on the raw path.
          seq: chunk.seq,
          // stripNul: a Postgres `text` column rejects a NUL byte (0x00), which crashes this create and
          // drops the record. Guard every text field at the durable write (see stripNul above).
          derivedText: stripNul(chunk.derivedText),
          // GOVERNED-RAW (database rules section 2, allowed durable: chunked raw provider content).
          // The durable raw retrieval substrate. Null on the legacy derived-only path; set when the
          // connector emitted rawChunks and the raw embedder is wired. This is the FIRST durable raw
          // write. NOTE (DEFERRED, S2-verification.md): encryption-at-rest of this zone with key
          // separation (SR-10) is a PROD-DEPLOY precondition for the first PRODUCTION durable-raw
          // write; it is documented and gated there, not on the dev code path.
          //
          // NOTE (purge ordering, DEFERRED): the right-to-delete / hard-purge endpoint (database.md
          // section 3) must delete a purged chunk's Embedding rows (the inversion-surface raw vectors)
          // BEFORE the Chunk rows: the Embedding.chunkId FK is ON DELETE RESTRICT, so deleting a Chunk
          // with a surviving Embedding fails. Reuse the embeddings-then-chunks ordering already in
          // clearEpisodeChunks (above).
          ...(chunk.rawText !== undefined ? { rawText: stripNul(chunk.rawText) } : {}),
          breadcrumb: chunk.breadcrumb,
          tokenCount: chunk.tokenCount,
        },
        select: { id: true },
      });
      // Raw-SQL embedding write (hand-scoped workspaceId in insertEmbedding).
      // GOVERNED-RAW (database rules section 2): the embedding-source discriminator. When this chunk
      // carries rawText, the vector was computed over RAW (the substrate) via embedRaw, so it is
      // tagged "raw"; otherwise it is over derivedText and tagged "derived". S3 retrieval filters on
      // this so raw and derived vectors (which share one HNSW index) stay distinguishable.
      await insertEmbedding(
        {
          workspaceId,
          chunkId: created.id,
          vector: chunk.vector,
          model: chunk.embeddingModel,
          embeddingSource: chunk.rawText !== undefined ? "raw" : "derived",
        },
        prisma,
      );
      return { chunkId: created.id };
    });

  const persistEntity: BrainPersistSinks["persistEntity"] = (entity) =>
    runWithWorkspace(workspaceId, async () => {
      const kind = DerivedEntityKind[entity.kind];
      // Append-and-supersede on entityKey: close the prior current row FIRST, then
      // create the new one, mirroring supersedeFact's close-first ordering. The
      // close + create run in a single transaction (FIX-4) so a mid-op crash can
      // never leave two supersededAt:null rows for one entityKey (the partial
      // unique index derivedentity_one_current_per_key is the HARD backstop).
      await prisma.$transaction(async (tx) => {
        const prior = await tx.derivedEntity.findFirst({
          where: { workspaceId, entityKey: entity.entityKey, supersededAt: null },
          orderBy: { createdAt: "desc" },
          select: { id: true, kind: true, attributes: true },
        });
        // No-op re-resolution (same kind + same attributes): nothing changed, so
        // leave the current row open and write no new row (avoids churn). The
        // co-occurrence edge already exists from the run that first created it.
        if (
          prior &&
          prior.kind === kind &&
          JSON.stringify(prior.attributes) === JSON.stringify(entity.attributes)
        ) {
          return;
        }
        // Close the prior open row FIRST so the partial unique index never sees
        // two open rows for the key, even momentarily within the transaction.
        if (prior) {
          await tx.derivedEntity.updateMany({
            where: { id: prior.id, workspaceId },
            data: { supersededAt: new Date() },
          });
        }
        const created = await tx.derivedEntity.create({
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
        // A self-edge of kind PARTICIPATES marks the entity's co-occurrence in this
        // episode unit. (The richer subject/predicate/object edge is a TASK-4
        // fast-follow; M1 ships the simple EntityEdge.) One per (entity, kind).
        const existingEdge = await tx.entityEdge.findFirst({
          where: { workspaceId, fromEntityId: created.id, toEntityId: created.id, kind: "PARTICIPATES" },
          select: { id: true },
        });
        if (!existingEdge) {
          await tx.entityEdge.create({
            data: {
              workspaceId,
              fromEntityId: created.id,
              toEntityId: created.id,
              kind: "PARTICIPATES",
            },
          });
        }
      });
    });

  const persistFact: BrainPersistSinks["persistFact"] = (fact) =>
    runWithWorkspace(workspaceId, async () => {
      // The close + insert (and the backfill next-interval lookup) run in a SINGLE
      // interactive transaction (FIX-4) so a crash between the close and the
      // insert cannot leave a factKey with ZERO open intervals, and concurrent
      // ingests serialize on the row rather than hard-failing the partial unique
      // index brainfact_one_open_interval_per_key. The tx client carries the same
      // $extends tenancy backstop, and we stay inside runWithWorkspace.
      const outcome = await prisma.$transaction(async (tx) => {
        const effects: SupersedeFactEffects = {
          findOpenFact: async (ws, factKey) => {
            const row = await tx.brainFact.findFirst({
              where: { workspaceId: ws, factKey, validTo: null },
              orderBy: { validFrom: "desc" },
              select: { id: true, validFrom: true, statement: true, status: true },
            });
            // Carry the open row's status so supersedeFact can apply the ED-10
            // deference rule (a mined PROPOSED fact never supersedes an APPROVED one).
            return row
              ? { id: row.id, validFrom: row.validFrom, statement: row.statement, status: row.status }
              : null;
          },
          findNextValidFromAfter: async (ws, factKey, after) => {
            // Smallest validFrom strictly greater than `after`, across closed AND
            // open rows: the start of the next interval (bounds a backfill that
            // lands in a gap so out-of-order backfills never overlap).
            const row = await tx.brainFact.findFirst({
              where: { workspaceId: ws, factKey, validFrom: { gt: after } },
              orderBy: { validFrom: "asc" },
              select: { validFrom: true },
            });
            return row ? row.validFrom : null;
          },
          findCoveringClosedInterval: async (ws, factKey, at) => {
            // The CLOSED interval with validFrom <= at < validTo (a backfill landing
            // inside it splits it). validTo not null excludes the open row.
            const row = await tx.brainFact.findFirst({
              where: {
                workspaceId: ws,
                factKey,
                validFrom: { lte: at },
                validTo: { gt: at },
              },
              orderBy: { validFrom: "desc" },
              select: { id: true, validFrom: true, validTo: true },
            });
            return row && row.validTo
              ? { id: row.id, validFrom: row.validFrom, validTo: row.validTo }
              : null;
          },
          setFactValidTo: async (factId, validTo) => {
            // updateMany with (id, workspaceId): id is unique so it targets one row,
            // and carrying workspaceId satisfies the tenancy $extends backstop.
            await tx.brainFact.updateMany({
              where: { id: factId, workspaceId },
              data: { validTo },
            });
          },
          insertFact: async (insert) => {
            const created = await tx.brainFact.create({
              data: {
                workspaceId: insert.workspaceId,
                factKey: insert.factKey,
                kind: BrainFactKind[insert.kind],
                statement: insert.statement,
                confidence: insert.confidence,
                validFrom: insert.validFrom,
                validTo: insert.validTo,
                // ED-10: default APPROVED (the general extractor + every prior
                // caller), PROPOSED for a mined preference so it is never
                // auto-trusted (query_facts reads only APPROVED).
                status: BrainStatus[insert.status ?? "APPROVED"],
                breadcrumb: insert.breadcrumb,
                ...(insert.episodeId ? { episodeId: insert.episodeId } : {}),
                ...(insert.supersedesId ? { supersedesId: insert.supersedesId } : {}),
              },
              select: { id: true },
            });
            return created.id;
          },
        };
        return supersedeFact(
          {
            workspaceId,
            factKey: fact.factKey,
            statement: fact.statement,
            kind: fact.kind,
            confidence: fact.confidence,
            validFrom: fact.validFrom,
            breadcrumb: fact.breadcrumb,
            episodeId: fact.episodeId,
            ...(fact.status ? { status: fact.status } : {}),
          },
          effects,
        );
      });
      // A pure dedupe no-op and an ED-10 deference no-op both wrote nothing.
      return {
        written: outcome.kind !== "NOOP_DUPLICATE" && outcome.kind !== "DEFERRED_TO_APPROVED",
      };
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

  const persistProcedural: NonNullable<BrainPersistSinks["persistProcedural"]> = (
    procedure,
  ) =>
    runWithWorkspace(workspaceId, async () => {
      // The findCurrent + close + insert run in a SINGLE interactive transaction
      // (mirrors persistFact / persistEntity close-first discipline) so a crash
      // between the close and the insert cannot leave a procedureKey with ZERO
      // current rows, and concurrent ingests serialize on the row. The partial
      // unique index proceduralrecord_one_current_per_key is the HARD backstop.
      const outcome = await prisma.$transaction(async (tx) => {
        const effects: ProcedureSupersedeEffects = {
          findCurrent: async (ws, procedureKey) => {
            const row = await tx.proceduralRecord.findFirst({
              where: { workspaceId: ws, procedureKey, isCurrent: true, validTo: null },
              orderBy: { validFrom: "desc" },
              select: { id: true, status: true, title: true, statement: true, validFrom: true },
            });
            return row
              ? {
                  id: row.id,
                  status: row.status as ProcedureStatus,
                  title: row.title,
                  statement: row.statement,
                  validFrom: row.validFrom,
                }
              : null;
          },
          closeCurrent: async (id, supersededAt) => {
            // updateMany with (id, workspaceId): id is unique so it targets one
            // row, and carrying workspaceId satisfies the tenancy $extends backstop.
            await tx.proceduralRecord.updateMany({
              where: { id, workspaceId },
              data: { isCurrent: false, supersededAt, validTo: supersededAt },
            });
          },
          insert: async (ins) => {
            const created = await tx.proceduralRecord.create({
              data: {
                workspaceId: ins.workspaceId,
                procedureKey: ins.procedureKey,
                title: ins.title,
                statement: ins.statement,
                status: BrainStatus[ins.status],
                isCurrent: ins.isCurrent,
                validFrom: ins.validFrom,
                validTo: ins.validTo,
                breadcrumb: ins.breadcrumb,
                ...(ins.supersedesId ? { supersedesId: ins.supersedesId } : {}),
              },
              select: { id: true },
            });
            return created.id;
          },
        };
        return supersedeDerivedProcedure(
          {
            workspaceId,
            procedureKey: procedure.procedureKey,
            title: procedure.title,
            statement: procedure.statement,
            validFrom: procedure.validFrom,
            breadcrumb: procedure.breadcrumb,
          },
          effects,
        );
      });
      return { written: outcome.kind !== "DEFERRED_NOOP" };
    });

  return {
    persistEpisode,
    withRawBuffer,
    clearEpisodeChunks,
    persistChunk,
    persistEntity,
    persistFact,
    persistSummary,
    persistProcedural,
  };
}
