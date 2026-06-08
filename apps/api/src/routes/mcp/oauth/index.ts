// MCP OAuth Authorization Server routes (M2), gated by the MCP_OAUTH_ENABLED
// kill-switch so the surface ships dark and is enabled by config, not code.
//
// Slice 2 mounts DISCOVERY: the RFC 9728 protected-resource metadata, the RFC 8414
// authorization-server metadata, and the JWKS. Later slices add register
// (DCR), authorize (+consent), and token. All are raw routes with
// authRequired:false (the Firebase auth hook short-circuits; the AS endpoints do
// their own auth) and are allowlisted in the entitlement hook via the
// /.well-known and /mcp prefixes. No em dashes (CLAUDE.md).

import type { FastifyInstance } from "fastify";
import type { PrismaClient } from "@connectai/database";
import { publicBase } from "../../oauth/request-origin.js";
import { getSigningKey } from "./keys.js";
import { protectedResourceMetadata, authServerMetadata } from "./metadata.js";
import { registerDcrRoute } from "./register.js";
import { registerAuthorizeRoutes } from "./authorize.js";
import { registerTokenRoute } from "./token.js";

/** The AS surface ships dark: enabled only when MCP_OAUTH_ENABLED is exactly "true". */
export function isMcpOAuthEnabled(): boolean {
  return process.env["MCP_OAUTH_ENABLED"] === "true";
}

const NO_AUTH = { config: { authRequired: false } } as const;

export function registerMcpOAuthRoutes(app: FastifyInstance, prisma: PrismaClient): void {
  if (!isMcpOAuthEnabled()) return;

  // RFC 9728 Protected Resource Metadata.
  app.get("/.well-known/oauth-protected-resource", NO_AUTH, (request, reply) => {
    void reply.send(protectedResourceMetadata(publicBase(request)));
  });

  // RFC 8414 Authorization Server Metadata.
  app.get("/.well-known/oauth-authorization-server", NO_AUTH, (request, reply) => {
    void reply.send(authServerMetadata(publicBase(request)));
  });

  // The public JWKS the RS verifier and any external validator use.
  app.get("/.well-known/jwks.json", NO_AUTH, async (_request, reply) => {
    const key = await getSigningKey();
    void reply.send({ keys: [key.publicJwk] });
  });

  // RFC 7591 Dynamic Client Registration.
  registerDcrRoute(app, prisma);

  // Authorize + consent (the interactive grant).
  registerAuthorizeRoutes(app, prisma);

  // Token endpoint (authorization_code exchange + refresh rotation).
  registerTokenRoute(app, prisma);
}
