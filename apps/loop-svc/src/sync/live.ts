// Live wiring for the orchestrator (M3): build the SyncStateRepo (cursor / coverage / freshness
// persistence) and the live windowed read + M1 sinks from Prisma + buildServerConnectors. The core
// (syncConnectionCore) stays effect-injected and testable; this composes the real DB + connector.
//
// PRIVACY: every write runs inside runWithWorkspace so the $extends tenancy backstop sees the
// context. The cursor / coverage columns carry only non-sensitive orchestration state. The connector
// read keeps the synthesize-and-discard boundary unchanged (no raw on the LakeRecord).
//
// TENANCY: a sync for workspace A only ever touches A. saveSyncResult / loadConnectionState /
// markEpisodesBackfilled all hand-carry { connectionId, workspaceId } so the backstop passes and a
// cross-tenant write is impossible.

import { ok, err, type AppResult } from "@cobrain/result";
import type { ReadResult, ReadWindow } from "@cobrain/connectors-core";
import type { PrismaClient } from "@cobrain/database";
import { runWithWorkspace, type Prisma } from "@cobrain/database";
import { buildServerConnectors, type GmailSynthesize } from "@cobrain/connections";
import { dispatchLLMCall, embed as inferenceEmbed } from "@cobrain/inference";
import { buildBrainSinks } from "../../../api/src/application/services/ingest/brain-sinks.js";
import { makeOllamaGmailSynthesize } from "../../../api/src/application/services/ingest/gmail-synthesize.js";
import type {
  IngestDispatch,
  IngestEmbed,
} from "../../../api/src/application/services/ingest/ingest-gmail.js";
import {
  type SyncStateRepo,
  type WindowedRead,
} from "./sync-connection.js";
import { parseSyncCursor, type SyncCursor } from "./phases.js";

// The F3 chokepoint dispatch + embed, adapted to the M1 ingest surface. No direct SDK import: all
// LLM/embed routes through @cobrain/inference (the chokepoint).
export const liveDispatch: IngestDispatch = (input) =>
  dispatchLLMCall({
    workspaceId: input.workspaceId,
    system: input.system,
    messages: input.messages,
    kind: input.kind,
    maxTokens: input.maxTokens,
  });

export const liveEmbed: IngestEmbed = (input) =>
  inferenceEmbed({ workspaceId: input.workspaceId, texts: input.texts });

// Build the SyncStateRepo over a Prisma client. Connection / Episode are tenant models, so every
// query is workspace-scoped (the $extends backstop + the F1 default-deny require it).
export function buildSyncStateRepo(prisma: PrismaClient): SyncStateRepo {
  return {
    loadConnectionState: ({ workspaceId, connectionId }) =>
      runWithWorkspace(workspaceId, async () => {
        const connection = await prisma.connection.findFirst({
          where: { id: connectionId, workspaceId },
          select: { syncCursor: true, coverageWindowStart: true },
        });
        if (!connection) return null;
        return {
          cursor: parseSyncCursor(connection.syncCursor),
          coverageWindowStart: connection.coverageWindowStart,
        };
      }),

    saveSyncResult: ({ workspaceId, connectionId, cursor, lastSyncAt, coverageWindowStart, client }) =>
      runWithWorkspace(workspaceId, async () => {
        // Run on the caller's interactive-tx client when one is supplied (atomic with the backfill
        // watermark write, FIX-7), else on the repo's base client. Both are $extends-wrapped, so the
        // tenancy backstop sees this updateMany's where.workspaceId under the ambient context.
        const db = client ?? prisma;
        await db.connection.updateMany({
          where: { id: connectionId, workspaceId },
          data: {
            syncCursor: cursor as unknown as Prisma.InputJsonValue,
            lastSyncAt,
            ...(coverageWindowStart ? { coverageWindowStart } : {}),
          },
        });
      }),

    markEpisodesBackfilled: ({ workspaceId, connectionId }) =>
      runWithWorkspace(workspaceId, async () => {
        await prisma.episode.updateMany({
          where: { workspaceId, connectionId },
          data: { coverageState: "BACKFILLED" },
        });
      }),

    earliestEpisodeOccurredAt: ({ workspaceId, connectionId }) =>
      runWithWorkspace(workspaceId, async () => {
        const episode = await prisma.episode.findFirst({
          where: { workspaceId, connectionId },
          orderBy: { occurredAt: "asc" },
          select: { occurredAt: true },
        });
        return episode?.occurredAt ?? null;
      }),
  };
}

// Resolve the READY Gmail ProviderAccount for a brain Connection's workspace. M3 resolves the
// account the same way the dev CLI does: the workspace's READY GMAIL_MAILBOX account. (Calendar
// parity is M6; syncConnection stays connector-agnostic so adding it is additive.)
async function resolveGmailProviderAccount(
  prisma: PrismaClient,
  workspaceId: string,
): Promise<AppResult<{ id: string }>> {
  const account = await runWithWorkspace(workspaceId, () =>
    prisma.providerAccount.findFirst({
      where: { workspaceId, provider: "GMAIL", kind: "GMAIL_MAILBOX", status: "READY" },
      select: { id: true },
      orderBy: { createdAt: "desc" },
    }),
  );
  if (!account) {
    return err({
      code: "SYNC_NO_READY_GMAIL_ACCOUNT",
      message: `no READY Gmail account for workspace ${workspaceId}`,
      statusHint: 412,
    });
  }
  return ok(account);
}

// Build the live windowed read + M1 sinks for a connection. Returns the effect bundle the core
// consumes. The synthesizer is the Ollama-backed raw->derived summarizer (synthesize-and-discard);
// the connector drops the raw bodies, only the derived summary reaches the LakeRecord.
export async function buildLiveSyncEffects(args: {
  prisma: PrismaClient;
  workspaceId: string;
  connectionId: string;
}): Promise<
  AppResult<{
    read: WindowedRead;
    sinks: ReturnType<typeof buildBrainSinks>;
  }>
> {
  const { prisma, workspaceId, connectionId } = args;

  const account = await resolveGmailProviderAccount(prisma, workspaceId);
  if (!account.ok) return account;

  const gmailSynthesize: GmailSynthesize = makeOllamaGmailSynthesize({
    workspaceId,
    dispatch: (input) =>
      dispatchLLMCall({
        workspaceId: input.workspaceId,
        system: input.system,
        messages: input.messages,
        kind: input.kind,
        maxTokens: input.maxTokens,
      }),
  });

  const built = await buildServerConnectors({
    workspaceId,
    providerAccountId: account.data.id,
    gmailSynthesize,
  });
  if (!built.ok) return built;

  const read: WindowedRead = (window: ReadWindow): Promise<AppResult<ReadResult>> =>
    built.data.gmail.read({
      kind: "email.thread",
      workspaceId,
      providerAccountId: account.data.id,
      window,
    });

  const sinks = buildBrainSinks({ prisma, workspaceId, connectionId });
  return ok({ read, sinks });
}

// Re-export the cursor type for live callers.
export type { SyncCursor };
