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

import { ok, err, type AppResult } from '@connectai/result';
import type { LakeRecord, ReadQuery, ReadResult, ReadWindow } from '@connectai/connectors-core';
import type { PrismaClient } from '@connectai/database';
import { runWithWorkspace, type Prisma } from '@connectai/database';
import { resolveLiveConnector } from "@connectai/connections";
import {
  dispatchLLMCall,
  embed as inferenceEmbed,
  embedRaw as inferenceEmbedRaw,
  governedRawEnabled,
} from "@connectai/inference";
import { buildBrainSinks } from "../../../api/src/application/services/ingest/brain-sinks.js";
import { makeOllamaCalendlySynthesize } from "../../../api/src/application/services/ingest/calendly-synthesize.js";
import { makeOllamaGmailSynthesize } from "../../../api/src/application/services/ingest/gmail-synthesize.js";
import { makeOllamaTextSynthesize } from "../../../api/src/application/services/ingest/text-synthesize.js";
import type {
  IngestDispatch,
  IngestEmbed,
  IngestEmbedRaw,
} from "../../../api/src/application/services/ingest/ingest-gmail.js";
import {
  type SyncStateRepo,
  type WindowedRead,
} from "./sync-connection.js";
import {
  decodeCompositeCursor,
  encodeCompositeCursor,
  parseSyncCursor,
  type SyncCursor,
} from "./phases.js";

// The F3 chokepoint dispatch + embed, adapted to the M1 ingest surface. No direct SDK import: all
// LLM/embed routes through @connectai/inference (the chokepoint).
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

// GOVERNED-RAW (.claude/rules/database.md section 2). The live raw-chunk embedder: routes through the
// inference chokepoint's embedRaw (same dim assertion / budget gate / audit as embed, but the non-prod
// email tripwire is skipped because raw chunk text legitimately carries addresses). This embedder is
// the live capability; whether it is wired into the effects bundle is decided by
// liveEmbedRawIfEnabled() below (default on, opt-out kill-switch).
export const liveEmbedRaw: IngestEmbedRaw = (input) =>
  inferenceEmbedRaw({ workspaceId: input.workspaceId, texts: input.texts });

// GOVERNED-RAW LIVE WRITE, DEFAULT ON (raw is the default substrate).
//
// The governed-raw durable-write path is wired into the production loop and ENABLED BY DEFAULT:
// governedRawEnabled() returns true unless the COBRAIN_GOVERNED_RAW kill-switch explicitly disables
// it (0/false/off). So by default this returns the live raw embedder and ingestGmailBrain writes
// durable Chunk.rawText + a raw embedding. PROD PRECONDITION (ops, not a code default): the raw zone
// must be encrypted at rest with key separation (.claude/rules/database.md sections 5 and 7) before
// real-user production go-live; that is enforced at the deploy layer, not by defaulting the feature
// off. When the kill-switch disables governed-raw this returns undefined and ingestGmailBrain takes
// the derived-only path (Chunk.rawText stays null).
export function liveEmbedRawIfEnabled(): IngestEmbedRaw | undefined {
  return governedRawEnabled() ? liveEmbedRaw : undefined;
}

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

    saveSyncResult: ({
      workspaceId,
      connectionId,
      cursor,
      lastSyncAt,
      coverageWindowStart,
      client,
    }) =>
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
          data: { coverageState: 'BACKFILLED' },
        });
      }),

    earliestEpisodeOccurredAt: ({ workspaceId, connectionId }) =>
      runWithWorkspace(workspaceId, async () => {
        const episode = await prisma.episode.findFirst({
          where: { workspaceId, connectionId },
          orderBy: { occurredAt: 'asc' },
          select: { occurredAt: true },
        });
        return episode?.occurredAt ?? null;
      }),
  };
}

// The connector-activation keystone. Brain ConnectorType.key -> the external provider. EVERY connector,
// INCLUDING Gmail and Google Calendar, routes through this map into resolveLiveConnector (the single
// provider -> wired-connector dispatch, shared with the health pass). There is no special-case Google
// path: a prior gmail-hardcoded fall-through made google_calendar connections read Gmail (advancing to
// Gmail's historyId, ingesting 0 calendar events). Keeping ONE dispatch path for all connectors makes
// that class of mis-dispatch structurally impossible.
type LiveProvider =
  | "GMAIL"
  | "GOOGLE_CALENDAR"
  | "GRANOLA"
  | "SLACK"
  | "NOTION"
  | "CALENDLY"
  | "LINEAR"
  | "GITHUB"
  | "INTERCOM"
  | "QUICKBOOKS_ONLINE"
  | "JIRA"
  | "STRIPE"
  | "ATTIO"
  | "HUBSPOT"
  | "ZOOM"
  | "MICROSOFT_365"
  | "DISCORD"
  | "PAPERCLIP";

const PROVIDER_BY_CONNECTOR_KEY: Record<string, LiveProvider> = {
  gmail: "GMAIL",
  google_calendar: "GOOGLE_CALENDAR",
  granola: "GRANOLA",
  slack: "SLACK",
  notion: "NOTION",
  calendly: "CALENDLY",
  linear: "LINEAR",
  github: "GITHUB",
  intercom: "INTERCOM",
  quickbooks_online: "QUICKBOOKS_ONLINE",
  jira: "JIRA",
  stripe: "STRIPE",
  attio: "ATTIO",
  hubspot: "HUBSPOT",
  zoom: "ZOOM",
  microsoft_365: "MICROSOFT_365",
  discord: "DISCORD",
  paperclip: "PAPERCLIP",
};

// Resolve the workspace's READY ProviderAccount for a connector-platform provider. The provider is
// 1:1 with the connector here (GRANOLA / SLACK / NOTION / CALENDLY / LINEAR / GITHUB), so provider + status is sufficient scope.
async function resolveProviderAccountId(
  prisma: PrismaClient,
  workspaceId: string,
  provider: LiveProvider,
): Promise<AppResult<string>> {
  const account = await runWithWorkspace(workspaceId, () =>
    prisma.providerAccount.findFirst({
      where: { workspaceId, provider, status: 'READY' },
      select: { id: true },
      orderBy: { createdAt: 'desc' },
    }),
  );
  if (!account) {
    return err({
      code: 'SYNC_NO_READY_PROVIDER_ACCOUNT',
      message: `no READY ${provider} account for workspace ${workspaceId}`,
      statusHint: 412,
    });
  }
  return ok(account.id);
}

// Build the live windowed read + M1 sinks for a connection. Returns the effect bundle the core
// consumes. For Gmail the synthesizer is the Ollama-backed raw->derived summarizer. Granola, Slack,
// and Notion also receive the local text summarizer. GitHub stays on its connector-owned reduced
// signal reducer so issue and PR titles, bodies, comments, reviews, and diffs never feed durable
// output.
export async function buildLiveSyncEffects(args: {
  prisma: PrismaClient;
  workspaceId: string;
  connectionId: string;
  onWarn?: (message: string) => void;
}): Promise<
  AppResult<{
    read: WindowedRead;
    sinks: ReturnType<typeof buildBrainSinks>;
  }>
> {
  const { prisma, workspaceId, connectionId } = args;
  const onWarn = args.onWarn ?? (() => {});
  const sinks = buildBrainSinks({ prisma, workspaceId, connectionId });

  // Resolve the connection's connector type to decide which provider + factory to wire.
  const connection = await runWithWorkspace(workspaceId, () =>
    prisma.connection.findFirst({
      where: { id: connectionId, workspaceId },
      select: { status: true, connectorType: { select: { key: true } } },
    }),
  );
  if (!connection) {
    return err({
      code: "SYNC_CONNECTION_NOT_FOUND",
      message: `connection ${connectionId} not found for workspace ${workspaceId}`,
      statusHint: 404,
    });
  }
  if (connection.status !== "READY") {
    return err({
      code: "SYNC_CONNECTION_NOT_READY",
      message: `connection ${connectionId} is ${connection.status}; sync skipped`,
      statusHint: 412,
    });
  }
  const connectorKey = connection?.connectorType.key;

  // THE single connector-activation path for EVERY connector (gmail / google_calendar included). The
  // provider -> wired-connector dispatch lives in resolveLiveConnector (shared with the health pass).
  const mappedProvider = connectorKey ? PROVIDER_BY_CONNECTOR_KEY[connectorKey] : undefined;
  if (mappedProvider) {
    const accountId = await resolveProviderAccountId(prisma, workspaceId, mappedProvider);
    if (!accountId.ok) return accountId;
    // The host-injected raw->derived summarizer per connector, so read() returns derived CONTENT, not a
    // body-free placeholder. resolveLiveConnector adapts each to its connector's own synthesize shape:
    //   - GMAIL: the gmail raw->derived summarizer (gmailSynthesize).
    //   - CALENDLY: a structured event+invitee synthesizer (calendlySynthesize).
    //   - NO host synthesizer (GOOGLE_CALENDAR + the reduced-signal connectors GITHUB /
    //     QUICKBOOKS_ONLINE / STRIPE / HUBSPOT): they derive from a reduced / structured signal via
    //     their connector-owned default (calendar still emits rawChunks, the retrieval substrate; the
    //     reduced-signal ones take { deal } / titles, not { text }, so a raw-feeding textSynthesize
    //     would be wrong).
    //   - everyone else (GRANOLA, SLACK, NOTION, LINEAR, INTERCOM, JIRA, ZOOM, ATTIO, MICROSOFT_365,
    //     DISCORD): the generic { text } raw->derived summarizer (textSynthesize).
    const NO_HOST_SYNTHESIZER: ReadonlySet<LiveProvider> = new Set([
      "GOOGLE_CALENDAR",
      "GITHUB",
      "QUICKBOOKS_ONLINE",
      "STRIPE",
      "HUBSPOT",
    ]);
    const synthesizers =
      mappedProvider === "GMAIL"
        ? {
            gmailSynthesize: makeOllamaGmailSynthesize({
              workspaceId,
              dispatch: liveDispatch,
            }),
          }
        : mappedProvider === "CALENDLY"
          ? {
              calendlySynthesize: makeOllamaCalendlySynthesize({
                workspaceId,
                dispatch: liveDispatch,
              }),
            }
          : NO_HOST_SYNTHESIZER.has(mappedProvider)
            ? {}
            : {
                textSynthesize: makeOllamaTextSynthesize({
                  workspaceId,
                  dispatch: liveDispatch,
                }),
              };
    const resolved = await resolveLiveConnector({
      workspaceId,
      providerAccountId: accountId.data,
      provider: mappedProvider,
      synthesizers,
    });
    if (!resolved.ok) return resolved;
    const { connector, readKind } = resolved.data;

    // MULTI-KIND READ. A connector that advertises MORE THAN ONE read kind (Microsoft 365:
    // email.thread / calendar.event / document / chat.thread) must ingest EVERY advertised surface
    // each pass, not just the single primary readKind resolveLiveConnector returns. We drive off
    // connector.capabilities().reads (the authoritative per-connector surface list).
    //
    // CURSOR DESIGN (composite per-kind cursor): the connection holds ONE opaque cursor string
    // (window.sinceCursor in, ReadResult.nextCursor out, persisted as SyncCursor.historyId). Each
    // surface has its OWN provider watermark, so we PACK a per-kind watermark map into that single
    // string via encode/decodeCompositeCursor (a versioned JSON envelope). Inbound: decode the
    // composite and hand each kind its own sub-cursor as that kind's window.sinceCursor (a single-kind
    // legacy cursor decodes to null, so the first multi-kind pass simply runs every kind unbounded
    // by sinceCursor, seeding the composite on the way out). Outbound: collect each kind's returned
    // nextCursor; a kind that returns no cursor KEEPS its prior watermark (no surface is reset); emit
    // the re-encoded composite as the single nextCursor. The composite is a plain string, so it
    // round-trips through parseSyncCursor / Connection.syncCursor without losing any surface. Records
    // are concatenated; per-record EpisodeKind already derives from each LakeRecord.kind downstream,
    // so the sinks need no change. cursorReset is OR-ed (any surface reset reconciles the whole pass).
    const reads = connector.capabilities().reads;
    if (reads.length > 1) {
      const read: WindowedRead = async (
        window: ReadWindow,
      ): Promise<AppResult<ReadResult>> => {
        const priorByKind = decodeCompositeCursor(window.sinceCursor) ?? {};
        const nextByKind: Record<string, string> = { ...priorByKind };
        const records: LakeRecord[] = [];
        let cursorReset = false;
        let successes = 0;
        let firstError: AppResult<never> | undefined;
        for (const kind of reads) {
          // Each kind gets its OWN sub-cursor as its window.sinceCursor; the date bounds / limit are
          // shared from the orchestrator window. A kind with no prior sub-cursor omits sinceCursor.
          const priorSub = priorByKind[kind];
          const kindWindow: ReadWindow = {
            ...window,
            ...(priorSub !== undefined ? { sinceCursor: priorSub } : { sinceCursor: undefined }),
          };
          if (kindWindow.sinceCursor === undefined) delete kindWindow.sinceCursor;
          const result = await connector.read({
            kind,
            workspaceId,
            providerAccountId: accountId.data,
            window: kindWindow,
          } as ReadQuery);
          if (!result.ok) {
            firstError ??= result;
            onWarn(
              `sync skipped ${resolved.data.connectorId} ${kind}: ${result.error.code}`,
            );
            continue;
          }
          successes += 1;
          records.push(...result.data.records);
          // A kind returning a fresh watermark advances ONLY its own slot; a kind returning none
          // keeps its prior watermark (already copied into nextByKind), so no surface is skipped.
          if (result.data.nextCursor !== undefined) nextByKind[kind] = result.data.nextCursor;
          if (result.data.cursorReset === true) cursorReset = true;
        }
        if (successes === 0 && firstError) return firstError;
        return ok({
          records,
          nextCursor: encodeCompositeCursor(nextByKind),
          ...(cursorReset ? { cursorReset: true } : {}),
        });
      };
      return ok({ read, sinks });
    }

    // SINGLE-KIND READ (the 15 single-kind connectors): EXACT prior behavior, unchanged.
    const read: WindowedRead = (window: ReadWindow): Promise<AppResult<ReadResult>> =>
      connector.read({
        kind: readKind,
        workspaceId,
        providerAccountId: accountId.data,
        window,
      } as ReadQuery);
    return ok({ read, sinks });
  }

  // No recognized connector for this connection's key. Every supported connector (gmail / calendar
  // included) is in PROVIDER_BY_CONNECTOR_KEY, so an unmapped key is a wiring gap: fail closed rather
  // than silently mis-sync (the prior gmail-hardcoded fall-through is exactly what this replaces).
  return err({
    code: 'SYNC_UNMAPPED_CONNECTOR',
    message: `no live connector wired for connectorType key ${JSON.stringify(connectorKey)}`,
    statusHint: 412,
  });
}

// Re-export the cursor type for live callers.
export type { SyncCursor };
