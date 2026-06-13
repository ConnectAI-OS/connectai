// Connections controller (M5a). GET /connections -> listConnections.
//
// workspaceId is bound from the verified session (the auth hook stashed it on
// the ApiRequest AND set the ALS tenant context, SR-1), NEVER from input. The
// query carries no fields. The handler reads the workspace's ProviderConnection
// rows and maps them to the minimal, privacy-safe { provider, status } shape.
//
// TENANCY (SR-2 default-deny): the @connectai/database $extends backstop REJECTS a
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

import type { PrismaClient } from '@connectai/database';
import type { ApiRequest, ApiResponse } from '../transport/types.js';
import type {
  GetConnectionsSchema,
  DeleteConnectionSchema,
  PostConnectGranolaSchema,
  PostConnectGitHubSchema,
  PostConnectDiscordSchema,
  PostConnectSovereignGoogleSchema,
  PostConnectSovereignMicrosoftSchema,
  PostSovereignMicrosoftUsersSchema,
  PostSovereignGooglePreflightSchema,
  PostSovereignMicrosoftPreflightSchema,
  PostConnectWithTokenSchema,
} from "../openapi/registry.js";
import { disconnectProvider } from "../application/services/connections/disconnect.js";
import { connectGranolaWithKey } from "../application/services/connections/connect-granola.js";
import { connectGitHubInstallation } from "../application/services/connections/connect-github.js";
import { connectDiscordWithBotToken } from "../application/services/connections/connect-discord.js";
import {
  connectSovereignGoogle,
  connectSovereignMicrosoft,
  enumerateSovereignMicrosoftUsers,
} from "../application/services/connections/connect-sovereign.js";
import {
  preflightSovereignGoogle,
  preflightSovereignMicrosoft,
} from "../application/services/connections/connect-preflight.js";
import { connectProviderWithCredentials } from "../application/services/connections/connect-with-token.js";
import { enqueueColdStartSync } from "../application/services/connections/enqueue-cold-start-sync.js";
import { isDemoConnectMockEnabled } from "../application/services/connections/demo-connect-mock.js";
import { freshnessVerdict } from "../application/services/connections/freshness-verdict.js";
import { evaluateConnectionCreateLicense } from "../application/services/license/license-gate.js";

// CON-34 PR2: the self-host license WRITE gate for connection-create. Dormant in
// cloud (returns allowed). In selfhost mode it blocks NEW connections when the license
// is degraded / unlicensed / frozen, or over the connector limit. Reads are never
// gated; this is only called from the mutating connect handlers below.
async function assertLicenseAllowsConnect(
  prisma: PrismaClient,
): Promise<{ code: string; message: string; statusHint: number } | null> {
  const decision = await evaluateConnectionCreateLicense(prisma);
  if (decision.allowed) return null;
  return {
    code: "LICENSE_WRITES_BLOCKED",
    message:
      decision.message ??
      "New connections are paused: import a valid self-host license. Existing data and queries keep working.",
    statusHint: 403,
  };
}

async function enqueueConnectedBrainColdStart(args: {
  workspaceId: string;
  connectionId: string;
  logger?: ApiRequest["logger"];
}): Promise<void> {
  // DEMO-CONNECT MODE (CON-91): the demo corpus is already seeded, so a freshly "connected" demo source
  // needs no cold-start ingest. Skip the enqueue entirely when the env flag is set (inert otherwise). The
  // one-time security warning from isDemoConnectMockEnabled already flags that demo mode is active.
  if (isDemoConnectMockEnabled()) {
    return;
  }
  const enqueued = await enqueueColdStartSync({
    workspaceId: args.workspaceId,
    connectionId: args.connectionId,
    logger: args.logger,
  });
  if (!enqueued.ok) {
    args.logger?.error(
      {
        connectionId: args.connectionId,
        code: enqueued.error.code,
        message: enqueued.error.message,
      },
      "connection cold-start enqueue failed",
    );
  }
}

export function createConnectionsController(prisma: PrismaClient) {
  return {
    async list(req: ApiRequest<GetConnectionsSchema>): Promise<ApiResponse<GetConnectionsSchema>> {
      // The where scopes to the session's workspace (SR-1 + SR-2 default-deny).
      // The select is the privacy chokepoint: provider + status only, NEVER
      // accountLabel / accountUrl / credentialId / metadata (any of which could
      // leak the mailbox).
      const rows = await prisma.providerConnection.findMany({
        where: { workspaceId: req.workspaceId },
        select: { provider: true, status: true },
        orderBy: { provider: 'asc' },
      });

      // M5b: deepen with lastSyncedAt + freshness. The OAuth-side
      // ProviderConnection (provider + status) is joined to the brain-side
      // Connection (lastSyncAt lives there, on the connectorType key) on
      // (workspace, provider). This is the same model split loadFreshness
      // (services/query/freshness.ts) reads, so the freshness stamp on /query
      // and the per-source pill on /connections agree (REQ-S4, useFreshness).
      // Still NON-PII: only a timestamp + a coarse verdict cross to the SPA.
      const brainConnections = await prisma.connection.findMany({
        where: { workspaceId: req.workspaceId },
        select: {
          lastSyncAt: true,
          connectorType: { select: { key: true } },
        },
      });

      // Fix 2 (honest freshness): retrievability per connected provider, as COUNTS (not a boolean), so
      // a source where MOST episodes are unsearchable reads 'degraded'. Episode.provider is the
      // breadcrumb provider and equals the OAuth ExternalProvider enum (GMAIL / GOOGLE_CALENDAR /
      // NOTION / ...), so it keys directly off `r.provider`. `episodeCount` = episodes ingested;
      // `retrievableEpisodeCount` = episodes with at least one durable Chunk (searchable). The boolean
      // "has any chunk" version missed the real incident (AsterOps had 4 of 110 chunked because embeds
      // failed). Two cheap workspace-scoped counts per CONNECTED provider (SR-2); they never select a
      // body / address. Done as `count` (not groupBy) for simple, stable typing.
      const retrievabilityOf = new Map(
        await Promise.all(
          rows.map(async (r) => {
            const [episodeCount, retrievableEpisodeCount] = await Promise.all([
              prisma.episode.count({ where: { workspaceId: req.workspaceId, provider: r.provider } }),
              prisma.episode.count({
                where: { workspaceId: req.workspaceId, provider: r.provider, chunks: { some: {} } },
              }),
            ]);
            return [r.provider, { episodeCount, retrievableEpisodeCount }] as const;
          }),
        ),
      );

      // Map an OAuth provider enum to the brain connector key substring. FIX-5:
      // an EXPLICIT map keyed by the ExternalProvider enum (mirrors the SPA's
      // SLUG_BY_PROVIDER). The seeds use connectorType.key "gmail" and
      // "google_calendar"; we match case-insensitively on a substring. A provider
      // with NO entry returns null (fail-closed): a new source must be mapped
      // here deliberately rather than silently bucketing as Calendar.
      const KEY_SUBSTRING_BY_PROVIDER: Record<string, string> = {
        GMAIL: "gmail",
        GOOGLE_CALENDAR: "calendar",
        GRANOLA: "granola",
        SLACK: "slack",
        NOTION: "notion",
        CALENDLY: "calendly",
        LINEAR: "linear",
        GITHUB: "github",
        INTERCOM: "intercom",
        QUICKBOOKS_ONLINE: "quickbooks_online",
        JIRA: "jira",
        ZOOM: "zoom",
        STRIPE: "stripe",
        ATTIO: "attio",
        HUBSPOT: "hubspot",
        DISCORD: "discord",
        MICROSOFT_365: "microsoft_365",
      };
      const lastSyncByProvider = (provider: string): Date | null => {
        const want = KEY_SUBSTRING_BY_PROVIDER[provider];
        if (!want) return null; // fail-closed: unmapped provider -> pending
        let latest: Date | null = null;
        for (const c of brainConnections) {
          const key = c.connectorType.key.toLowerCase();
          if (!key.includes(want)) continue;
          if (c.lastSyncAt && (!latest || c.lastSyncAt > latest)) {
            latest = c.lastSyncAt;
          }
        }
        return latest;
      };

      return {
        ok: true,
        data: {
          connections: rows.map((r) => {
            const lastSyncedAt = lastSyncByProvider(r.provider);
            return {
              provider: r.provider,
              status: r.status,
              lastSyncedAt: lastSyncedAt ? lastSyncedAt.toISOString() : null,
              // Fix 2: the verdict now reflects RETRIEVABILITY, so a synced-but-mostly-unsearchable
              // source (episodes ingested, few/none embedded) reads 'degraded' instead of a misleading
              // 'fresh'.
              freshness: freshnessVerdict({
                status: r.status,
                lastSyncedAt,
                episodeCount: retrievabilityOf.get(r.provider)?.episodeCount ?? 0,
                retrievableEpisodeCount: retrievabilityOf.get(r.provider)?.retrievableEpisodeCount ?? 0,
              }),
            };
          }),
        },
      };
    },

    // DELETE /connections/:provider (M8-3). Disconnects the source: flips status
    // to NOT_CONNECTED, drops the vault credential (mandatory), best-effort
    // revokes the Google token, keeps the derived brain (default). Session-scoped
    // (req.workspaceId is the session-bound tenant, SR-1, never input): a
    // workspace cannot disconnect another's connection (the service finds nothing
    // in scope and returns CONNECTION_NOT_FOUND -> a 404 envelope).
    async disconnect(
      req: ApiRequest<DeleteConnectionSchema>,
    ): Promise<ApiResponse<DeleteConnectionSchema>> {
      const result = await disconnectProvider(prisma, {
        workspaceId: req.workspaceId,
        provider: req.params.provider,
        // AppLogger exposes only `error`; a soft warning (best-effort revoke
        // failure, or a credential-drop failure) is logged through it. The
        // service builds only non-sensitive strings: a Credential ROW id + a
        // generic "vault secret drop failed" message, never the cred_<id> vault
        // key name nor the raw vault cause.message (FIX-2).
        onWarn: (m) => req.logger?.error({ provider: req.params.provider }, m),
      });
      if (!result.ok) {
        return {
          ok: false,
          error: {
            code: result.error.code,
            message: result.error.message,
            statusHint: result.error.statusHint,
          },
        };
      }
      return { ok: true, data: result.data };
    },

    // POST /connections/granola: paste-key onboarding for the Granola connector.
    // Validates the grn_ key (live ping), vaults it, and creates the READY
    // connection + brain Connection. workspaceId is session-bound (req.workspaceId,
    // SR-1), never from the body; the key is request-only and never echoed back.
    async connectGranola(
      req: ApiRequest<PostConnectGranolaSchema>,
    ): Promise<ApiResponse<PostConnectGranolaSchema>> {
      const blocked = await assertLicenseAllowsConnect(prisma);
      if (blocked) return { ok: false, error: blocked };
      const result = await connectGranolaWithKey(prisma, {
        workspaceId: req.workspaceId,
        apiKey: req.body.apiKey,
      });
      if (!result.ok) {
        return {
          ok: false,
          error: {
            code: result.error.code,
            message: result.error.message,
            statusHint: result.error.statusHint,
          },
        };
      }
      await enqueueConnectedBrainColdStart({
        workspaceId: req.workspaceId,
        connectionId: result.data.brainConnectionId,
        logger: req.logger,
      });
      return { ok: true, data: result.data };
    },

    // POST /connections/github: GitHub App installation onboarding.
    // Validates the installation id using the platform App secret, vaults only
    // the installation id, and creates the READY connection + brain Connection.
    async connectGitHub(
      req: ApiRequest<PostConnectGitHubSchema>,
    ): Promise<ApiResponse<PostConnectGitHubSchema>> {
      const blocked = await assertLicenseAllowsConnect(prisma);
      if (blocked) return { ok: false, error: blocked };
      const result = await connectGitHubInstallation(prisma, {
        workspaceId: req.workspaceId,
        installationId: req.body.installationId,
      });
      if (!result.ok) {
        return {
          ok: false,
          error: {
            code: result.error.code,
            message: result.error.message,
            statusHint: result.error.statusHint,
          },
        };
      }
      await enqueueConnectedBrainColdStart({
        workspaceId: req.workspaceId,
        connectionId: result.data.brainConnectionId,
        logger: req.logger,
      });
      return { ok: true, data: result.data };
    },

    // POST /connections/discord: bot-token onboarding for the Discord connector.
    // Validates the bot token (live /users/@me ping), vaults it (+ optional
    // guild/channel allowlist), and creates the READY connection + brain
    // Connection. workspaceId is session-bound (req.workspaceId, SR-1), never from
    // the body; the token is request-only and never echoed back.
    async connectDiscord(
      req: ApiRequest<PostConnectDiscordSchema>,
    ): Promise<ApiResponse<PostConnectDiscordSchema>> {
      const blocked = await assertLicenseAllowsConnect(prisma);
      if (blocked) return { ok: false, error: blocked };
      const result = await connectDiscordWithBotToken(prisma, {
        workspaceId: req.workspaceId,
        botToken: req.body.botToken,
        ...(req.body.guildIds ? { guildIds: req.body.guildIds } : {}),
        ...(req.body.channelIds ? { channelIds: req.body.channelIds } : {}),
      });
      if (!result.ok) {
        return {
          ok: false,
          error: {
            code: result.error.code,
            message: result.error.message,
            statusHint: result.error.statusHint,
          },
        };
      }
      await enqueueConnectedBrainColdStart({
        workspaceId: req.workspaceId,
        connectionId: result.data.brainConnectionId,
        logger: req.logger,
      });
      return { ok: true, data: result.data };
    },

    // POST /connections/sovereign/google (CON-32, Option E): connect Google Workspace via an
    // uploaded service-account key + domain-wide delegation. Validates the key LIVE (mint an
    // impersonated token + one read) before vaulting it, then creates one account per selected
    // mailbox across Gmail + Calendar. workspaceId is session-bound (SR-1); the SA key is
    // request-only (vault only), never echoed back. Cold-starts every provisioned brain Connection.
    async connectSovereignGoogle(
      req: ApiRequest<PostConnectSovereignGoogleSchema>,
    ): Promise<ApiResponse<PostConnectSovereignGoogleSchema>> {
      const result = await connectSovereignGoogle(prisma, {
        workspaceId: req.workspaceId,
        serviceAccountKey: req.body.serviceAccountKey,
        subjects: req.body.subjects,
        ...(req.body.scopes ? { scopes: req.body.scopes } : {}),
        logger: req.logger,
      });
      if (!result.ok) {
        return {
          ok: false,
          error: {
            code: result.error.code,
            message: result.error.message,
            statusHint: result.error.statusHint,
          },
        };
      }
      for (const connectionId of result.data.brainConnectionIds) {
        await enqueueConnectedBrainColdStart({
          workspaceId: req.workspaceId,
          connectionId,
          logger: req.logger,
        });
      }
      return { ok: true, data: result.data };
    },

    // POST /connections/sovereign/microsoft (CON-32, Option E): connect Microsoft 365 via a tenant
    // app registration + admin consent. Validates the credential LIVE (mint an app-only token + one
    // Graph read) before vaulting it, then creates one account per selected user. The client secret
    // is request-only (vault only), never echoed back.
    async connectSovereignMicrosoft(
      req: ApiRequest<PostConnectSovereignMicrosoftSchema>,
    ): Promise<ApiResponse<PostConnectSovereignMicrosoftSchema>> {
      const result = await connectSovereignMicrosoft(prisma, {
        workspaceId: req.workspaceId,
        tenantId: req.body.tenantId,
        clientId: req.body.clientId,
        clientSecret: req.body.clientSecret,
        userIds: req.body.userIds,
        logger: req.logger,
      });
      if (!result.ok) {
        return {
          ok: false,
          error: {
            code: result.error.code,
            message: result.error.message,
            statusHint: result.error.statusHint,
          },
        };
      }
      for (const connectionId of result.data.brainConnectionIds) {
        await enqueueConnectedBrainColdStart({
          workspaceId: req.workspaceId,
          connectionId,
          logger: req.logger,
        });
      }
      return { ok: true, data: result.data };
    },

    // POST /connections/sovereign/microsoft/users (CON-32): enumerate the tenant's users so the
    // console can present the selection step BEFORE committing the connect. Mints an app-only token
    // from the supplied tenant credential and lists Graph /users. No write happens here; the
    // credential is request-only and never persisted on this path.
    async listSovereignMicrosoftUsers(
      req: ApiRequest<PostSovereignMicrosoftUsersSchema>,
    ): Promise<ApiResponse<PostSovereignMicrosoftUsersSchema>> {
      const result = await enumerateSovereignMicrosoftUsers({
        tenantId: req.body.tenantId,
        clientId: req.body.clientId,
        clientSecret: req.body.clientSecret,
        ...(req.body.limit ? { limit: req.body.limit } : {}),
      });
      if (!result.ok) {
        return {
          ok: false,
          error: {
            code: result.error.code,
            message: result.error.message,
            statusHint: result.error.statusHint,
          },
        };
      }
      return { ok: true, data: { users: result.data } };
    },

    // POST /connections/sovereign/google/preflight (CON-73): self-test a Google Workspace sovereign
    // credential WITHOUT writing. Mints a per-scope impersonated token + a minimal Gmail/Calendar read
    // for the supplied mailbox, returning a per-capability pass/fail report with actionable, scope-
    // specific remediation. A failed self-test is a 200 with `data.ok:false` (a misconfiguration is a
    // successful diagnostic); only a malformed key / missing subject is a 400. The SA key is request-
    // only, never persisted on this path, never echoed. Reads are diagnostic, so no license gate.
    async preflightSovereignGoogle(
      req: ApiRequest<PostSovereignGooglePreflightSchema>,
    ): Promise<ApiResponse<PostSovereignGooglePreflightSchema>> {
      const result = await preflightSovereignGoogle({
        serviceAccountKey: req.body.serviceAccountKey,
        subject: req.body.subject,
        ...(req.body.scopes ? { scopes: req.body.scopes } : {}),
      });
      if (!result.ok) {
        return {
          ok: false,
          error: {
            code: result.error.code,
            message: result.error.message,
            statusHint: result.error.statusHint,
          },
        };
      }
      return { ok: true, data: result.data };
    },

    // POST /connections/sovereign/microsoft/preflight (CON-73): self-test a Microsoft 365 sovereign
    // credential WITHOUT writing. Mints an app-only token + a minimal mailbox (Mail.Read) and calendar
    // (Calendars.Read) read for the supplied user, returning a per-permission pass/fail report. Reading
    // a mailbox/calendar is what proves those application permissions; /users (the enumerate endpoint)
    // does not. A failed self-test is a 200 with `data.ok:false`; missing tenant fields / user is a 400.
    async preflightSovereignMicrosoft(
      req: ApiRequest<PostSovereignMicrosoftPreflightSchema>,
    ): Promise<ApiResponse<PostSovereignMicrosoftPreflightSchema>> {
      const result = await preflightSovereignMicrosoft({
        tenantId: req.body.tenantId,
        clientId: req.body.clientId,
        clientSecret: req.body.clientSecret,
        userId: req.body.userId,
      });
      if (!result.ok) {
        return {
          ok: false,
          error: {
            code: result.error.code,
            message: result.error.message,
            statusHint: result.error.statusHint,
          },
        };
      }
      return { ok: true, data: result.data };
    },

    // POST /connections/token: generalized BYO-token onboarding (CON-31, CON-42).
    // Validates the pasted credential live, vaults it, and creates the READY
    // connection + brain Connection for the selected provider. workspaceId is
    // session-bound (req.workspaceId, SR-1), never from the body; the credential is
    // request-only and never echoed back. Single-token providers send `token`;
    // multi-field providers (Jira, Zoom) send `credentials`. Both fold into one
    // credential map so the helper handles every provider uniformly.
    async connectWithToken(
      req: ApiRequest<PostConnectWithTokenSchema>,
    ): Promise<ApiResponse<PostConnectWithTokenSchema>> {
      const credentials: Record<string, string> = {
        ...(req.body.credentials ?? {}),
        ...(req.body.token !== undefined ? { token: req.body.token } : {}),
      };
      const result = await connectProviderWithCredentials(prisma, {
        workspaceId: req.workspaceId,
        provider: req.body.provider,
        credentials,
      });
      if (!result.ok) {
        return {
          ok: false,
          error: {
            code: result.error.code,
            message: result.error.message,
            statusHint: result.error.statusHint,
          },
        };
      }
      await enqueueConnectedBrainColdStart({
        workspaceId: req.workspaceId,
        connectionId: result.data.brainConnectionId,
        logger: req.logger,
      });
      return { ok: true, data: result.data };
    },
  };
}
