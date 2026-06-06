# M1 verification plan (written BEFORE implementing)

> specToProvenPR stage M1, off `epic/mcp-bank-access`. RS skeleton + Streamable HTTP + one
> read-only `search` tool behind a static dev token. The proof is decided here, before code, so the
> implementation exposes the seams this plan needs to observe. No em dashes (CLAUDE.md).

## Scope (IN, M1 only)

1. **`@modelcontextprotocol/sdk`** added to `apps/api`.
2. **`registerMcpRoutes(app, prisma)`** mounting `POST /mcp` as a raw Fastify route (NOT the typed
   `defineRoute` adapter), wired into `buildServer()`. The route is `config.authRequired:false` so the
   Firebase `createAuthHook` short-circuits; `/mcp` added to the entitlement hook `OPEN_PREFIXES`.
3. **Streamable HTTP transport**, stateless (`sessionIdGenerator: undefined`), JSON responses
   (`enableJsonResponse: true`). `GET /mcp` returns 405. Origin validated (403 on a disallowed
   Origin). `MCP-Protocol-Version` honored (support `2025-11-25` + `2025-06-18`).
4. **One tool, `search`**, `annotations: { readOnlyHint:true, openWorldHint:false }`, wired to
   `dispatchQueryTool(ctx, "semantic_search", args)` under `runWithWorkspace`. Output = raw passages
   (`passages[].text`) + one `resource_link` per breadcrumb + `structuredContent`.
5. **M1 auth = a static dev bearer** (`MCP_DEV_TOKEN`), resolvable ONLY when `isNonProdEnv()`, mapping
   to a fixed dev workspace. Boot refuses if `MCP_DEV_TOKEN` is set outside a dev env (mirror the
   `COBRAIN_DEV_STUB_ACT` backdoor guard in `assertNoBackdoorEnvInProd`). No OAuth in M1 (that is M2).

## DEFERRED (NOT M1)
OAuth AS / `.well-known` / DCR / PKCE / minted JWT (M2); the other primitives + `ask` (M3);
`McpAccessLog` audit + raw/derived toggle + entitlement re-application + rate limiting (M4);
consent management + two-protocol conformance (M5).

## The observable signal (the proof, exact)

Run the dev stack (`npm run dev:stack`) with a workspace that has ingested governed-raw chunks (the
existing live-Gmail dev workspace, or a seeded one). Set `MCP_DEV_TOKEN` + `NODE_ENV=development`.
Then, against the RUNNING api on `http://127.0.0.1:4000`:

1. **initialize** (MCP handshake):
   `POST /mcp` with a JSON-RPC `initialize` request, `Authorization: Bearer $MCP_DEV_TOKEN`,
   `Accept: application/json, text/event-stream`, `MCP-Protocol-Version: 2025-11-25`,
   `Origin: http://127.0.0.1` (an allowed origin).
   EXPECT: HTTP 200, a JSON-RPC result with `serverInfo` and a `tools` capability.
2. **tools/list**:
   EXPECT: a result whose `tools[]` contains exactly one entry `name:"search"` with
   `annotations.readOnlyHint === true` and an `inputSchema` carrying `query` (and `topK`,
   `sourceTypes`, `dateFrom`, `dateTo`), and NO `workspaceId` field (SR-1).
3. **tools/call `search`** with `{ "query": "<a phrase known to be in the seeded data>" }`:
   EXPECT: `isError` falsy; `structuredContent.passages` non-empty; each passage has `chunkId` +
   `text` (the RAW `Chunk.rawText`); `content[]` includes >=1 `resource_link` whose `uri` is the
   breadcrumb permalink. Capture the raw JSON response.

### Independent cross-check (required)
The tool result must match reality, not just our code's assumptions. Cross-check the returned
`passages[].chunkId` set against a DIRECT, hand-written path that does not go through the MCP route:
- a `scripts/dev/` probe that calls `recall(workspaceId, { query }, prisma, embedder)` directly and
  prints the chunkIds, AND
- a raw SQL count: `SELECT count(*) FROM "Chunk" c JOIN "Episode" e ON ... WHERE e."workspaceId" = $ws`
  to confirm the workspace actually has chunks and the search is hitting them.
The MCP `tools/call` chunkIds must be a subset of what `recall` returns directly for the same query.
If they diverge, M1 is not proven.

### Negative checks (also observed in the running app)
- `POST /mcp` with NO bearer (and with a WRONG bearer) -> `401` with a `WWW-Authenticate: Bearer`
  header (the RS-unauthorized shape, even though full OAuth is M2).
- `POST /mcp` with a disallowed `Origin` header -> `403` (DNS-rebinding guard).
- `GET /mcp` -> `405`.
- Boot the server with `MCP_DEV_TOKEN` set and `NODE_ENV=production` -> process refuses to start
  (the backdoor-in-prod guard), observed as a non-zero exit + the guard error.

## Unit / integration tests (green is necessary, NOT sufficient)

- **mcp/dev-token**: resolves the configured token to the dev workspace ONLY under `isNonProdEnv()`;
  returns null for a wrong token; returns null in prod even with a correct token.
- **mcp/tool mapping**: the `search` MCP handler maps a `dispatchQueryTool` success to the
  `{ content, structuredContent }` envelope (raw passages + resource_link breadcrumbs); maps a
  dispatch error to an in-band `isError:true` tool result (no raw error text leak), mirroring
  `router.ts`'s clean-decline posture.
- **mcp route (integration, supertest/inject)**: initialize -> tools/list -> tools/call happy path
  against `buildServer()` with a stubbed embedder + a seeded throwaway DB (the governed-raw
  integration-test harness pattern, run from `apps/api`); plus the 401 / 403-origin / 405 / boot-guard
  negatives. SR-1: a `tools/call` that smuggles `workspaceId` in args is stripped/ignored (the bus
  forbids the field), the call still scopes to the token's workspace.

## Gate
PROOF (the running-app handshake + the independent recall cross-check + the four negatives) AND
`/review` returns zero at every severity AND the api + tool-bus + database suites are green and CI
passes. Then open the M1 PR into `epic/mcp-bank-access` and STOP for human merge.
