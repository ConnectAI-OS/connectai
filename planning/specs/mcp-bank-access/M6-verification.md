# M6 verification plan (written alongside implementing)

> specToProvenPR stage M6, stacked on M5 (`feat/mcp-m6-connect-surface`). The in-app connect surface +
> Personal Access Token + status. No em dashes (CLAUDE.md).

## Scope (IN)
1. **PAT (pat.ts + McpAccessToken table):** user-issued, workspace-scoped, REVOCABLE bearer, stored
   HASHED (shown once at mint). Validated by the SAME resolveMcpPrincipal seam (JWT -> PAT -> dev),
   recognizable by the `cmcp_` prefix; stamps lastUsedAt. Routes (Firebase-authed, /access-tokens):
   mint / list / revoke. The non-OAuth fallback for CLIs / custom agents.
2. **Status:** listConsents (/connected-agents) now carries lastUsedAt + readCount per client from the
   M4 McpAccessLog (groupBy), and de-dupes by clientId.
3. **Web page (apps/web/.../ConnectAssistantPage):** the canonical /mcp URL + copy, per-client
   instructions (Claude "Add custom connector" + an mcp-remote snippet for token clients), PAT
   mint/list/revoke (token shown once), and the connected-agents status panel. Routed at /connect with
   a nav item.

## DEFERRED (further follow-ups, tracked)
A connector-directory listing (GTM); fail-closed-on-raw-egress audit + per-client rate-limit keying;
the niche tools (get_entity_history/as_of/find_stale/lookup_policy).

## Observable proof
- **Unit:** mintPat stores only the hash + returns plaintext once; resolvePatPrincipal (valid ->
  principal + lastUsedAt; non-PAT/unknown/revoked -> null); listPats omits the hash; revokePat scoped;
  resolveMcpPrincipal resolves a PAT; listConsents status (lastUsedAt + readCount + dedupe).
- **Web:** the page renders the MCP URL and mints a PAT, showing the plaintext once.
- **No regression:** M1-M5 + the apps/api suite stay green.

## Gate
PROOF (unit + web) + `/review` to zero + green. Open the M6 PR (the final stage) stacked on M5.
