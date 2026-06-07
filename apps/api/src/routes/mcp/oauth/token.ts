// MCP OAuth token endpoint (M2 slice 5): POST /mcp/oauth/token.
//
// authorization_code grant: verify the auth code (found, unconsumed, unexpired),
// the EXACT redirect_uri, and PKCE (code_verifier hashes to the stored S256
// challenge) BEFORE atomically consuming the code (single-use), then mint a
// short-lived access JWT + a refresh token. refresh_token grant: validate +
// ROTATE (revoke the presented token, issue a new one) and mint a fresh access
// JWT. Errors use the OAuth token-error shape ({error, error_description}); no
// internal detail leaks. No em dashes (CLAUDE.md).

import { randomUUID } from "node:crypto";
import type { FastifyInstance, FastifyReply, FastifyRequest } from "fastify";
import type { PrismaClient } from "@connectai/database";
import { publicBase } from "../../oauth/request-origin.js";
import { getSigningKey } from "./keys.js";
import { mintAccessToken, mcpResourceUri } from "./tokens.js";
import { verifyPkce } from "./pkce.js";
import {
  findAuthCode,
  markAuthCodeConsumed,
  createRefreshToken,
  rotateRefreshToken,
  isConsentActive,
} from "./codes.js";
import { URL_ENCODED, urlEncodedParser, str } from "./form.js";

const ACCESS_TTL_SEC = 600;

function tokenError(reply: FastifyReply, error: string, description: string): void {
  // OAuth 2.0 token-error responses are 400 (401 for invalid_client); never cache.
  void reply
    .code(error === "invalid_client" ? 401 : 400)
    .header("Cache-Control", "no-store")
    .send({ error, error_description: description });
}

async function mintForPrincipal(
  request: FastifyRequest,
  args: { sub: string; workspaceId: string; clientId: string; scope: string },
): Promise<string> {
  const key = await getSigningKey();
  return mintAccessToken({
    privateKey: key.privateKey,
    kid: key.kid,
    issuer: publicBase(request),
    sub: args.sub,
    workspaceId: args.workspaceId,
    clientId: args.clientId,
    scope: args.scope,
    expiresInSec: ACCESS_TTL_SEC,
    jti: randomUUID(),
  });
}

async function handleAuthCodeGrant(
  prisma: PrismaClient,
  request: FastifyRequest,
  reply: FastifyReply,
  body: Record<string, unknown>,
): Promise<void> {
  const code = str(body["code"]);
  const verifier = str(body["code_verifier"]);
  const redirectUri = str(body["redirect_uri"]);
  if (!code || !verifier || !redirectUri) {
    tokenError(reply, "invalid_request", "code, code_verifier, and redirect_uri are required");
    return;
  }

  const row = await findAuthCode(prisma, code);
  if (!row) {
    tokenError(reply, "invalid_grant", "authorization code is invalid, expired, or already used");
    return;
  }
  // If a client_id is presented (public clients should), it must match the code's
  // owner (defense in depth + a clean audit trail).
  const presentedClient = str(body["client_id"]);
  if (presentedClient && presentedClient !== row.clientId) {
    tokenError(reply, "invalid_grant", "client_id does not match the authorization code");
    return;
  }
  // Exact redirect_uri match + PKCE, BEFORE consuming (a bad verifier must not burn the code).
  if (row.redirectUri !== redirectUri) {
    tokenError(reply, "invalid_grant", "redirect_uri does not match the authorization request");
    return;
  }
  // RFC 8707: the code is bound to a resource; re-check it against this server's
  // canonical URI so a code can never be exchanged for a token aimed elsewhere.
  if (row.resource !== mcpResourceUri(publicBase(request))) {
    tokenError(reply, "invalid_grant", "resource does not match the authorization request");
    return;
  }
  if (!verifyPkce(verifier, row.codeChallenge)) {
    tokenError(reply, "invalid_grant", "PKCE verification failed");
    return;
  }
  // Consent must still be active (revoking consent cuts off issuance).
  if (!(await isConsentActive(prisma, row.workspaceId, row.userId, row.clientId))) {
    tokenError(reply, "invalid_grant", "consent has been revoked");
    return;
  }
  // Atomic single-use consume (guards the replay/concurrency race).
  if (!(await markAuthCodeConsumed(prisma, code))) {
    tokenError(reply, "invalid_grant", "authorization code already used");
    return;
  }

  const accessToken = await mintForPrincipal(request, {
    sub: row.userId,
    workspaceId: row.workspaceId,
    clientId: row.clientId,
    scope: row.scope,
  });
  const refreshToken = await createRefreshToken(prisma, {
    clientId: row.clientId,
    workspaceId: row.workspaceId,
    userId: row.userId,
    scope: row.scope,
  });
  void reply.header("Cache-Control", "no-store").send({
    access_token: accessToken,
    token_type: "Bearer",
    expires_in: ACCESS_TTL_SEC,
    refresh_token: refreshToken,
    scope: row.scope,
  });
}

async function handleRefreshGrant(
  prisma: PrismaClient,
  request: FastifyRequest,
  reply: FastifyReply,
  body: Record<string, unknown>,
): Promise<void> {
  const refreshToken = str(body["refresh_token"]);
  if (!refreshToken) {
    tokenError(reply, "invalid_request", "refresh_token is required");
    return;
  }
  const rotated = await rotateRefreshToken(prisma, refreshToken);
  if (!rotated) {
    tokenError(reply, "invalid_grant", "refresh token is invalid, expired, or already used");
    return;
  }
  const presentedClient = str(body["client_id"]);
  if (presentedClient && presentedClient !== rotated.clientId) {
    tokenError(reply, "invalid_grant", "client_id does not match the refresh token");
    return;
  }
  // Consent must still be active. The old token was already rotated away (access
  // cut); when consent is revoked we simply do not mint, and the freshly-created
  // token is an unusable orphan (it too fails this check on any future use).
  if (!(await isConsentActive(prisma, rotated.workspaceId, rotated.userId, rotated.clientId))) {
    tokenError(reply, "invalid_grant", "consent has been revoked");
    return;
  }
  const accessToken = await mintForPrincipal(request, {
    sub: rotated.userId,
    workspaceId: rotated.workspaceId,
    clientId: rotated.clientId,
    scope: rotated.scope,
  });
  void reply.header("Cache-Control", "no-store").send({
    access_token: accessToken,
    token_type: "Bearer",
    expires_in: ACCESS_TTL_SEC,
    refresh_token: rotated.newToken,
    scope: rotated.scope,
  });
}

export function registerTokenRoute(app: FastifyInstance, prisma: PrismaClient): void {
  void app.register(async (t) => {
    t.addContentTypeParser(URL_ENCODED, { parseAs: "string" }, urlEncodedParser);
    t.post("/mcp/oauth/token", { config: { authRequired: false } }, async (request, reply) => {
      const body = (request.body ?? {}) as Record<string, unknown>;
      const grantType = str(body["grant_type"]);
      if (grantType === "authorization_code") {
        await handleAuthCodeGrant(prisma, request, reply, body);
        return;
      }
      if (grantType === "refresh_token") {
        await handleRefreshGrant(prisma, request, reply, body);
        return;
      }
      tokenError(reply, "unsupported_grant_type", "grant_type must be authorization_code or refresh_token");
    });
  });
}
