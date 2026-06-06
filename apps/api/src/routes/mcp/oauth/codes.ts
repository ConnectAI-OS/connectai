// Authorization-code + refresh-token storage helpers for the MCP OAuth AS.
//
// Auth codes and refresh tokens are opaque random strings; we store only their
// SHA-256 hash (never the plaintext), so a DB read cannot replay them. Auth codes
// are single-use and short-lived (~60s), bound to the PKCE challenge + the exact
// redirect_uri + the resource. consumeAuthCode atomically marks a code consumed so
// a replay fails (slice 5 uses it). No em dashes (CLAUDE.md).

import { randomBytes, createHash } from "node:crypto";
import type { PrismaClient } from "@connectai/database";

export const AUTH_CODE_TTL_SEC = 60;

/** SHA-256 hex of an opaque token (the only form persisted). */
export function hashToken(token: string): string {
  return createHash("sha256").update(token).digest("hex");
}

/** A high-entropy opaque token (auth code or refresh token). */
export function generateOpaqueToken(): string {
  return randomBytes(32).toString("base64url");
}

export interface CreateAuthCodeParams {
  clientId: string;
  workspaceId: string;
  userId: string;
  redirectUri: string;
  codeChallenge: string;
  scope: string;
  resource: string;
  nowMs?: number;
}

/**
 * Create a single-use auth code, persist its hash, and return the PLAINTEXT code
 * (delivered to the client via the redirect). The row binds the PKCE challenge,
 * the exact redirect_uri, and the resource so /token can re-check them.
 */
export async function createAuthCode(
  prisma: PrismaClient,
  params: CreateAuthCodeParams,
): Promise<string> {
  const code = generateOpaqueToken();
  const nowMs = params.nowMs ?? Date.now();
  await prisma.mcpAuthCode.create({
    data: {
      codeHash: hashToken(code),
      clientId: params.clientId,
      workspaceId: params.workspaceId,
      userId: params.userId,
      redirectUri: params.redirectUri,
      codeChallenge: params.codeChallenge,
      scope: params.scope,
      resource: params.resource,
      expiresAt: new Date(nowMs + AUTH_CODE_TTL_SEC * 1000),
    },
  });
  return code;
}
