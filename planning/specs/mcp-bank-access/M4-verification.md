# M4 verification plan (written BEFORE implementing)

> specToProvenPR stage M4, stacked on M3 (`feat/mcp-m4-audit`). Per-read audit + raw/derived toggle +
> entitlement re-application + rate limiting + the prod raw-egress gate. No em dashes (CLAUDE.md).

## Scope (IN)
1. **`McpAccessLog`** (new tenant table) + migration: one row per MCP tool call. `returnedIds` is the
   governed-raw egress receipt; `argsRedacted` reuses the tool-bus persistence redactors;
   `correlationId` = the per-call requestId; `outcome` = SUCCESS|ERROR. `ask`'s internal multi-step
   dispatch produces ONE row.
2. **`Workspace.mcpRawEgress`** (default true) + the prod gate: the EFFECTIVE rawEgress =
   `workspace.mcpRawEgress AND (isNonProdEnv() OR MCP_RAW_EGRESS_PROD_ENABLED === "true")`, so prod is
   derived-only until the encryption-at-rest milestone flips the env (spec section 7/8.2). Read once
   per /mcp request, threaded into `search`: when false, `search` returns DERIVED text
   (citations[].statement) and suppresses the raw `passages[].text`.
3. **Entitlement**: re-apply `isWorkspaceEntitled(prisma, workspace_id)` inside the /mcp handler
   (the entitlement hook allowlists /mcp); an unentitled workspace's call is rejected MCP-shaped.
4. **Rate limiting**: `@fastify/rate-limit` scoped to `/mcp` + `/mcp/oauth/*`, keyed by client+workspace
   (/mcp) / IP (oauth).
5. **Raw-egress disclosure**: a one-time posture note on the first `search` response when raw is on.

## DEFERRED (NOT M4)
Consent-revocation UI + refresh reuse-detection (M5); the in-app connect surface + PAT (M6).

## Observable proof
- **Unit:** resolveRawEgress (the prod gate truth table); the audit row builder (returnedIds extracted
  from the result, argsRedacted via the redactor, outcome, correlationId); the audit wrapper writes one
  row per call and never throws out of the handler; toSearchToolResult derived-only mode suppresses raw
  text; isMcpRawEgressProdEnabled.
- **App (grant.app.test extension / a new audit.app.test):** a `tools/call search` writes one
  McpAccessLog row with the returned chunk ids + rawEgress flag; an unentitled workspace's /mcp call is
  rejected; with mcpRawEgress=false the search result carries no raw passage text; rate-limit returns
  429 past the budget.
- **No regression:** M1-M3 suites stay green.

## Gate
PROOF (unit + app) + `/review` to zero + green. Open the M4 PR stacked on M3 and continue to M5.
