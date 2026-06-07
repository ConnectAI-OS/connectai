# M5 verification plan (written BEFORE implementing)

> specToProvenPR stage M5, stacked on M4 (`feat/mcp-m5-hardening`). Hardening: refresh reuse-detection
> chain revocation, the consent-management API (backs M6's UI), and two-protocol conformance. No em
> dashes (CLAUDE.md).

## Scope (IN)
1. **Refresh reuse-detection (codes.ts):** rotateRefreshToken now distinguishes a REVOKED token
   (reuse, the OAuth-security-BCP compromise signal) from unknown/expired. On reuse of a revoked
   token it revokes the WHOLE family (all non-revoked McpRefreshToken for that workspace+user+client)
   and refuses. Normal rotation is unchanged.
2. **Consent-management API (new typed controller):** GET /connected-agents lists the workspace's
   McpConsent rows (clientId, clientName, scope, createdAt, revokedAt); POST
   /connected-agents/:clientId/revoke sets McpConsent.revokedAt AND revokes that client's refresh
   tokens. Firebase-authed (req.auth.workspaceId). This makes the M4 consent-active gate + the consent
   screen's "revoke at any time" promise actionable.
3. **Two-protocol conformance:** a test that initializes the MCP server with BOTH 2025-06-18 and
   2025-11-25 and asserts each negotiates successfully.

## DEFERRED (NOT M5)
The in-app connect surface + PAT (M6); the niche tools (get_entity_history/as_of/find_stale/
lookup_policy); fail-closed-on-raw-egress audit + per-client rate-limit keying (further hardening,
tracked).

## Observable proof
- **Unit:** rotateRefreshToken: normal rotation still works; reuse of a revoked token revokes the
  family (a sibling active token is revoked) and returns null; unknown/expired still return null
  without a family sweep. The revoke-consent service sets revokedAt + sweeps the client's refresh
  tokens.
- **App:** GET /connected-agents returns the workspace's consents; POST .../revoke flips revokedAt +
  a subsequent refresh for that client is rejected (ties to the M4 consent gate); the MCP server
  initializes under both protocol revisions.
- **No regression:** M1-M4 suites stay green.

## Gate
PROOF (unit + app) + `/review` to zero + green. Open the M5 PR stacked on M4 and continue to M6.
