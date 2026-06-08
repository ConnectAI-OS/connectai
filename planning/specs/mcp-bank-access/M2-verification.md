# M2 verification plan (written BEFORE implementing)

> specToProvenPR stage M2, stacked on M1 (`feat/mcp-m2-oauth` off `feat/mcp-m1-skeleton`). The full
> OAuth 2.1 authorization server (proxy-and-mint), so a real MCP client (Claude Desktop / claude.ai)
> connects by signing in, not by pasting a token. No em dashes (CLAUDE.md).

## Scope (IN)

ConnectAI is BOTH the OAuth 2.1 Authorization Server (proxy-and-mint) AND the Resource Server.
Firebase stays the user-auth IdP behind the AS; its ID token is never the MCP bearer (no passthrough).

1. **Token core (`apps/api/src/routes/mcp/oauth/`):**
   - A signing keypair (ES256). Private JWK from the Infisical vault (env `MCP_OAUTH_SIGNING_KEY_ID`),
     with a non-prod fallback to a generated/`.env.local` key. Public JWK published at
     `/.well-known/jwks.json`.
   - `mintAccessToken({ sub, workspaceId, clientId })`: a short-lived (~10 min) JWT, claims
     `iss=PUBLIC_BASE_URL`, `sub`, `workspace_id`, `aud=PUBLIC_BASE_URL/mcp` (RFC 8707), `scope`,
     `client_id`, `jti`, `exp`. (jose `SignJWT`.)
   - `verifyAccessToken(token)`: jose `jwtVerify` against the public JWK + assert `iss`, `exp`,
     `aud === canonical /mcp URI`, `scope` includes `mcp:bank.read`. Returns `{ workspaceId, sub,
     clientId }` (the SDK `AuthInfo` shape, workspace in `extra`).
   - Refresh tokens: opaque, stored HASHED (`McpRefreshToken`), rotated on use; reuse of a revoked
     token revokes the chain (chain-revocation can also land in M5, but rotation ships here).
2. **Discovery (`.well-known`):** RFC 9728 protected-resource metadata, RFC 8414 AS metadata, and
   `jwks.json`. Served via the SDK helpers where they fit (`mcpAuthMetadataRouter`) or hand-rolled.
   All allowlisted from the Firebase auth + entitlement hooks (extend `OPEN_PREFIXES` with
   `/.well-known`).
3. **DCR (RFC 7591):** `POST /mcp/oauth/register` persisting `McpOAuthClient { clientId, clientName,
   redirectUris, createdAt }`. Registration grants nothing until consent (confused-deputy guard).
4. **Authorize (`GET /mcp/oauth/authorize`):** validate `response_type=code`, known `client_id`,
   EXACT `redirect_uri`, PKCE `code_challenge`+`S256`, `resource` == canonical `/mcp`. Establish the
   Firebase identity (reuse `__session`; if absent, redirect into the web login with a `returnTo`).
   Render an UN-IFRAMEABLE consent screen (`X-Frame-Options: DENY`, CSP `frame-ancestors 'none'`)
   naming the client + scope + the raw-egress disclosure. On approve: write `McpConsent` + a
   single-use short-lived `McpAuthCode` (hashed, bound to PKCE challenge + redirect_uri + resource).
   A `__Host-` consent cookie; `state` single-use, set only after consent.
5. **Token (`POST /mcp/oauth/token`):**
   - `authorization_code`: verify code (unconsumed, unexpired), PKCE (`code_verifier` hashes to the
     stored `S256` challenge), exact `redirect_uri`, `resource`; consume (single-use); mint the
     access JWT + a refresh token.
   - `refresh_token`: validate + ROTATE (new refresh, revoke old); mint a fresh access JWT.
6. **RS verifier swap:** the `/mcp` handler resolves its principal via a single
   `resolveMcpPrincipal(prisma, bearer)` that tries the minted JWT first, then (NON-PROD ONLY) the M1
   dev token, so the dev/Inspector path keeps working. (M6's PAT plugs into this same seam.)
7. **Kill-switch `MCP_OAUTH_ENABLED`:** when not exactly `"true"`, the OAuth AS routes
   (`.well-known`, `register`, `authorize`, `token`) are not registered; `/mcp` + the dev token still
   work in non-prod. Mirrors `BILLING_ENABLED`.

New Prisma models: `McpOAuthClient`, `McpConsent`, `McpAuthCode`, `McpRefreshToken` (+ migration).

## DEFERRED (NOT M2)
The other primitives + `ask` (M3); `McpAccessLog` audit + raw/derived toggle + entitlement
re-application + rate limiting (M4); refresh reuse-detection chain revocation + consent-revocation UI
+ two-protocol conformance (M5); the in-app connect surface + PAT (M6).

## Observable proof

### Unit (hermetic, no DB/network where possible)
- **Token core:** mint then verify round-trips; a token with the WRONG `aud` is rejected; an expired
  token is rejected; a token missing `mcp:bank.read` scope is rejected; `workspace_id`/`sub`/`client_id`
  survive mint->verify; a token signed by a different key fails.
- **PKCE:** `S256(code_verifier) === code_challenge` verification accepts the matching verifier and
  rejects a wrong one; a `plain` challenge is rejected (S256 required).
- **DCR:** registration stores the client + redirect_uris; an authorize with an unknown client_id or
  a non-exact redirect_uri is rejected.
- **Auth code:** single-use (a second exchange of the same code fails); expiry honored; bound to the
  PKCE challenge + redirect_uri + resource (a mismatch fails).
- **Refresh:** rotation issues a new token and invalidates the old.
- **resolveMcpPrincipal:** a valid JWT resolves; an invalid/expired one falls through; the dev token
  resolves ONLY in non-prod; nothing resolves in prod without a valid JWT.
- **Discovery docs:** the PRM advertises `authorization_servers` + the canonical `resource`; the AS
  metadata advertises the endpoints + `code_challenge_methods_supported=["S256"]`.

### Integration (Docker pgvector; stacks on the M1 harness)
- The full grant over real HTTP: register -> authorize (with a stubbed/seeded Firebase session)
  -> consume code at `/token` with the PKCE verifier -> receive a JWT -> call `/mcp tools/call search`
  with the minted JWT and get passages. A wrong-`aud` token -> 401. The dev-token path still works in
  the test env.

### Live E2E (the user, on their machine, closes this)
- In Claude Desktop / claude.ai: "Add custom connector" -> `PUBLIC_BASE_URL/mcp` -> the browser opens
  the consent screen -> "Sign in to ConnectAI" -> approve -> the `search` tool appears and answers
  over the user's real workspace. A second client re-prompts consent. (This is the streamlined flow
  that replaces M1's `mcp-remote` + dev token.)

## Gate
PROOF (unit cores + the integration grant; the live Claude dance documented for the user) AND
`/review` to zero at every severity AND tests + CI green. Open the M2 PR (stacked on M1) and STOP for
human merge.

## Build order (vertical slices, each unit-tested before the next)
1. Token core (keys + mint + verify + `resolveMcpPrincipal`) + the verifier swap on `/mcp`.
2. Discovery `.well-known` + `jwks.json` + the hook allowlist + `MCP_OAUTH_ENABLED`.
3. Prisma models + DCR `register`.
4. `authorize` + consent screen + `McpConsent`/`McpAuthCode`.
5. `token` (authorization_code + refresh rotation).
6. Integration test (the full grant) + review-to-zero.
