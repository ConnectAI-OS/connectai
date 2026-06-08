// M2 unified RS principal resolver for the MCP endpoint.
//
// The /mcp handler resolves its principal through this ONE seam, which tries the
// OAuth-minted JWT first and falls back to the M1 static dev token (non-prod only,
// via resolveDevPrincipal). This keeps the dev / MCP-Inspector path working while
// the real path becomes the signed, workspace-scoped JWT. M6's Personal Access
// Token will plug into this same resolver. The JWT is verified against the
// published public key with RFC 8707 audience binding (verifyAccessToken). No em
// dashes (CLAUDE.md).

import type { PrismaClient } from "@connectai/database";
import { resolveDevPrincipal, type McpPrincipal } from "../dev-principal.js";
import { getSigningKey } from "./keys.js";
import { verifyAccessToken } from "./tokens.js";
import { resolvePatPrincipal } from "./pat.js";

/**
 * Resolve the MCP principal from a bearer token, or null.
 *   1. A valid MCP-minted JWT (signature + iss + exp + aud == canonical /mcp +
 *      required scope) -> the workspace-scoped principal.
 *   2. Otherwise, the M1 dev token (resolveDevPrincipal; non-prod only).
 * `issuer` is the canonical base (publicBase(request)); it binds the JWT's iss/aud.
 */
export async function resolveMcpPrincipal(
  prisma: PrismaClient,
  bearer: string | undefined,
  issuer: string,
): Promise<McpPrincipal | null> {
  if (bearer) {
    try {
      const key = await getSigningKey();
      const verified = await verifyAccessToken({
        publicKey: key.publicKey,
        issuer,
        token: bearer,
      });
      return {
        userId: verified.sub,
        workspaceId: verified.workspaceId,
        clientId: verified.clientId || "unknown",
      };
    } catch {
      // Not a valid MCP JWT: fall through.
    }
    // M6: a Personal Access Token (the non-OAuth fallback), validated by the same
    // resolver seam. Wrapped so a lookup error falls through rather than 500ing.
    try {
      const pat = await resolvePatPrincipal(prisma, bearer);
      if (pat) return pat;
    } catch {
      // fall through
    }
  }
  return resolveDevPrincipal(prisma, bearer);
}
