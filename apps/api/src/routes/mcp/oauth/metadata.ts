// OAuth discovery metadata builders (RFC 9728 + RFC 8414).
//
// A remote MCP client discovers how to authenticate by fetching these documents:
//   - Protected Resource Metadata (RFC 9728) at
//     /.well-known/oauth-protected-resource: tells the client WHICH authorization
//     server(s) protect this resource and what the canonical resource URI is.
//   - Authorization Server Metadata (RFC 8414) at
//     /.well-known/oauth-authorization-server: the endpoints + capabilities the
//     client drives (authorize, token, register, jwks), PKCE S256 required, the
//     supported grants and scopes.
// Both are derived per-request from the canonical base (publicBase), so they always
// match the host the client reached us on. No em dashes (CLAUDE.md).

import { MCP_SCOPE, mcpResourceUri } from "./tokens.js";

function trimBase(base: string): string {
  return base.replace(/\/+$/, "");
}

/** RFC 9728 Protected Resource Metadata for the /mcp resource. */
export function protectedResourceMetadata(base: string): Record<string, unknown> {
  const b = trimBase(base);
  return {
    resource: mcpResourceUri(b),
    authorization_servers: [b],
    scopes_supported: [MCP_SCOPE],
    bearer_methods_supported: ["header"],
    resource_documentation: `${b}/`,
  };
}

/** RFC 8414 Authorization Server Metadata. */
export function authServerMetadata(base: string): Record<string, unknown> {
  const b = trimBase(base);
  return {
    issuer: b,
    authorization_endpoint: `${b}/mcp/oauth/authorize`,
    token_endpoint: `${b}/mcp/oauth/token`,
    registration_endpoint: `${b}/mcp/oauth/register`,
    jwks_uri: `${b}/.well-known/jwks.json`,
    scopes_supported: [MCP_SCOPE],
    response_types_supported: ["code"],
    grant_types_supported: ["authorization_code", "refresh_token"],
    // PKCE S256 is mandatory (OAuth 2.1 / MCP authorization spec).
    code_challenge_methods_supported: ["S256"],
    // MCP clients are public clients (no client secret); they use PKCE.
    token_endpoint_auth_methods_supported: ["none"],
  };
}

/** The RFC 9728 URL a 401 WWW-Authenticate challenge points clients at. */
export function protectedResourceMetadataUrl(base: string): string {
  return `${trimBase(base)}/.well-known/oauth-protected-resource`;
}
