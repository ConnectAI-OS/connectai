/**
 * Access-token (Personal Access Token) service wrappers (S11, TASK-1).
 *
 * The typed seam the Agents page uses to mint/list/revoke read-only agent tokens
 * over the EXISTING /access-tokens API (apps/api/src/routes/mcp/oauth/pat.ts). The
 * backend, the `cmcp_` token, and the MCP server are all already built; S11 only
 * exposes them in the self-host console.
 *
 * AUTH: these go through `apiRequest`, which sends `credentials:'include'` so the
 * httpOnly __session cookie (the local-auth credential) authenticates the call; the
 * POST routes ride the local-mode same-origin CSRF exception (S7). No client-held
 * token. `apiRequest` already unwraps the `{ ok, data }` envelope, so these return
 * the inner `data`.
 *
 * No em dashes (CLAUDE.md).
 */

import { apiRequest } from "@/services/api";

/** A minted PAT as the list route projects it (no secret, ever). Dates are ISO strings over JSON. */
export interface AccessToken {
  id: string;
  label: string;
  lastUsedAt: string | null;
  createdAt: string;
  revokedAt: string | null;
  expiresAt: string | null;
  readCount: number;
}

/** The one-time mint result. `token` (cmcp_...) is shown once and never returned again. */
export interface MintedAccessToken {
  id: string;
  label: string;
  token: string;
}

/** List the workspace operator's PATs (active + revoked), newest-first as the API orders them. */
export async function listAccessTokens(): Promise<AccessToken[]> {
  const data = await apiRequest<{ tokens: AccessToken[] }>("/access-tokens", { method: "GET" });
  return data.tokens;
}

/**
 * Mint a read-only PAT. `ttlDays` null (or omitted) mints a never-expiring token;
 * a finite value (1..365, enforced server-side) sets the expiry. Returns the
 * plaintext `cmcp_` token exactly once.
 */
export async function createAccessToken(input: {
  label: string;
  ttlDays?: number | null;
}): Promise<MintedAccessToken> {
  return apiRequest<MintedAccessToken>("/access-tokens", {
    method: "POST",
    body: { label: input.label, ttlDays: input.ttlDays ?? null },
  });
}

/** Revoke a PAT by id. Revocation is instant: the token stops authenticating POST /mcp. */
export async function revokeAccessToken(id: string): Promise<boolean> {
  const data = await apiRequest<{ revoked: boolean }>(`/access-tokens/${id}/revoke`, {
    method: "POST",
  });
  return data.revoked;
}
