// Small shared helpers for the F5 connectors (Gmail + Calendar). Extracted to kill the duplicated
// scope-normalization and the refresh-probe -> ACTION_REQUIRED / HEALTHY healthCheck tail that both
// connectors' capabilities() / healthCheck() carried verbatim.

import { ok, type AppResult } from "@connectai/result";
import type { ConnectionStatus } from "@connectai/connectors-core";

// Normalize a granted-scopes input into a string[]. Accepts either a space-delimited string (the raw
// OAuth `scope` claim) or an already-split readonly array. Falls back to the connector's required
// scopes when nothing was granted/recorded.
export function normalizeGrantedScopes(
  grantedScopes: string | readonly string[] | undefined,
  fallback: readonly string[],
): string[] {
  if (grantedScopes === undefined) return [...fallback];
  return typeof grantedScopes === "string"
    ? grantedScopes.split(/\s+/).filter(Boolean)
    : [...grantedScopes];
}

// Map a token-refresh probe to a ConnectionStatus: a successful refresh is HEALTHY; a failure is the
// canonical re-auth signal (expired / revoked / invalid_grant) surfaced as ACTION_REQUIRED, never a
// thrown error and never ERROR. `label` names the provider in the reason string.
export async function refreshProbeToStatus(
  refreshProbe: () => Promise<AppResult<string>>,
  label: string,
): Promise<AppResult<ConnectionStatus>> {
  const refreshed = await refreshProbe();
  if (refreshed.ok) return ok({ state: "HEALTHY" });
  return ok({
    state: "ACTION_REQUIRED",
    reason: `${label} token refresh failed (${refreshed.error.code}); re-authorize the connection.`,
  });
}
