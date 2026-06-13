// Connection health pass (M6, TASK-10, REQ-S1/S2/W3). The scheduled token-refresh
// probe that flips a broken connection to ACTION_REQUIRED so every answer drawing
// on it degrades honestly (flagged stale, never presented as current).
//
// M8-2 RECOVERY DECISION (reconnect-only, the safer path; M8 doc M8-2 option b):
// the health pass is DETECT-ONLY. It does not attempt to auto-heal an
// ACTION_REQUIRED connection by probing a non-READY ProviderAccount, because a
// probe-build that tolerates a non-READY account risks masking a genuinely
// revoked grant as healthy (the failure mode the milestone forbids). Recovery is
// the explicit RECONNECT (re-OAuth) path: a successful callback re-points the
// credential and flips ProviderConnection + ProviderAccount + the brain
// Connection back to READY in one place (oauth/[provider]/callback.ts), clearing
// the query-time stale flag without waiting for the next pass. The health pass
// stays fail-closed: it never flips a dead credential to READY. (Auto-heal stays
// available as a future, separately-approved change if the product wants it.)
//
// M8-5 BRAIN-CONNECTION KEY (the join the freshness reader depends on): the brain
// Connection's ConnectorType.key is "gmail" / "google_calendar" (UNDERSCORE for
// calendar), the same key the ingest path (scripts/dev/ingest-calendar.ts) and
// the lean seed (prisma/seed.ts) use. The OAuth connector id is "gmail" /
// "google-calendar" (HYPHEN for calendar). persistHealth MUST resolve the brain
// Connection by the brain key (brainConnectorKeyForProvider), NOT the connector
// id, or the calendar brain Connection never matches and loadFreshness reads a
// divergent status (the M8-5 drift). The two mappings are kept distinct + named.
//
// THE TWO ConnectionStatus ENUMS (the footgun the milestone calls out):
//   - connector-level (@connectai/connectors-core): HEALTHY | ACTION_REQUIRED | ERROR
//     (the live health verdict a connector.healthCheck() returns).
//   - durable DB (@connectai/database): NOT_CONNECTED | PENDING | READY | ACTION_REQUIRED
//     (the lifecycle state on ProviderConnection / ProviderAccount / Connection).
// They share ONLY the `ACTION_REQUIRED` name; the others do not line up. This module
// MAPS one onto the other in ONE place (mapConnectorVerdictToDb, an exhaustive
// switch). It NEVER assigns a connector verdict directly to a DB column. A unit test
// (test/connections/status-mapping.unit.test.ts) pins each verdict's mapping.
//
// THE MAPPING (and why):
//   - HEALTHY         -> READY              (a clean refresh probe; the source is live)
//   - ACTION_REQUIRED -> ACTION_REQUIRED    (a refresh FAILURE: expired/revoked/invalid_grant.
//                                            The canonical re-auth signal; the owner must reconnect)
//   - ERROR           -> keep prior status + set ProviderAccount.lastError
//                        (a TRANSIENT upstream fault, NOT a re-auth signal. Flipping to
//                         ACTION_REQUIRED here would nag the owner for a flaky network blip;
//                         refreshProbeToStatus never returns ERROR for an expired grant, so an
//                         ERROR reaching here is a genuine transient fault, recorded not acted on)
//
// TENANCY: every read/write runs inside runWithWorkspace so the $extends backstop
// sees the context. The pass is workspace-scoped (one workspace per call).
//
// PRIVACY: no body / address is ever read or logged. The refresh probe reads the
// vault refresh token only (never the DB plaintext), the verdict is a state + a
// generic reason string, and lastError holds the connector's generic re-auth reason.
//
// No em dashes (CLAUDE.md).

import { ok, err, type AppResult } from '@connectai/result';
import {
  ConnectionStatus as DbConnectionStatus,
  type ExternalProvider,
  type PrismaClient,
  runWithWorkspace,
} from '@connectai/database';
import { resolveLiveConnector } from '@connectai/connections';
import type {
  Connector,
  ConnectionStatus as ConnectorConnectionStatus,
} from '@connectai/connectors-core';

// The result of mapping a connector verdict to a durable action. `dbStatus` is null
// for the ERROR case (keep the prior status, only record lastError).
export interface StatusMappingResult {
  /** The DB status to write, or null when the verdict is "keep prior status" (ERROR). */
  readonly dbStatus: DbConnectionStatus | null;
  /** A generic, no-PII reason to record in ProviderAccount.lastError, or null to clear it. */
  readonly lastError: string | null;
}

/**
 * THE SINGLE mapping point (exhaustive switch). Never assign a connector verdict to
 * a DB column anywhere else. Returns the durable action for a connector verdict.
 */
export function mapConnectorVerdictToDb(verdict: ConnectorConnectionStatus): StatusMappingResult {
  switch (verdict.state) {
    case 'HEALTHY':
      // Clean refresh: the source is live -> READY, clear any stale lastError.
      return { dbStatus: DbConnectionStatus.READY, lastError: null };
    case 'ACTION_REQUIRED':
      // Refresh failure (expired / revoked / invalid_grant): the canonical re-auth
      // signal. Flip to ACTION_REQUIRED and record the generic reason.
      return {
        dbStatus: DbConnectionStatus.ACTION_REQUIRED,
        lastError: verdict.reason,
      };
    case 'ERROR':
      // A TRANSIENT upstream fault. NOT a re-auth signal: keep the prior status
      // (dbStatus null) and record lastError so the blip is visible without nagging.
      return { dbStatus: null, lastError: verdict.reason };
    default: {
      // Exhaustiveness guard: a new connector verdict must extend the mapping here.
      const _exhaustive: never = verdict;
      return _exhaustive;
    }
  }
}

// One source's health verdict + the action taken, returned to the caller / logged.
export interface SourceHealthVerdict {
  readonly provider: ExternalProvider;
  readonly connectorId: string;
  readonly verdict: ConnectorConnectionStatus['state'];
  readonly dbStatusWritten: DbConnectionStatus | null;
}

export interface HealthPassResult {
  readonly workspaceId: string;
  readonly checked: number;
  readonly verdicts: readonly SourceHealthVerdict[];
}

/**
 * Injectable builder so the health-reconnect integration test can inject a connector whose
 * healthCheck / refreshProbe is forced to fail / succeed (deterministic, no live provider), while
 * production uses resolveLiveConnector (the shared provider -> wired-connector dispatch, the same one
 * the sync loop uses). It returns the wired Connector + its registry id for ANY provider, so the
 * health pass is no longer Gmail/Calendar-only.
 */
export type HealthConnectorsBuilder = (args: {
  workspaceId: string;
  providerAccountId: string;
  provider: ExternalProvider;
}) => Promise<AppResult<{ connectorId: string; connector: Connector }>>;

const defaultBuilder: HealthConnectorsBuilder = async (args) => {
  // Health only probes liveness (healthCheck), never read(), so no synthesizers are injected.
  const resolved = await resolveLiveConnector({
    workspaceId: args.workspaceId,
    providerAccountId: args.providerAccountId,
    provider: args.provider,
  });
  if (!resolved.ok) return resolved;
  return ok({ connectorId: resolved.data.connectorId, connector: resolved.data.connector });
};

/**
 * Run the connection health pass for ONE workspace. For each ProviderConnection in
 * scope, build the connector with a live refreshProbe, call healthCheck(), MAP the
 * verdict to the DB enum in ONE place, and persist the result onto
 * ProviderConnection.status + the matching ProviderAccount.status/lastError + the
 * brain Connection.status + Connection.lastHealthCheckAt, all under runWithWorkspace.
 * Idempotent: running it twice against an unchanged grant writes the same status.
 *
 * `client` and `buildConnectors` are injectable for hermetic tests; production uses
 * the scoped singleton + buildServerConnectors.
 */
export async function runConnectionHealthPass(
  workspaceId: string,
  deps: {
    client: PrismaClient;
    buildConnectors?: HealthConnectorsBuilder;
    onWarn?: (message: string) => void;
  },
): Promise<AppResult<HealthPassResult>> {
  const client = deps.client;
  const buildConnectors = deps.buildConnectors ?? defaultBuilder;
  const onWarn = deps.onWarn ?? (() => {});
  const checkedAt = new Date();

  // The OAuth-side connections in scope. Each carries a provider; we resolve a
  // READY ProviderAccount under it to build the connector + the refresh probe.
  const providerConnections = await runWithWorkspace(workspaceId, () =>
    client.providerConnection.findMany({
      where: { workspaceId },
      select: { id: true, provider: true },
    }),
  );

  const verdicts: SourceHealthVerdict[] = [];

  for (const pc of providerConnections) {
    const account = await runWithWorkspace(workspaceId, () =>
      client.providerAccount.findFirst({
        where: { workspaceId, connectionId: pc.id, provider: pc.provider, status: "READY" },
        select: { id: true },
        orderBy: { createdAt: 'desc' },
      }),
    );
    if (!account) {
      onWarn(`health: no ProviderAccount for ${pc.provider} in ${workspaceId}; skipping`);
      continue;
    }

    const built = await buildConnectors({
      workspaceId,
      providerAccountId: account.id,
      provider: pc.provider,
    });
    if (!built.ok) {
      // Could not even build the connector (e.g. credential unreadable). Treat as a
      // transient ERROR: record lastError, do NOT flip to ACTION_REQUIRED.
      onWarn(`health: could not build connector for ${pc.provider}: ${built.error.code}`);
      await persistHealth(
        client,
        workspaceId,
        pc.id,
        pc.provider,
        account.id,
        {
          dbStatus: null,
          lastError: `health probe could not build connector (${built.error.code})`,
        },
        checkedAt,
      );
      verdicts.push({
        provider: pc.provider,
        connectorId: connectorIdForProvider(pc.provider),
        verdict: 'ERROR',
        dbStatusWritten: null,
      });
      continue;
    }

    const { connectorId, connector } = built.data;
    const verdict = await connector.healthCheck();
    if (!verdict.ok) {
      // healthCheck() should not error (refreshProbeToStatus never throws), but if a
      // connector ever returns an AppError, treat it as a transient ERROR (no re-auth nag).
      onWarn(`health: healthCheck errored for ${pc.provider}: ${verdict.error.code}`);
      await persistHealth(
        client,
        workspaceId,
        pc.id,
        pc.provider,
        account.id,
        {
          dbStatus: null,
          lastError: `health probe errored (${verdict.error.code})`,
        },
        checkedAt,
      );
      verdicts.push({
        provider: pc.provider,
        connectorId,
        verdict: 'ERROR',
        dbStatusWritten: null,
      });
      continue;
    }

    // THE ONE mapping point.
    const mapping = mapConnectorVerdictToDb(verdict.data);
    await persistHealth(client, workspaceId, pc.id, pc.provider, account.id, mapping, checkedAt);
    verdicts.push({
      provider: pc.provider,
      connectorId,
      verdict: verdict.data.state,
      dbStatusWritten: mapping.dbStatus,
    });
  }

  if (providerConnections.length === 0) {
    return err({
      code: 'HEALTH_NO_CONNECTIONS',
      message: `no ProviderConnection in scope for workspace ${workspaceId}`,
      statusHint: 404,
    });
  }

  return ok({ workspaceId, checked: providerConnections.length, verdicts });
}

// The OAuth / registry CONNECTOR ID: hyphenated for calendar. Used for the ERROR-path verdict (when
// the connector could not be built); the success path takes the id from resolveLiveConnector.
function connectorIdForProvider(provider: ExternalProvider): string {
  switch (provider) {
    case "GOOGLE_CALENDAR":
      return "google-calendar";
    case "GRANOLA":
      return "granola";
    case "SLACK":
      return "slack";
    case "NOTION":
      return "notion";
    case "CALENDLY":
      return "calendly";
    case "LINEAR":
      return "linear";
    case "GITHUB":
      return "github";
    case "INTERCOM":
      return "intercom";
    case "QUICKBOOKS_ONLINE":
      return "quickbooks-online";
    case "JIRA":
      return "jira";
    case "ZOOM":
      return "zoom";
    case "STRIPE":
      return "stripe";
    case "ATTIO":
      return "attio";
    case "HUBSPOT":
      return "hubspot";
    case "DISCORD":
      return "discord";
    case "MICROSOFT_365":
      return "microsoft_365";
    case "PAPERCLIP":
      return "paperclip";
    case "GMAIL":
      return "gmail";
    default:
      // Exhaustive: a new ExternalProvider is a COMPILE error, not a silent fall-through to "gmail".
      return assertNeverProvider(provider);
  }
}

/** Exhaustiveness guard: forces a compile error if an ExternalProvider case is missing in the switches above. */
function assertNeverProvider(provider: never): never {
  throw new Error(`unhandled ExternalProvider ${String(provider)}`);
}

// M8-5: the BRAIN ConnectorType.key (what the ingest path + the lean seed write,
// and what loadFreshness joins on): UNDERSCORE for calendar. This is DISTINCT
// from connectorIdForProvider (the hyphenated OAuth connector id). Resolving the
// brain Connection by this key is what keeps the OAuth-side status and the
// freshness-read brain status in sync per provider.
export function brainConnectorKeyForProvider(provider: ExternalProvider): string {
  switch (provider) {
    case "GOOGLE_CALENDAR":
      return "google_calendar";
    case "GRANOLA":
      return "granola";
    case "SLACK":
      return "slack";
    case "NOTION":
      return "notion";
    case "CALENDLY":
      return "calendly";
    case "LINEAR":
      return "linear";
    case "GITHUB":
      return "github";
    case "INTERCOM":
      return "intercom";
    case "QUICKBOOKS_ONLINE":
      return "quickbooks_online";
    case "JIRA":
      return "jira";
    case "ZOOM":
      return "zoom";
    case "STRIPE":
      return "stripe";
    case "ATTIO":
      return "attio";
    case "HUBSPOT":
      return "hubspot";
    case "DISCORD":
      return "discord";
    case "MICROSOFT_365":
      return "microsoft_365";
    case "PAPERCLIP":
      return "paperclip";
    case "GMAIL":
      return "gmail";
    default:
      // Exhaustive: a new ExternalProvider is a COMPILE error here, not a silent fall-through to
      // "gmail" (which previously misrouted DISCORD to a Gmail-typed brain Connection). The connector
      // catalog parity test also asserts this mapping is injective so a future collapse fails loudly.
      return assertNeverProvider(provider);
  }
}

// Persist the mapped verdict. Updates the OAuth-side ProviderConnection +
// ProviderAccount AND the brain-side Connection (joined by (workspaceId, provider)
// -> connectorType.key), plus the per-connection lastHealthCheckAt. When the mapping
// says "keep prior status" (dbStatus null, the ERROR case), only lastError +
// lastHealthCheckAt are written; the status columns are left untouched.
async function persistHealth(
  client: PrismaClient,
  workspaceId: string,
  providerConnectionId: string,
  provider: ExternalProvider,
  providerAccountId: string,
  mapping: StatusMappingResult,
  checkedAt: Date,
): Promise<void> {
  await runWithWorkspace(workspaceId, async () => {
    // ProviderConnection.status (only when the mapping carries a status).
    if (mapping.dbStatus !== null) {
      await client.providerConnection.updateMany({
        where: { id: providerConnectionId, workspaceId },
        data: { status: mapping.dbStatus },
      });
    }
    // ProviderAccount.status + lastError.
    await client.providerAccount.updateMany({
      where: { id: providerAccountId, workspaceId },
      data: {
        ...(mapping.dbStatus !== null ? { status: mapping.dbStatus } : {}),
        lastError: mapping.lastError,
      },
    });
    // Brain-side Connection (joined by (workspaceId, provider) -> connectorType.key).
    // M8-5: resolve by the BRAIN key ("gmail" / "google_calendar", underscore for
    // calendar), NOT the hyphenated OAuth connector id. The calendar brain
    // Connection is keyed "google_calendar" by the ingest path + the lean seed;
    // using the hyphenated id here left it unmatched, so a health flip never
    // reached the brain Connection that loadFreshness reads (the M8-5 drift).
    const connectorKey = brainConnectorKeyForProvider(provider);
    const brainConnections = await client.connection.findMany({
      where: { workspaceId, connectorType: { key: connectorKey } },
      select: { id: true },
    });
    for (const bc of brainConnections) {
      await client.connection.updateMany({
        where: { id: bc.id, workspaceId },
        data: {
          ...(mapping.dbStatus !== null ? { status: mapping.dbStatus } : {}),
          lastHealthCheckAt: checkedAt,
        },
      });
    }
  });
}
