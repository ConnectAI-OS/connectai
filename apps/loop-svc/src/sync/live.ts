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
import {
  buildServerConnectors,
  resolveLiveConnector,
  type GmailSynthesize,
} from "@connectai/connections";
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

// Resolve the READY Gmail ProviderAccount for a brain Connection's workspace. M3 resolves the
// account the same way the dev CLI does: the workspace's READY GMAIL_MAILBOX account. (Calendar
// parity is M6; syncConnection stays connector-agnostic so adding it is additive.)
async function resolveGmailProviderAccount(
  prisma: PrismaClient,
  workspaceId: string,
): Promise<AppResult<{ id: string }>> {
  const account = await runWithWorkspace(workspaceId, () =>
    prisma.providerAccount.findFirst({
      where: { workspaceId, provider: 'GMAIL', kind: 'GMAIL_MAILBOX', status: 'READY' },
      select: { id: true },
      orderBy: { createdAt: 'desc' },
    }),
  );
  if (!account) {
    return err({
      code: 'SYNC_NO_READY_GMAIL_ACCOUNT',
      message: `no READY Gmail account for workspace ${workspaceId}`,
      statusHint: 412,
    });
  }
  return ok(account);
}

// The connector-activation keystone. Brain ConnectorType.key -> the external provider for the
// connector-platform connectors (Granola / Slack / Notion / Calendly / Linear / GitHub). Gmail / Calendar are
// intentionally NOT here: they keep the existing Google path below unchanged. The provider -> wired-connector
// dispatch itself lives in resolveLiveConnector (shared with the health pass), so this map is just the
// brain-key -> provider lookup.
type ConnectorPlatformProvider =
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
  | "DISCORD";

const NEW_CONNECTOR_PROVIDER_BY_KEY: Record<string, ConnectorPlatformProvider> = {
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
};

// Resolve the workspace's READY ProviderAccount for a connector-platform provider. The provider is
// 1:1 with the connector here (GRANOLA / SLACK / NOTION / CALENDLY / LINEAR / GITHUB), so provider + status is sufficient scope.
async function resolveProviderAccountId(
  prisma: PrismaClient,
  workspaceId: string,
  provider: ConnectorPlatformProvider,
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
}): Promise<
  AppResult<{
    read: WindowedRead;
    sinks: ReturnType<typeof buildBrainSinks>;
  }>
> {
  const { prisma, workspaceId, connectionId } = args;
  const sinks = buildBrainSinks({ prisma, workspaceId, connectionId });

  // Resolve the connection's connector type to decide which provider + factory to wire.
  const connection = await runWithWorkspace(workspaceId, () =>
    prisma.connection.findFirst({
      where: { id: connectionId, workspaceId },
      select: { connectorType: { select: { key: true } } },
    }),
  );
  const connectorKey = connection?.connectorType.key;

  // Connector-platform connectors (Granola / Slack / Notion / Linear): the generic activation path. The
  // provider -> wired-connector dispatch is shared with the health pass via resolveLiveConnector.
  const newProvider = connectorKey ? NEW_CONNECTOR_PROVIDER_BY_KEY[connectorKey] : undefined;
  if (newProvider) {
    const accountId = await resolveProviderAccountId(prisma, workspaceId, newProvider);
    if (!accountId.ok) return accountId;
    // The local-model raw->derived summarizer (same chokepoint as Gmail), injected into the connector
    // so read() returns real derived CONTENT, not the body-free default placeholder. Three intents:
    //   - CALENDLY: a structured event+invitee synthesizer (calendlySynthesize).
    //   - reduced-signal connectors (GITHUB, QUICKBOOKS_ONLINE, STRIPE, HUBSPOT): NO injected
    //     synthesizer. Their read() never feeds a raw body to a synthesizer; they derive from a
    //     reduced signal (titles / structured deal fields) via their connector-owned default. Passing
    //     them a raw-feeding textSynthesize would be wrong (HubSpot's synthesize takes { deal }, not
    //     { text }, and GitHub ignores the injection entirely), so we deliberately omit it to match
    //     each connector's per-connector intent.
    //   - everyone else (GRANOLA, SLACK, NOTION, LINEAR, INTERCOM, JIRA, ZOOM, ATTIO, MICROSOFT_365,
    //     DISCORD): the generic { text } raw->derived summarizer (textSynthesize). resolveLiveConnector
    //     adapts it to each connector's own synthesize shape.
    const REDUCED_SIGNAL_PROVIDERS: ReadonlySet<ConnectorPlatformProvider> = new Set([
      "GITHUB",
      "QUICKBOOKS_ONLINE",
      "STRIPE",
      "HUBSPOT",
    ]);
    const synthesizers =
      newProvider === "CALENDLY"
        ? {
            calendlySynthesize: makeOllamaCalendlySynthesize({
              workspaceId,
              dispatch: liveDispatch,
            }),
          }
        : REDUCED_SIGNAL_PROVIDERS.has(newProvider)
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
      provider: newProvider,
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
          if (!result.ok) return result;
          records.push(...result.data.records);
          // A kind returning a fresh watermark advances ONLY its own slot; a kind returning none
          // keeps its prior watermark (already copied into nextByKind), so no surface is skipped.
          if (result.data.nextCursor !== undefined) nextByKind[kind] = result.data.nextCursor;
          if (result.data.cursorReset === true) cursorReset = true;
        }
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

  // Gmail / Google Calendar (the shared Google path). Both connections authenticate against the
  // workspace's READY Google account (one OAuth grants both gmail + calendar scopes), but they read
  // DIFFERENT surfaces. The connector is chosen by the connection's key below. BUGFIX: this path
  // previously ALWAYS wired gmail.read(email.thread), so a `google_calendar` connection re-read Gmail,
  // advanced to Gmail's historyId, and never emitted a CALENDAR_EVENT (calendars ingested 0 events).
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
    connectorKey === 'google_calendar'
      ? built.data.calendar.read({
          kind: 'calendar.event',
          workspaceId,
          providerAccountId: account.data.id,
          window,
        } as ReadQuery)
      : built.data.gmail.read({
          kind: 'email.thread',
          workspaceId,
          providerAccountId: account.data.id,
          window,
        } as ReadQuery);

  return ok({ read, sinks });
}

// Re-export the cursor type for live callers.
export type { SyncCursor };
