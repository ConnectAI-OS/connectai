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
export const REFRESH_TTL_SEC = 60 * 60 * 24 * 30; // 30 days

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

export interface AuthCodeRow {
  clientId: string;
  workspaceId: string;
  userId: string;
  redirectUri: string;
  codeChallenge: string;
  scope: string;
  resource: string;
}

/** Look up a usable (unconsumed, unexpired) auth code by its plaintext, or null. */
export async function findAuthCode(
  prisma: PrismaClient,
  code: string,
  nowMs?: number,
): Promise<AuthCodeRow | null> {
  const now = new Date(nowMs ?? Date.now());
  const row = await prisma.mcpAuthCode.findUnique({ where: { codeHash: hashToken(code) } });
  if (!row || row.consumedAt || row.expiresAt <= now) return null;
  return {
    clientId: row.clientId,
    workspaceId: row.workspaceId,
    userId: row.userId,
    redirectUri: row.redirectUri,
    codeChallenge: row.codeChallenge,
    scope: row.scope,
    resource: row.resource,
  };
}

/**
 * Atomically mark an auth code consumed (single-use). Returns true iff THIS call
 * won the race (count === 1); a replay or concurrent exchange gets false. Verify
 * the code (redirect + PKCE) with findAuthCode BEFORE calling this, so a bad
 * verifier does not burn the code.
 */
export async function markAuthCodeConsumed(
  prisma: PrismaClient,
  code: string,
  nowMs?: number,
): Promise<boolean> {
  const res = await prisma.mcpAuthCode.updateMany({
    where: { codeHash: hashToken(code), consumedAt: null },
    data: { consumedAt: new Date(nowMs ?? Date.now()) },
  });
  return res.count === 1;
}

/**
 * True iff a non-revoked consent exists for (workspace, user, client). Token
 * issuance (both the auth-code mint and every refresh) gates on this, so revoking
 * consent (McpConsent.revokedAt, the M5 surface) immediately cuts off access
 * rather than letting a 30-day refresh token outlive the revocation. The consent
 * screen's "revoke at any time" promise rests on this check.
 */
export async function isConsentActive(
  prisma: PrismaClient,
  workspaceId: string,
  userId: string,
  clientId: string,
): Promise<boolean> {
  const consent = await prisma.mcpConsent.findUnique({
    where: { workspaceId_userId_clientId: { workspaceId, userId, clientId } },
    select: { revokedAt: true },
  });
  return consent !== null && consent.revokedAt === null;
}

export interface CreateRefreshParams {
  clientId: string;
  workspaceId: string;
  userId: string;
  scope: string;
  rotatedFrom?: string;
  nowMs?: number;
}

/** Create a refresh token, persist its hash, return the plaintext. */
export async function createRefreshToken(
  prisma: PrismaClient,
  params: CreateRefreshParams,
): Promise<string> {
  const token = generateOpaqueToken();
  const nowMs = params.nowMs ?? Date.now();
  await prisma.mcpRefreshToken.create({
    data: {
      tokenHash: hashToken(token),
      clientId: params.clientId,
      workspaceId: params.workspaceId,
      userId: params.userId,
      scope: params.scope,
      expiresAt: new Date(nowMs + REFRESH_TTL_SEC * 1000),
      rotatedFrom: params.rotatedFrom ?? null,
    },
  });
  return token;
}

export interface RotatedRefresh {
  clientId: string;
  workspaceId: string;
  userId: string;
  scope: string;
  newToken: string;
}

/**
 * Validate + ROTATE a refresh token: atomically revoke the presented token and
 * issue a fresh one (MCP clients are public clients, so refresh tokens rotate).
 * Returns null if the token is unknown, revoked, expired, or lost the rotate race.
 */
export async function rotateRefreshToken(
  prisma: PrismaClient,
  refreshToken: string,
  nowMs?: number,
): Promise<RotatedRefresh | null> {
  const now = new Date(nowMs ?? Date.now());
  const row = await prisma.mcpRefreshToken.findUnique({ where: { tokenHash: hashToken(refreshToken) } });
  if (!row) return null;
  if (row.expiresAt <= now) return null;
  if (row.revokedAt) {
    // REUSE of an already-revoked token (M5 reuse-detection, OAuth security BCP):
    // a rotated token is single-use, so presenting one again signals theft/replay.
    // Revoke the WHOLE family (every non-revoked token for this workspace+user+
    // client) so a stolen token cannot keep the chain alive.
    await prisma.mcpRefreshToken.updateMany({
      where: { workspaceId: row.workspaceId, userId: row.userId, clientId: row.clientId, revokedAt: null },
      data: { revokedAt: now },
    });
    return null;
  }
  const revoked = await prisma.mcpRefreshToken.updateMany({
    where: { tokenHash: hashToken(refreshToken), revokedAt: null },
    data: { revokedAt: now },
  });
  if (revoked.count !== 1) return null; // lost the race: treat as invalid
  const newToken = await createRefreshToken(prisma, {
    clientId: row.clientId,
    workspaceId: row.workspaceId,
    userId: row.userId,
    scope: row.scope,
    rotatedFrom: row.id,
    nowMs,
  });
  return {
    clientId: row.clientId,
    workspaceId: row.workspaceId,
    userId: row.userId,
    scope: row.scope,
    newToken,
  };
}
