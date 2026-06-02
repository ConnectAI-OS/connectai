// Connection health pass (M6, TASK-10, REQ-S1/S2/W3). The scheduled token-refresh
// probe that flips a broken connection to ACTION_REQUIRED so every answer drawing
// on it degrades honestly (flagged stale, never presented as current).
//
// THE TWO ConnectionStatus ENUMS (the footgun the milestone calls out):
//   - connector-level (@cobrain/connectors-core): HEALTHY | ACTION_REQUIRED | ERROR
//     (the live health verdict a connector.healthCheck() returns).
//   - durable DB (@cobrain/database): NOT_CONNECTED | PENDING | READY | ACTION_REQUIRED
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

import { ok, err, type AppResult } from "@cobrain/result";
import {
  ConnectionStatus as DbConnectionStatus,
  type ExternalProvider,
  type PrismaClient,
  runWithWorkspace,
} from "@cobrain/database";
import {
  buildServerConnectors,
  type ServerConnectorsResult,
} from "@cobrain/connections";
import type {
  Connector,
  ConnectionStatus as ConnectorConnectionStatus,
} from "@cobrain/connectors-core";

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
export function mapConnectorVerdictToDb(
  verdict: ConnectorConnectionStatus,
): StatusMappingResult {
  switch (verdict.state) {
    case "HEALTHY":
      // Clean refresh: the source is live -> READY, clear any stale lastError.
      return { dbStatus: DbConnectionStatus.READY, lastError: null };
    case "ACTION_REQUIRED":
      // Refresh failure (expired / revoked / invalid_grant): the canonical re-auth
      // signal. Flip to ACTION_REQUIRED and record the generic reason.
      return {
        dbStatus: DbConnectionStatus.ACTION_REQUIRED,
        lastError: verdict.reason,
      };
    case "ERROR":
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
  readonly verdict: ConnectorConnectionStatus["state"];
  readonly dbStatusWritten: DbConnectionStatus | null;
}

export interface HealthPassResult {
  readonly workspaceId: string;
  readonly checked: number;
  readonly verdicts: readonly SourceHealthVerdict[];
}

// Map an ExternalProvider to the connector id the registry resolves it by, and to
// the ServerConnectorsResult field that holds the built Connector.
function connectorForProvider(
  built: ServerConnectorsResult,
  provider: ExternalProvider,
): { connectorId: string; connector: Connector } {
  if (provider === "GOOGLE_CALENDAR") {
    return { connectorId: "google-calendar", connector: built.calendar };
  }
  return { connectorId: "gmail", connector: built.gmail };
}

/**
 * Injectable builder so the health-reconnect integration test can inject a connector
 * whose refreshProbe is forced to fail / succeed (deterministic, no live Google),
 * while production uses buildServerConnectors (vault cred -> live token refresh).
 */
export type HealthConnectorsBuilder = (args: {
  workspaceId: string;
  providerAccountId: string;
}) => Promise<AppResult<ServerConnectorsResult>>;

const defaultBuilder: HealthConnectorsBuilder = (args) =>
  buildServerConnectors(args);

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
        where: { workspaceId, connectionId: pc.id, provider: pc.provider },
        select: { id: true },
        orderBy: { createdAt: "desc" },
      }),
    );
    if (!account) {
      onWarn(`health: no ProviderAccount for ${pc.provider} in ${workspaceId}; skipping`);
      continue;
    }

    const built = await buildConnectors({ workspaceId, providerAccountId: account.id });
    if (!built.ok) {
      // Could not even build the connector (e.g. credential unreadable). Treat as a
      // transient ERROR: record lastError, do NOT flip to ACTION_REQUIRED.
      onWarn(`health: could not build connector for ${pc.provider}: ${built.error.code}`);
      await persistHealth(client, workspaceId, pc.id, pc.provider, account.id, {
        dbStatus: null,
        lastError: `health probe could not build connector (${built.error.code})`,
      }, checkedAt);
      verdicts.push({
        provider: pc.provider,
        connectorId: connectorIdForProvider(pc.provider),
        verdict: "ERROR",
        dbStatusWritten: null,
      });
      continue;
    }

    const { connectorId, connector } = connectorForProvider(built.data, pc.provider);
    const verdict = await connector.healthCheck();
    if (!verdict.ok) {
      // healthCheck() should not error (refreshProbeToStatus never throws), but if a
      // connector ever returns an AppError, treat it as a transient ERROR (no re-auth nag).
      onWarn(`health: healthCheck errored for ${pc.provider}: ${verdict.error.code}`);
      await persistHealth(client, workspaceId, pc.id, pc.provider, account.id, {
        dbStatus: null,
        lastError: `health probe errored (${verdict.error.code})`,
      }, checkedAt);
      verdicts.push({ provider: pc.provider, connectorId, verdict: "ERROR", dbStatusWritten: null });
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
      code: "HEALTH_NO_CONNECTIONS",
      message: `no ProviderConnection in scope for workspace ${workspaceId}`,
      statusHint: 404,
    });
  }

  return ok({ workspaceId, checked: providerConnections.length, verdicts });
}

function connectorIdForProvider(provider: ExternalProvider): string {
  return provider === "GOOGLE_CALENDAR" ? "google-calendar" : "gmail";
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
    // The brain Connection.connectorType.key is the connector id ("gmail" /
    // "google-calendar"); resolve it and stamp status (when present) + lastHealthCheckAt.
    const connectorKey = connectorIdForProvider(provider);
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
