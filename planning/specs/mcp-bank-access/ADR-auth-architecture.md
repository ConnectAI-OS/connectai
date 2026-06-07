# ADR: MCP OAuth authentication architecture (Firebase as IdP, self-built minting AS)

> Status: ACCEPTED (2026-06-07). Context: the MCP bank-access epic exposes a remote, OAuth-authenticated read-only MCP server so a workspace owner can connect their own agent (Claude, Cursor, a CLI) to their governed-raw bank. This ADR records why the OAuth authorization-server layer is ours and Firebase stays the identity provider, and the conditions under which we would revisit. No em dashes (CLAUDE.md).

## Decision

Keep two distinct jobs in two distinct places:

- **Authentication (who is this human?):** Firebase Authentication. The login (Google / email-password), the session, and the user identity are Firebase. Our `/mcp/oauth/authorize` reads the Firebase `__session` cookie via `resolveAuth`; no Firebase login, no authorize.
- **Authorization server (issue a third-party client a scoped, revocable token for this resource):** our own thin layer (epic stages M2 to M5). It implements OAuth 2.1 discovery (RFC 9728 PRM + RFC 8414 AS metadata + JWKS), Dynamic Client Registration (RFC 7591), the authorize + consent screen, PKCE (RFC 7636), refresh rotation with reuse-detection, and mints our own ES256 JWT whose `aud` is bound to the canonical `/mcp` URI (RFC 8707). A Personal Access Token (`cmcp_`, hashed, optional expiry) is the non-OAuth fallback for clients that cannot do the dance.

This is the "keep your IdP, wrap it with a small minting AS" pattern that the MCP auth guidance recommends.

## Why not "just use Firebase for the OAuth"

Firebase Authentication is an end-user identity provider, not a generic OAuth authorization server for third-party clients. It does not implement DCR, an `/authorize` + consent + `/token` flow for external clients, AS metadata, or resource-indicator audience binding. The only token it issues is a **Firebase ID token**, and handing that to Claude is a downgrade on every axis that matters here:

| Property | Our minted ES256 JWT | Firebase ID token as the bearer |
|---|---|---|
| Audience bound to `/mcp` (RFC 8707) | yes | no, `aud` = the whole Firebase project |
| Scope (read-only `mcp:bank.read`) | yes | no, it is a full-app credential |
| Blast radius if the client leaks it | one read-only resource | the entire Firebase-authed API |
| Per-grant revoke (just this client) | yes (consent + refresh revoke) | no, `revokeRefreshTokens` nukes all the user's sessions |
| OAuth refresh-grant for the client | yes | no, refresh needs the Firebase SDK, not OAuth |
| DCR / authorize / consent | yes (built) | none; you build it anyway |

The audience point is the crux: a Firebase ID token is a general-purpose "this is user X in project Y" credential, so giving it to Claude grants Claude everything Firebase gates, not a scoped `/mcp` read token. Firebase custom tokens (`createCustomToken`) do not help either; they are for `signInWithCustomToken`, not a resource bearer, and cannot be verified with `verifyIdToken`. The one genuinely useful Firebase minting primitive, custom claims, we do not need: workspace is resolved server-side from the user row (D1: 1 user = 1 workspace) and baked into our JWT.

An independent "Securing your MCP server with Firebase Auth" production writeup lands on exactly this split: despite the title, the author mints their own (`ctpo_`) tokens for third-party clients and uses Firebase only to verify the human. Same conclusion, reached independently.

## Alternatives considered

1. **Firebase ID token as the MCP bearer.** Rejected: the table above (unbindable audience, over-scope, coarse revoke, no OAuth refresh). It also would not remove any AS work (still no DCR / authorize / consent in Firebase), so it is the worst of both.
2. **Managed OAuth-AS product** (Stytch, WorkOS, Auth0 / Okta, Descope, Clerk, or self-hosted Ory Hydra / Keycloak), keeping Firebase as the upstream login. Viable and the real alternative. Tradeoff: offloads AS maintenance (token rotation, security patches, dashboards, enterprise SSO/audit) at a per-MAU price plus a migration. Deferred, not rejected (see below).
3. **Self-built minting AS (chosen).** Small surface, zero per-MAU cost, already built, reviewed-to-zero, and e2e-proven. Cost: we own the AS code, including signing-key management.

## Consequences

- We own the signing key. Today it is a single static `MCP_OAUTH_SIGNING_JWK` (dev uses an ephemeral key). Hardening (KMS-backed signing + JWKS rotation with overlap) is tracked in issue **#133**, a pre-GA item.
- We own the OAuth surface area and its security posture. Mitigated by the staged review-to-zero build and the standards we already implement (PKCE, single-use hashed codes, refresh rotation + reuse-detection, aud-binding, consent revoke).
- Firebase remains the single human-identity authority, so there is no second password store and the login UX is unchanged.

## Revisit when

Adopt a managed AS (alternative 2) if any of these become true:
- The OAuth surface becomes a maintenance drag (signing-key ops, spec drift, new client quirks) that outweighs a per-MAU fee.
- We need enterprise SSO (SAML / OIDC federation), SCIM, or audit/compliance features we would otherwise have to build.
- Signing-key hardening (#133) plus rotation tooling grows into more than a small, well-understood module.

Until then: Firebase is the IdP, our thin server is the token-minting AS. "Use Firebase for auth" and "build our own AS" are not in tension; we do both, each where it belongs.
