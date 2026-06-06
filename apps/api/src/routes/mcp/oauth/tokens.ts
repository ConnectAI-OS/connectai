// M2 token core: mint + verify the workspace-scoped MCP access JWT (ES256).
//
// ConnectAI is the OAuth 2.1 Authorization Server (proxy-and-mint) AND the
// Resource Server. After a Firebase login + consent, the AS mints a SHORT-LIVED
// JWT bound to the workspace; the RS (the /mcp handler) verifies it. The Firebase
// ID token is never the bearer (no token passthrough). RFC 8707 audience binding:
// `aud` is the canonical /mcp resource URI, so a token minted for this server can
// never be replayed at another. The functions take the key + issuer base as args
// so they are pure and unit-testable without env/vault. No em dashes (CLAUDE.md).

import { SignJWT, jwtVerify, type KeyLike } from "jose";

/** The single read scope M1-M5 issue. */
export const MCP_SCOPE = "mcp:bank.read";

/** Default access-token lifetime: short, refresh-backed. */
const DEFAULT_TTL_SEC = 600; // 10 minutes

/** The RFC 8707 resource URI (the canonical /mcp endpoint) for a given base. */
export function mcpResourceUri(base: string): string {
  return `${base.replace(/\/+$/, "")}/mcp`;
}

export interface MintParams {
  privateKey: KeyLike;
  kid: string;
  /** The issuer base (PUBLIC_BASE_URL), e.g. https://connai.dev. */
  issuer: string;
  /** The MCP-internal user id (User.id). */
  sub: string;
  /** The workspace the token is scoped to (User.workspaceId). */
  workspaceId: string;
  /** The OAuth client this token was issued to. */
  clientId: string;
  scope?: string;
  expiresInSec?: number;
  /** Unique token id (jti); generate with randomUUID at the call site. */
  jti: string;
  /** Issue time override (seconds since epoch) for deterministic tests. */
  nowSec?: number;
}

/** Mint a workspace-scoped MCP access JWT. */
export async function mintAccessToken(params: MintParams): Promise<string> {
  const iat = params.nowSec ?? Math.floor(Date.now() / 1000);
  const exp = iat + (params.expiresInSec ?? DEFAULT_TTL_SEC);
  const scope = params.scope ?? MCP_SCOPE;
  return new SignJWT({ workspace_id: params.workspaceId, client_id: params.clientId, scope })
    .setProtectedHeader({ alg: "ES256", kid: params.kid, typ: "JWT" })
    .setIssuer(params.issuer)
    .setAudience(mcpResourceUri(params.issuer))
    .setSubject(params.sub)
    .setIssuedAt(iat)
    .setExpirationTime(exp)
    .setJti(params.jti)
    .sign(params.privateKey);
}

export interface VerifiedToken {
  sub: string;
  workspaceId: string;
  clientId: string;
  scopes: string[];
  jti: string | undefined;
  expiresAt: number | undefined;
}

export class McpTokenError extends Error {}

export interface VerifyParams {
  publicKey: KeyLike;
  issuer: string;
  token: string;
  requiredScope?: string;
}

/**
 * Verify an MCP access JWT: signature + issuer + expiry (jose), then assert the
 * RFC 8707 audience equals the canonical /mcp resource and the required scope is
 * present. Throws McpTokenError on any failure (caller maps to 401). Returns the
 * workspace-scoped principal claims.
 */
export async function verifyAccessToken(params: VerifyParams): Promise<VerifiedToken> {
  const audience = mcpResourceUri(params.issuer);
  let payload;
  try {
    ({ payload } = await jwtVerify(params.token, params.publicKey, {
      issuer: params.issuer,
      audience,
      algorithms: ["ES256"],
    }));
  } catch (err) {
    throw new McpTokenError(err instanceof Error ? err.message : "token verification failed");
  }

  const workspaceId = typeof payload["workspace_id"] === "string" ? payload["workspace_id"] : "";
  const clientId = typeof payload["client_id"] === "string" ? payload["client_id"] : "";
  const scopeRaw = typeof payload["scope"] === "string" ? payload["scope"] : "";
  const scopes = scopeRaw.split(/\s+/).filter(Boolean);
  if (!payload.sub) throw new McpTokenError("token missing sub");
  if (!workspaceId) throw new McpTokenError("token missing workspace_id");

  const required = params.requiredScope ?? MCP_SCOPE;
  if (!scopes.includes(required)) {
    throw new McpTokenError(`token missing required scope ${required}`);
  }

  return {
    sub: payload.sub,
    workspaceId,
    clientId,
    scopes,
    jti: payload.jti,
    expiresAt: payload.exp,
  };
}
