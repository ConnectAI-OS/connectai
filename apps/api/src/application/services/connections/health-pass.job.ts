// Connection health-pass job (M6, TASK-10 / D2). The schedulable unit that runs
// runConnectionHealthPass per workspace on a cadence (and on-demand when the UI's
// "check connection" button fires). It is registered on M3's EXISTING pg-boss
// runner (apps/loop-svc), NOT a second scheduler: this module is the pure job body
// (resolve the workspaces in scope, run the pass for each), so loop-svc only adds a
// queue + a cron schedule + a one-line handler that calls runHealthPassForAll.
//
// PRIVACY / TENANCY: each workspace's pass runs under runConnectionHealthPass (which
// is workspace-scoped under runWithWorkspace). No body / address is read or logged.
//
// No em dashes (CLAUDE.md).

import type { PrismaClient } from "@connectai/database";
import {
  runConnectionHealthPass,
  type HealthConnectorsBuilder,
  type HealthPassResult,
} from "./health-check.js";

/** The cron cadence the health pass runs on (every 15 minutes), tunable via env. */
export const HEALTH_PASS_CRON_DEFAULT = "*/15 * * * *";
export function healthPassCron(): string {
  return process.env["COBRAIN_HEALTH_PASS_CRON"] ?? HEALTH_PASS_CRON_DEFAULT;
}

/** The queue name the loop-svc runner binds the health pass to. */
export const QUEUE_CONNECTION_HEALTH = "connection.health";

export interface HealthPassRunSummary {
  readonly workspacesChecked: number;
  readonly results: readonly HealthPassResult[];
}

/**
 * Run the health pass for EVERY workspace that has at least one ProviderConnection.
 * The cron fan-out path. A per-workspace failure is logged (no-PII) and the run
 * continues to the next workspace (one bad workspace never blocks the cadence).
 */
export async function runHealthPassForAll(deps: {
  client: PrismaClient;
  buildConnectors?: HealthConnectorsBuilder;
  onWarn?: (message: string) => void;
}): Promise<HealthPassRunSummary> {
  const onWarn = deps.onWarn ?? (() => {});
  // Distinct workspaces that have an OAuth connection. ProviderConnection is a
  // tenant model; this scan is the scheduler's fan-out (it intentionally spans
  // workspaces), and each per-workspace pass re-scopes under runWithWorkspace.
  const rows = await deps.client.providerConnection.findMany({
    select: { workspaceId: true },
    distinct: ["workspaceId"],
  });

  const results: HealthPassResult[] = [];
  for (const { workspaceId } of rows) {
    try {
      const r = await runConnectionHealthPass(workspaceId, {
        client: deps.client,
        ...(deps.buildConnectors ? { buildConnectors: deps.buildConnectors } : {}),
        onWarn,
      });
      if (r.ok) results.push(r.data);
      else onWarn(`health pass for ${workspaceId} failed: ${r.error.code}`);
    } catch (e) {
      onWarn(
        `health pass for ${workspaceId} threw: ${e instanceof Error ? e.message : String(e)}`,
      );
    }
  }
  return { workspacesChecked: rows.length, results };
}
