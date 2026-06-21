/**
 * Connected-agents service (S6): the typed seam the Agents page uses to list and
 * revoke the agents that completed OAuth against the read-only MCP server. It rides
 * the SAME EXISTING `/connected-agents` API apps/web's ConnectedAgents.tsx consumes
 * (GET to list, POST `/connected-agents/:clientId/revoke` to revoke); this file is the
 * console-local copy of that contract, mirroring services/access-tokens.ts.
 *
 * AUTH: like access-tokens, these go through `apiRequest`, which sends
 * `credentials:'include'` so the httpOnly __session cookie authenticates the call, and
 * unwraps the `{ ok, data }` envelope, so these return the inner `data`. No client-held
 * token.
 *
 * No em dashes (CLAUDE.md).
 */

import { apiRequest } from "@/services/api";

/** An agent that completed OAuth (projected from McpConsent), as the list route returns it. */
export interface ConnectedAgent {
  clientId: string;
  clientName: string | null;
  revokedAt: string | null;
  lastUsedAt: string | null;
  readCount: number;
}

/** List the agents connected to this workspace (active + revoked), as the API orders them. */
export async function listConnectedAgents(): Promise<ConnectedAgent[]> {
  const data = await apiRequest<{ agents: ConnectedAgent[] }>("/connected-agents", {
    method: "GET",
  });
  return data.agents;
}

/** Revoke a connected agent by client id. Revocation is instant: the agent stops authenticating. */
export async function revokeConnectedAgent(clientId: string): Promise<void> {
  await apiRequest(`/connected-agents/${encodeURIComponent(clientId)}/revoke`, {
    method: "POST",
  });
}
