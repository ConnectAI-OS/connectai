# DESIGN: Remote, OAuth-Authenticated, Read-Only MCP Server (Bank Access)

> Let a ConnectAI workspace owner connect their OWN external agent (Claude Desktop, Cursor, a
> custom agent) to query their information bank over MCP. The agent authenticates as them, is
> scoped to their workspace, and queries the governed-raw substrate to synthesize its own
> insights. READ-ONLY in this scope: no actions against source systems (action execution is a
> deferred follow-up spec). No em dashes (CLAUDE.md).

**Status:** approved design, pre-implementation. Feeds `specToProvenPR` (one stage = one proven PR).
**Author:** Joi Thorarensen. **Date:** 2026-06-06.
**Binding constraints:** `.claude/rules/database.md` (GOVERNED-RAW DEFAULT), `CLAUDE.md` (no em dashes).
**Protocol target:** MCP revision `2025-11-25` (current) with `2025-06-18` supported concurrently.
**SDK:** `@modelcontextprotocol/sdk` (TypeScript), pin a version (current `1.29.0`) and re-check auth
helper signatures before building.

---

## 0. Why this, why now

We have a working substrate: connected sources, governed-raw ingestion, and a reusable query layer
(`POST /query` -> `routeAndAnswer` -> classify -> tool bus -> compose -> faithfulness gate). The
information bank is valuable to the owner's OWN agent, not just to our in-app loop. MCP is the
standard way to expose that bank: the owner points Claude Desktop / Cursor / a custom agent at a
remote MCP server, authenticates once, and from then on their agent can retrieve and reason over
their workspace's data and cite it.

This is deliberately the READ half. The owner's task framed both halves ("access their data" +
"execute actions against individual systems"); we are shipping access first because it is lower risk
(no mutation, the governed-raw substrate already exists, the tool bus already serves these reads) and
because the action half needs its own approval-and-ledger design. The action MCP surface is a named
follow-up (§9).

### Product shape

- The owner adds a remote MCP server URL to their agent client.
- The client discovers our OAuth metadata, registers, and runs the OAuth 2.1 dance: the owner logs
  in with their existing ConnectAI (Firebase) identity and consents to this specific client reading
  their bank.
- Their agent then has a small set of MCP tools: granular retrieval **primitives** (`search`,
  `get_entity`, `structured_query`, `query_facts`, `whats_changed`, `list_sources`) PLUS a
  high-level **`ask`** that runs our full router/compose and returns a grounded, cited answer.
- Their agent composes its own multi-hop reasoning over the primitives, OR delegates a whole
  question to `ask`. Both are exposed (founder decision).

---

## 1. Decisions locked before design (founder)

These were settled in the requirements interview and are inputs, not open questions:

1. **Deliverable:** a design spec (this doc), not code.
2. **Hosting:** remote, OAuth-authenticated.
3. **Capability:** READ-ONLY. The agent can read info; it cannot take actions in this scope.
4. **Auth:** full OAuth 2.1, using the **proxy-and-mint** pattern. Firebase stays the user-auth IdP;
   our MCP-owned authorization layer, after Firebase login + per-client consent, mints a
   short-lived workspace-scoped JWT (`aud` = canonical MCP URI, `workspace_id` claim). The MCP
   endpoint is a pure OAuth 2.1 resource server validating that JWT. The Firebase ID token is NEVER
   passed through as the bearer (token passthrough is forbidden by the MCP spec).
5. **Tool surface:** expose BOTH the granular primitives AND the high-level `ask`.
6. **Payload:** return raw chunk text + citations/breadcrumbs; a per-workspace raw-vs-derived toggle
   (DEFAULT raw); document the boundary-crossing posture (raw leaves ConnectAI's governed zone into
   the user's own model provider).
7. **Audit:** every MCP call is audited (who/what/when + which chunk/breadcrumb IDs were returned +
   correlation id).
8. **Entitlement:** re-apply the existing `isWorkspaceEntitled` ($200/mo) gate in the MCP path.

---

## 2. Component architecture

### 2.1 One new route group inside `apps/api` (not a sibling app)

Mount the MCP surface as `createMcpRoutes(prisma)` registered in `buildServer()`
(`apps/api/src/index.ts`) as **raw Fastify routes** (like `registerOAuthRoutes` /
`registerBillingWebhook`), NOT through the typed `registerControllers` adapter.

Rationale:
- The entire value is reusing `recall()`, the tool bus (`dispatchQueryTool`), `routeAndAnswer`,
  `runWithWorkspace`, `isWorkspaceEntitled`, and the Prisma `$extends` RLS backstop. A sibling app
  would re-import or duplicate the whole application layer for no gain.
- MCP bearer auth is a different mechanism from the Firebase `createAuthHook` (it validates an
  MCP-minted JWT, not a Firebase ID token or `__session` cookie), so it cannot share the global
  `onRequest` auth hook. Raw routes let the MCP handler own its auth.
- The typed `defineRoute` adapter forces the `{ok,data}` envelope and 200/201 mapping; MCP needs
  JSON-RPC 2.0 bodies, in-band tool errors (`isError`), and `401 + WWW-Authenticate`. The adapter
  also hard-throws if `rateLimit` is set, which we need on these routes.

### 2.2 Coexistence with the existing hooks

Two `onRequest` hooks run before all routes today: `createAuthHook` (Firebase) and
`createEntitlementHook`. Keep both off the MCP paths:

1. **Firebase auth hook:** register the MCP routes with Fastify `config.authRequired = false` so the
   hook short-circuits (it reads `request.routeOptions?.config?.authRequired`). No edit to `auth.ts`.
2. **Entitlement hook:** it matches by path prefix (`OPEN_PREFIXES`). Add `/mcp` and `/.well-known`
   to that allowlist so it does not 403 a request that has no `request.auth.workspaceId` (MCP
   requests never populate `request.auth`). Entitlement is re-applied INSIDE the MCP handler against
   the JWT's `workspace_id` (§5), keeping `isWorkspaceEntitled` as the single source of truth while
   moving its invocation point.

This is the one small edit to existing middleware (extend `OPEN_PREFIXES` in
`apps/api/src/middleware/entitlement.ts`). Everything else is additive.

### 2.3 Request -> workspace -> tool-bus mapping

```
POST /mcp  (Streamable HTTP, JSON-RPC 2.0)
  -> SDK requireBearerAuth(verifier) validates the MCP JWT
       (signature, iss, exp, aud == canonical /mcp URI, scope contains mcp:bank.read)
  -> extract workspace_id + sub + client_id from validated claims   (NEVER from JSON-RPC params: SR-1)
  -> isWorkspaceEntitled(prisma, workspace_id)  -> MCP-shaped subscription-required error if false
  -> runWithWorkspace(workspace_id, () => {
         McpServer.handle(request)   // tools/list, tools/call
           -> tool handler builds AppContext { actor:{userId, workspaceId}, now, requestId: correlationId }
           -> dispatchQueryTool(ctx, toolName, args)   // primitives, through the bus
              OR routeAndAnswer(ctx, question)          // the `ask` tool
           -> append one McpAccessLog row (§6)
     })
```

`AppContext.actor.workspaceId` is set from the JWT claim, exactly as the Firebase hook sets it from
`User.workspaceId`. `dispatchQueryTool` binds `workspaceId` onto the envelope out-of-band and the bus
asserts workspace equivalence (`withWorkspaceAuth`); the registry's `ForbiddenSchemaFieldError` bars
`workspaceId` from any `inputSchema`, and `validateAndStripInput` strips unknown keys. So a
client-supplied workspace in tool args is structurally impossible to honor: **SR-1 (scope injection)
holds end to end with zero new enforcement code.**

### 2.4 Transport: stateless, JSON responses

Use `StreamableHTTPServerTransport` with `enableJsonResponse: true` and
`sessionIdGenerator: undefined` (stateless). A read-only synchronous bank has no server-initiated
messages, so GET-for-SSE returns 405. Each POST is independently authenticated by its bearer, which
also makes horizontal scaling trivial. Required transport guards:
- **Validate the `Origin` header** on every request, 403 on bad (DNS-rebinding defense; MCP MUST).
- Honor the **`MCP-Protocol-Version`** header; support `2025-11-25` and `2025-06-18`; 400 on an
  unsupported explicit value; assume `2025-03-26` if absent (per spec).

---

## 3. The OAuth 2.1 component (proxy-and-mint)

ConnectAI is BOTH the OAuth Authorization Server (AS, proxy-and-mint) AND the Resource Server (RS).
Firebase stays the user-auth IdP behind the AS; it is never exposed to the MCP client and its ID
token is never the bearer (no token passthrough).

Canonical server URI throughout: `${PUBLIC_BASE_URL}/mcp` (the single Streamable HTTP endpoint),
reusing `publicBase()` / `PUBLIC_BASE_URL`. That URI is the OAuth `aud` value and the RFC 8707
resource indicator. `PUBLIC_BASE_URL` is mandatory in prod (already enforced by `publicBase`); a
forged `Host` must never poison the audience.

### 3.1 Discovery endpoints (`.well-known`, allowlisted from both hooks)

- `GET /.well-known/oauth-protected-resource` (RFC 9728, RS metadata; SDK `mcpAuthMetadataRouter`):
  advertises `resource = ${PUBLIC_BASE_URL}/mcp`, `authorization_servers = [${PUBLIC_BASE_URL}]`,
  `scopes_supported = ["mcp:bank.read"]`, `bearer_methods_supported = ["header"]`.
- `GET /.well-known/oauth-authorization-server` (RFC 8414, AS metadata): `authorization_endpoint`,
  `token_endpoint`, `registration_endpoint` (DCR), `code_challenge_methods_supported = ["S256"]`
  (PKCE mandatory), `grant_types_supported = ["authorization_code","refresh_token"]`,
  `scopes_supported`.
- `GET /.well-known/jwks.json`: the public JWK for token-signature verification.
- On any missing/invalid token the RS returns `401` with
  `WWW-Authenticate: Bearer resource_metadata="${PUBLIC_BASE_URL}/.well-known/oauth-protected-resource"`
  (SDK `requireBearerAuth({ resourceMetadataUrl })`).

### 3.2 Client registration: DCR with a closed-mint guardrail

Support **RFC 7591 Dynamic Client Registration** (the path Claude Desktop / MCP Inspector exercise
today) via the SDK registration handler, persisting clients in a new `McpOAuthClient` table. Treat
registration as **untrusted until consent**: registration alone grants nothing; a token is only ever
minted after an interactive Firebase login + explicit per-client consent (§3.4); `redirect_uri` is
stored at registration and later matched EXACTLY (no wildcards). Open DCR is therefore not an abuse
vector for data access. Client ID Metadata Documents (CIMD, the `2025-11-25` recommended alternative)
are the forward path as client support matures (§8), not v1. Add a registration rate limit.

### 3.3 Authorize endpoint -> Firebase login -> consent

`GET /mcp/oauth/authorize` (raw route, `authRequired:false`; runs its own browser-session check):

1. Validate `response_type=code`, `client_id` (must exist in `McpOAuthClient`), exact `redirect_uri`
   match, `code_challenge` + `code_challenge_method=S256` present (PKCE mandatory), and `resource`
   (RFC 8707) present and equal to the canonical `/mcp` URI.
2. Establish the human identity by reusing the existing Firebase browser session: if `__session` is
   absent/invalid, redirect into the existing web login flow with a `returnTo` back to this authorize
   URL (mirror `safeReturnTo` from the connector OAuth route). After login, resolve
   `User.authSubjectId -> { userId, workspaceId }` (the 1:1 mapping `resolveAuth` uses).
3. Render an **un-iframeable consent screen** (`X-Frame-Options: DENY`, CSP `frame-ancestors 'none'`)
   naming the specific client (`client_name`, `redirect_uri`), the scope (`mcp:bank.read`,
   read-only), and the **raw-egress disclosure** (§7). Consent is explicit per client: a brand-new
   `client_id` always re-prompts even with an active Firebase session (confused-deputy mitigation).
   Any change to `redirect_uri` or scope forces re-consent.
4. On approval, write a consent record and a single-use authorization code.

Consent/login uses a `__Host-`prefixed cookie (`Secure; HttpOnly; SameSite=Lax; Path=/`), distinct
from the app's `__session`; the connector flow's `oauth_state` cookie is the precedent. The `state`
value is single-use, short-lived, and set ONLY after consent.

### 3.4 Consent registry + authorization code

New tables:
- `McpConsent { id, workspaceId, userId, clientId, scope, redirectUri, createdAt, revokedAt? }` (the
  per-client grant; revocation surface for M5).
- `McpAuthCode { codeHash, clientId, workspaceId, userId, redirectUri, codeChallenge, scope,
  resource, expiresAt (~60s), consumedAt? }` (single-use, short-lived, bound to the PKCE challenge +
  exact `redirect_uri` + `resource`; created ONLY after consent).

### 3.5 Token endpoint -> mint the workspace-scoped JWT

`POST /mcp/oauth/token` (raw route, `authRequired:false`):

- `grant_type=authorization_code`: verify the code exists, is unconsumed and unexpired; verify PKCE
  (`code_verifier` hashes to the stored `code_challenge`); verify `redirect_uri` exact match; verify
  `resource`. Consume the code (single-use). Then mint:
  - **Access token (JWT)**, signed by an MCP-owned asymmetric key (ES256/RS256): claims
    `iss = ${PUBLIC_BASE_URL}`, `sub = <MCP-internal user id>`, `workspace_id`,
    `aud = ${PUBLIC_BASE_URL}/mcp` (RFC 8707 audience binding), `scope = "mcp:bank.read"`,
    `client_id`, short `exp` (~10 min), `jti`. The Firebase ID token is never embedded.
  - **Refresh token**: opaque, stored hashed in `McpRefreshToken { tokenHash, clientId,
    workspaceId, userId, scope, expiresAt, rotatedFrom?, revokedAt? }`, longer-lived (~30 days).
- `grant_type=refresh_token`: validate, then **rotate** (issue a new refresh token, revoke the old;
  reuse of a revoked token revokes the whole chain) because MCP clients are public clients. Mint a
  fresh short-lived access JWT.

### 3.6 Signing-key storage + the RS verifier

- The JWK private key lives in the **Infisical vault** under `cred_<id>` (the established secrets
  convention; never DB/env plaintext). `MCP_OAUTH_SIGNING_KEY_ID` env points at the vault key.
- The RS verifier (passed to the SDK `requireBearerAuth`) validates signature against the published
  JWK, `iss`, `exp`, `aud == canonical /mcp URI` (rejects a token minted for any other audience: the
  token-reuse / confused-deputy defense), and that `scope` includes `mcp:bank.read`. On success it
  yields `{ workspace_id, sub, client_id, jti }` to the handler.

### 3.7 SDK helpers vs custom

| Concern | SDK helper | ConnectAI-owned |
|---|---|---|
| Streamable HTTP transport | `StreamableHTTPServerTransport` | -- |
| Tool registration / list / call | `McpServer.registerTool` | tool handlers (map to bus / router) |
| RS bearer middleware | `requireBearerAuth({ verifier, requiredScopes, resourceMetadataUrl })` | the JWT `verifier` |
| RFC 9728 PRM router | `mcpAuthMetadataRouter` | the metadata values |
| AS / proxy scaffolding | `ProxyOAuthServerProvider` + `mcpAuthRouter` | mint logic, consent UI, Firebase->workspace mapping, code/refresh stores, PKCE + RFC 8707 validation, audience binding |

### 3.8 Kill-switch

`MCP_OAUTH_ENABLED` env (mirrors `BILLING_ENABLED`). When not exactly `"true"`, `createMcpRoutes` is
not registered (or returns 404) so the surface ships dark and is enabled by config, not a code change.

---

## 4. The tool surface

All tools set `annotations: { readOnlyHint: true, openWorldHint: false }`. Annotations are hints, not
enforcement; read-only is ENFORCED because every exposed tool is a `kind:"QUERY"` body and no action
tool is ever registered into the MCP toolset. `inputSchema` / `outputSchema` are JSON Schema 2020-12.
Workspace scope is never an input field on any tool (SR-1).

### 4.1 Exposed primitives (6 of the 9 bus tools) + `ask`

| MCP tool | Maps to | Why |
|---|---|---|
| `search` | `dispatchQueryTool(ctx, "semantic_search", {query, topK?, sourceTypes?, dateFrom?, dateTo?})` | Core raw-substrate retrieval; raw passages + breadcrumbs |
| `get_entity` | `dispatchQueryTool(ctx, "get_entity", {entityId?|name?})` | One entity's current derived view |
| `structured_query` | `dispatchQueryTool(ctx, "structured_query", {...})` | Counts / aggregates / rankings |
| `query_facts` | `dispatchQueryTool(ctx, "query_facts", {...})` | Precise current-fact lookup |
| `whats_changed` | `dispatchQueryTool(ctx, "whats_changed", {since, until?})` | Transaction-time deltas |
| `list_sources` | NEW thin handler reading `ProviderConnection` (provider + status + `lastSyncAt`, reusing the privacy-safe select: provider/status only, never `accountLabel`) | What is connected and how fresh |
| `ask` | `routeAndAnswer(ctx, question)` | High-level convenience: classify -> dispatch -> compose -> faithfulness gate |

Deferred to a follow-up (§9): `get_entity_history`, `as_of`, `find_stale`, `lookup_policy`. Each needs
its own output-schema + audit-shape review; keeping v1 to 6 primitives + `ask` is the tighter
shippable surface.

`list_sources` is not a bus tool today, so it is a new thin read handler (still inside
`runWithWorkspace`, still RLS-scoped) and gets its own per-read audit row directly (§6).

### 4.2 Why both primitives and `ask` (the tradeoff, recorded)

- **Primitives only** would force the agent to compose its own retrieval for every simple question
  and would mean OUR side never synthesizes; but it gives the agent full multi-hop control and pushes
  synthesis tokens onto the agent's own model.
- **`ask` only** would make their agent a pass-through to our router/compose: no multi-hop reasoning,
  no custom ranking, no interleaving our data with the agent's other tools mid-thought, and our
  gateway pays the synthesis cost.
- **Both** (the decision): the agent delegates a whole question to `ask` OR composes the primitives
  itself. This is also the idiomatic MCP shape (small composable tools + one escape hatch). Cost
  note: primitives push synthesis onto the agent's model; `ask` runs our gateway model, a metered
  cost to watch under the entitlement plan.

### 4.3 Output payloads

- **`search`**: MCP `content[]` with a `text` summary block, `structuredContent`
  `{ passages: [{ chunkId, text, score, sourceType, occurredAt }], citations:[...] }`, and one
  `resource_link` block per breadcrumb (`{ provider, externalId, permalink }`). The RAW body rides
  `passages[].text` (which is `Chunk.rawText`), honoring the raw-default decision. `outputSchema` is
  the grounded contract.
- **`ask`**: `structuredContent` matching `RoutedResult`
  `{ answer, citations:[{statement, breadcrumb}], freshness, coverage, declined, reason? }`, with
  `citations[].statement` being DERIVED text and `resource_link` blocks per breadcrumb. `ask` already
  runs the faithfulness gate and the indirect-prompt-injection delimiter defense in `router.ts`, so
  it is the "safe" tool for agents that do not want to handle raw.
- Tool-level failures are surfaced **in-band** as MCP tool errors (`isError: true`), never as
  JSON-RPC protocol errors, mirroring `router.ts`'s clean-decline posture (no raw error text leaks).

### 4.4 Raw-vs-derived toggle (default raw)

New per-workspace column `Workspace.mcpRawEgress Boolean @default(true)` (governed-raw default). Read
it ONCE per request inside the MCP handler (under `runWithWorkspace`) and thread a `rawEgress` flag
into the tool handlers:
- `rawEgress = true` (default): `search` returns `passages[].text` (RAW `Chunk.rawText`).
- `rawEgress = false`: `search` returns only the DERIVED `citations[].statement` and suppresses
  `passages[].text` (raw body dropped before it crosses the boundary). `ask` is unaffected (it
  composes derived answers; its raw evidence stays server-side).

The toggle is read in the handler, not in the tool body, so the same `semantic_search` bus tool
serves both the in-loop `/query` path (always raw) and the MCP path (toggle-gated). The
boundary-crossing posture note (§7) is rendered on the consent screen and as a one-time `text`
annotation on the first `search` response. **Prod gate:** see §7 and §8.2.

---

## 5. Entitlement re-application

`isWorkspaceEntitled(prisma, workspace_id)` is re-applied INSIDE the MCP handler (the entitlement
hook allowlists `/mcp`). On failure, return an MCP-shaped subscription-required tool/JSON-RPC error
(not the Fastify 403 the web path returns). `isBillingEnabled()` still governs: with billing off
(the default), every workspace is entitled and the MCP surface is open to any authenticated owner.
The single predicate stays the source of truth on the web path, the loop, and now MCP.

---

## 6. The per-read audit surface (NEW)

### 6.1 Decision: a dedicated `McpAccessLog` table, not `ActionLedgerEntry`, not the bus audit middleware

- `ActionLedgerEntry` requires `connectionId` (non-null) and `approvedByUserId` (non-null) and is an
  append-only, per-workspace hash-chained, advisory-locked WRITE-action ledger. A read has no
  connection and no approver. Forcing reads into it pollutes the action chain, contends on the
  per-workspace write lock on every retrieval, and conflates "what the agent did to source systems"
  (nothing, read-only) with "what it read."
- The tool-bus audit middleware (`makeWithAudit`) already appends a ledger row per bus dispatch, and
  our primitives go through the bus, so those reads WILL produce redacted `ActionLedgerEntry` rows as
  a side effect. That is not the audit we want: it lacks the returned chunk/breadcrumb IDs, the MCP
  `client_id`, and the correlation id, and `ask`'s sub-dispatches scatter across multiple rows. We do
  not rely on it. (We may later make MCP-initiated bus calls skip the action-ledger append to avoid
  chain noise; v1 leaves it, the redacted rows are harmless.)

### 6.2 `McpAccessLog`

```
McpAccessLog {
  id            cuid
  workspaceId   String     // RLS-scoped; @@index
  sub           String     // the JWT subject (the user)
  clientId      String     // the MCP client (Claude Desktop / Cursor / custom)
  tool          String     // search | ask | get_entity | ...
  argsRedacted  Json       // reuse each tool's persistence.input redactor (e.g. [REDACTED:search-query])
  returnedIds   Json       // the chunkIds + breadcrumb ids actually returned off-platform
  rawEgress     Boolean    // whether raw bodies actually crossed the boundary this call
  correlationId String     // == the JWT jti or a per-request uuid; threaded as AppContext.requestId
  outcome       String     // SUCCESS | DECLINED | ERROR
  occurredAt    DateTime   @default(now())
  @@index([workspaceId])
  @@index([correlationId])
}
```

- **One row per MCP tool call**, written in the handler after the tool returns, inside
  `runWithWorkspace` (RLS-enforced `workspaceId`). `ask`'s internal multi-step dispatch produces
  exactly one `McpAccessLog` row (the user-facing call), not N.
- **Args redaction reuses the existing tool `persistence.input` redactors**
  (`redactToolInputForPersistence`), consistent with the action-ledger posture.
- **`returnedIds` is the governed-raw egress receipt**: exactly which `Chunk`/breadcrumb IDs left
  ConnectAI's zone, for which client, satisfying `database.md` §7 "access audit on raw reads."
- No hash chain in v1 (this is read-provenance, not a tamper-evident financial ledger). If
  tamper-evidence is later required, add a `prevHash/integrityHash` chain on the read log (not the
  action ledger). Tracked in §8.

---

## 7. Data-boundary posture (governed-raw egress)

Returning `Chunk.rawText` through MCP is a NEW egress surface beyond our own loop: the raw crosses
into whatever model the owner's client runs (Anthropic / OpenAI / a local model we do not control).
This is the owner's deliberate, consented choice over their OWN data, and the governed-raw posture
(`database.md` §1) is exactly "retention you control, one-tap purgeable," not "we never hold your
raw." Controls:
- **Disclosure:** the consent screen states that raw content can be sent to the client's model
  provider; the first `search` response carries a one-time posture note.
- **Toggle:** `Workspace.mcpRawEgress` (default raw; derived-only when off).
- **Receipt:** `McpAccessLog.returnedIds` + `rawEgress` record every raw chunk that left.
- **Isolation:** every result is scoped to the token's `workspace_id` (RLS), never a client-supplied
  workspace; no cross-tenant retrieval.

**Prod precondition (open, founder to confirm):** `database.md` §5 makes encryption-at-rest with key
separation a prod precondition for the first production durable-raw write. Recommendation: gate prod
raw-egress (`mcpRawEgress=true` taking effect in prod) on that same encryption-at-rest milestone;
until it lands, default `false` (derived-only) in prod while keeping `true` the documented intent and
the dev default. See §8.2.

---

## 8. Risks / open questions

### 8.1 Resolved by design
- **Confused deputy / token replay:** per-client consent before any mint, exact `redirect_uri`
  match, single-use short-lived `McpAuthCode` created only post-consent, `__Host-` consent cookie,
  un-iframeable consent UI, `aud`-binding (a `/mcp` token cannot be replayed at any other surface).
- **SR-1 scope injection:** workspace is bound from the JWT, never from tool args; the registry +
  bus strip/forbid a `workspaceId` input field.
- **Token passthrough:** the Firebase ID token is never the bearer; we mint our own.
- **DCR abuse:** registration grants nothing without interactive consent; add a registration rate
  limit; CIMD is the forward path.

### 8.2 Open (need a decision before or during build)
1. **Prod raw-egress gate** (§7): does the encryption-at-rest go-live gate also gate `mcpRawEgress`
   in prod? Recommendation: yes (default derived-only in prod until encryption-at-rest lands).
   **Founder confirm.**
2. **Rate-limit values:** no rate-limit infra exists (the typed adapter hard-throws on `rateLimit`).
   MCP is on raw routes, so add `@fastify/rate-limit` scoped to `/mcp` + `/mcp/oauth/*`, keyed by
   `client_id`+`workspace_id` for `/mcp` and by IP for the unauthenticated OAuth endpoints. Open:
   the per-minute budgets, and whether `ask` (which fans out to multiple LLM calls) needs a tighter
   budget than the primitives.
3. **Token lifetimes:** access ~10 min, refresh ~30 days rotated. Confirm, and whether refresh is
   bound to more than `client_id`.
4. **Two protocol revisions:** confirm SDK negotiation covers `2025-11-25` + `2025-06-18` in
   stateless `enableJsonResponse` mode (conformance tests in M5).
5. **`McpAccessLog` tamper-evidence:** v1 is a plain append log. Add a hash chain only if compliance
   later requires it.
6. **Consent re-prompt scope:** re-prompt on `redirect_uri` OR scope change for an existing
   `client_id` (recommended), not just on a new `client_id`.

---

## 9. Out of scope (named follow-ups)

- **Action execution over MCP** (the other half of the owner's original request): an MCP surface that
  lets the agent take governed, approved actions against source systems. Needs its own
  approval-and-ledger design (it WOULD write `ActionLedgerEntry`), a mutating-tool consent/scope
  model (`mcp:bank.act` distinct from `mcp:bank.read`), and per-action authorization. Deferred.
- **The deferred primitives** `get_entity_history`, `as_of`, `find_stale`, `lookup_policy`.
- **CIMD** (Client ID Metadata Documents) as a DCR alternative.
- **Consent-management UI** (revoke a client) beyond the `McpConsent.revokedAt` column (lands in M5).
- The DB-level items already tracked as issues: RLS policies (#120), right-to-delete/retention
  (#121), `rawText` column encryption (#122).

---

## 10. Phased, independently-shippable stages (feeds specToProvenPR)

Each stage = one proven PR, each demonstrably exercisable from MCP Inspector or Claude Desktop.

### M1 - RS skeleton + Streamable HTTP + one tool behind a static dev token
- **Scope:** `createMcpRoutes(prisma)` in `buildServer`; `/mcp` raw route with
  `StreamableHTTPServerTransport` (stateless, JSON); Origin validation; `MCP-Protocol-Version`
  handling; the entitlement/Firebase-hook allowlist edit. ONE tool (`search`) wired to
  `dispatchQueryTool(ctx, "semantic_search", ...)` under `runWithWorkspace`. Auth = a static dev
  bearer (`MCP_DEV_TOKEN`, gated on `isNonProdEnv()`, fail-closed in prod like the
  `COBRAIN_DEV_STUB_ACT` backdoor guard) mapping to a fixed dev workspace.
- **Proof:** MCP Inspector connects to `/mcp` with the dev token; `tools/list` shows `search`;
  `tools/call search` returns raw passages + `resource_link` breadcrumbs for a seeded dev workspace.
- **Deps:** none.

### M2 - OAuth AS proxy-and-mint + consent + `.well-known` + DCR/PKCE/RFC8707
- **Scope:** the three `.well-known` endpoints + `jwks.json`; DCR (`McpOAuthClient`);
  `/mcp/oauth/authorize` (Firebase login reuse + un-iframeable consent + `McpConsent`);
  `/mcp/oauth/token` (PKCE + RFC 8707 validation, mint workspace-scoped JWT, refresh rotation);
  signing key in vault; swap the M1 static token for `requireBearerAuth({ verifier })` validating the
  minted JWT (`aud`, `scope`, `workspace_id`). `MCP_OAUTH_ENABLED` kill-switch.
- **Proof:** Claude Desktop / Inspector runs the full dance (DCR -> browser consent -> Firebase login
  -> approve -> token minted), then `search` works under the minted token. A wrong-`aud` token is
  rejected (401 + `WWW-Authenticate`). A second `client_id` re-prompts consent.
- **Deps:** M1.

### M3 - Full primitive surface + `ask`
- **Scope:** add `get_entity`, `structured_query`, `query_facts`, `whats_changed`, `list_sources`,
  and `ask` (-> `routeAndAnswer`). Output schemas + `resource_link` citations; `readOnlyHint` /
  `openWorldHint` on all.
- **Proof:** in Claude Desktop, the agent autonomously calls `ask` ("what changed this week?") and
  the primitives, returning grounded, cited answers; `list_sources` shows connected providers +
  freshness.
- **Deps:** M2.

### M4 - Per-read audit + raw/derived toggle + entitlement gate + rate limiting
- **Scope:** `McpAccessLog` + one-row-per-call write (reusing tool redactors, capturing
  `returnedIds`/`correlationId`/`clientId`); `Workspace.mcpRawEgress` read per request and threaded
  into `search`; re-apply `isWorkspaceEntitled` inside the handler; `@fastify/rate-limit` on `/mcp`
  + `/mcp/oauth/*`; raw-egress disclosure block on first `search`; prod raw-egress gate per §7/§8.2.
- **Proof:** every call writes an `McpAccessLog` row with the returned chunk IDs; `mcpRawEgress=false`
  makes `search` derived-only; an unentitled workspace's token is rejected with subscription-required;
  exceeding the rate limit returns 429.
- **Deps:** M3.

### M5 - Hardening + consent management (optional follow-on)
- **Scope:** refresh-token reuse-detection chain revocation; consent revocation surface
  (`McpConsent.revokedAt` + a settings endpoint/UI); two-protocol-revision conformance tests
  (`2025-11-25` + `2025-06-18`); optionally the deferred primitives.
- **Proof:** revoking a client's consent immediately fails its next `tools/call`; replaying a rotated
  refresh token revokes the chain.
- **Deps:** M4.

### M6 - In-app "Connect your assistant" surface + PAT + status
- **Scope:** a web-app page (`apps/web`) that owns the connect journey (section 12): the canonical
  `/mcp` URL with a copy button, per-client instructions (Claude Desktop, claude.ai, Cursor,
  ChatGPT, custom), and (pre-M2 / for non-OAuth clients) a generated `mcp-remote` snippet. A
  Personal Access Token surface (new `McpAccessToken { tokenHash, workspaceId, userId, scope, label,
  lastUsedAt, revokedAt }`) to mint/list/revoke a workspace-scoped, revocable bearer validated by the
  SAME RS verifier as the OAuth JWT. A connection-status panel reading `McpAccessLog` (last-used,
  read count) plus a one-click test-connection probe.
- **Proof:** in the running app, a user mints a PAT, pastes the generated snippet into a client, the
  status panel shows the connection + a read after a query, and revoking the PAT fails the next call.
- **Deps:** M2 (the RS verifier the PAT plugs into), M4 (`McpAccessLog` for status). The
  instructions/URL UI can ship before M2; the PAT validation rides M2's verifier.

---

## 11. Critical files (implementation pointers)

- `apps/api/src/index.ts` - register `createMcpRoutes`, kill-switch, hook ordering.
- `apps/api/src/middleware/entitlement.ts` - allowlist `/mcp` + `/.well-known`; the
  `isWorkspaceEntitled` predicate re-applied inside the handler.
- `apps/api/src/middleware/auth.ts` - the `authRequired:false` short-circuit seam (no edit needed).
- `apps/api/src/application/services/query/router.ts` - `routeAndAnswer` for `ask`.
- The `dispatchQueryTool` seam every primitive uses (query tool-bus binding).
- `apps/api/src/routes/oauth/.../authorize.ts` + `request-origin.ts` - the raw-route OAuth +
  state-cookie + `publicBase` precedent to mirror for the AS.
- `packages/database/.../schema.prisma` - add `McpOAuthClient`, `McpConsent`, `McpAuthCode`,
  `McpRefreshToken`, `McpAccessLog`, and `Workspace.mcpRawEgress`. The `ActionLedgerEntry` model
  confirms why reads need a separate table.
- `packages/tool-bus/src/stages/audit.ts` - the redactor (`redactToolInputForPersistence`) reused for
  `McpAccessLog.argsRedacted`.

---

## 12. Streamlining: connecting an assistant (UX)

The M1 dev path (a static `MCP_DEV_TOKEN`, the `mcp-remote` stdio bridge, a hand-edited client config,
a manually-looked-up workspace id) is DEV-ONLY scaffolding. The user-facing experience is built to
remove all of it, in this order of leverage:

- **Native OAuth connector (M2), the headline.** In Claude (Desktop + claude.ai) and other MCP
  clients, the user adds ONE URL (the canonical `/mcp`) and the client's built-in "Add custom
  connector" runs the OAuth dance: browser opens, "Sign in to ConnectAI" (Firebase), consent,
  done. No token, no bridge, no config file. The minted token carries `workspace_id`, so the user
  never sees or sets it. This alone removes nearly all the M1 friction.

- **In-app "Connect your assistant" surface (M6).** A page in the ConnectAI web app that OWNS the
  journey instead of leaving the user to hunt in their client's settings: (a) the canonical connector
  URL with a copy button, (b) detect/ask the client (Claude Desktop, claude.ai, Cursor, ChatGPT,
  custom) and render the exact one-step instruction, (c) before M2 / for non-OAuth clients, generate
  the `mcp-remote` config snippet, (d) after connection, show status (below). It pays off before M2
  (the snippet path) and after (the URL + a "you're connected" confirmation).

- **Personal Access Token fallback.** For clients without native remote-MCP / OAuth (CLIs, custom
  agents), a user-issued, workspace-scoped, REVOCABLE PAT minted from the connect page, with a
  generated `mcp-remote` snippet. It is the production cousin of M1's `MCP_DEV_TOKEN`: a real bearer
  the RS verifier accepts (scope `mcp:bank.read`, `aud`-bound), stored hashed, listed + revocable
  in-app. Distinct path from OAuth; both resolve to the same workspace-scoped principal.

- **Connection status + test (rides M4 `McpAccessLog`).** The connect page shows "Claude connected,
  last queried 2m ago, N reads today" from `McpAccessLog`, plus a one-click "test connection" probe.
  Removes the "is it even working?" anxiety, acute on an empty workspace.

- **Connector directory listing (GTM dependency, not a build stage).** Getting ConnectAI into
  Anthropic's curated connector directory turns "paste a URL" into "click ConnectAI." Tracked as a
  go-to-market dependency.

- **One-click deep-link (investigate, unconfirmed).** If Claude exposes a URL scheme to prefill the
  connector dialog, an "Add to Claude" button on the connect page. Confirm the mechanism exists
  before committing to it.

Net: the structural friction is removed by M2 (OAuth) + M3 (`ask`, so the user asks in natural
language) + M4 (status data) + M5 (consent management). M6 adds the single user-facing surface that
ties it together, plus the PAT fallback for the long tail OAuth cannot reach.
