# M3 verification plan (written BEFORE implementing)

> specToProvenPR stage M3, stacked on M2 (`feat/mcp-m3-tools`). The full read-only primitive surface
> + the high-level `ask`, so the owner's agent can compose its own retrieval OR delegate a whole
> question. No em dashes (CLAUDE.md).

## Scope (IN)
Add MCP tools (all `readOnlyHint:true`, `openWorldHint:false`, no workspaceId field, SR-1):
- `get_entity`, `query_facts`, `whats_changed`, `structured_query`: each maps to
  `dispatchQueryTool(ctx, "<bus tool>", args)`. REUSE the existing bus zod schemas
  (getEntitySchema, queryFactsSchema, whatsChangedSchema, structuredQuerySchema) as the MCP
  inputSchema (DRY + already SR-1-clean).
- `ask`: a `{ question: string }` tool wrapping `routeAndAnswer(ctx, question)` (classify -> dispatch
  -> compose -> faithfulness gate). Returns the grounded answer + citations.
- `list_sources`: a new thin handler reading `ProviderConnection` (provider + status only, NEVER
  accountLabel, the connections-controller privacy chokepoint), workspace-scoped under
  runWithWorkspace.

Result mapping: a generic `toGenericToolResult(label, result)` (structuredContent = the tool payload
+ a text summary + resource_link citations from each citation's breadcrumb) for the primitives; a
`toAskResult` for the RoutedResult shape (answer text + citation links). A thrown dispatch is caught
and clean-declined (the same boundary guarantee as M1's search).

## DEFERRED (NOT M3)
McpAccessLog audit + raw/derived toggle + entitlement re-application + rate limiting (M4); the niche
tools get_entity_history/as_of/find_stale/lookup_policy; consent UI (M5); the in-app surface (M6).

## Observable proof
- **Unit:** toGenericToolResult maps an ok tool result to structuredContent + resource_link citations
  and an err/throw to the generic in-band error (no internal leak); toAskResult maps a RoutedResult
  (answer + citations); makeQueryToolHandler binds the principal (SR-1) + dispatches the right bus
  tool; list_sources returns provider+status only (no accountLabel) and is workspace-scoped.
- **App (real HTTP, in-memory prisma, extends grant.app.test or a new tools.app.test):** with a
  minted JWT, `tools/list` shows all of search/get_entity/query_facts/whats_changed/structured_query/
  list_sources/ask, each readOnlyHint; a `tools/call ask` and a primitive return a mapped result
  (using an injected dispatch / fake data, no pgvector).
- **No regression:** the M1/M2 suites stay green.

## Gate
PROOF (unit + the app-level tools/list + a tools/call) + `/review` to zero (4 lenses) + green. Open
the M3 PR stacked on M2 and continue to M4 (no merge; the whole stack merges into the epic at the end).
