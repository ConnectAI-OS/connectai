# S11 Implementation Plan: Connect your agents (PAT path) in the self-host console

> **For agentic workers:** specToProvenPR stage. One PR into `plan/oss-selfhost-console`. TDD. Steps use `- [ ]`.

**Goal:** A self-host operator can mint a read-only Personal Access Token in the operator console and use it so an external agent queries the company brain over the already-built `POST /mcp` server, with NO Firebase and NO billing.

**Architecture:** Pure reuse. The MCP server (`POST /mcp`), PAT auth (`cmcp_` bearer), and the `/access-tokens` routes already exist and are registered unconditionally (`apps/api/src/index.ts:245,257`). Entitlement is open in self-host (`BILLING_ENABLED` unset -> `isWorkspaceEntitled` returns true, `packages/database/src/entitlement.ts:52`). So S11 is: a new **Agents** page in `apps/selfhost-console` that lists/mints/revokes PATs via the existing routes (using the cookie-authed `apiRequest`), plus a **"Connect your agents"** section in `SELF_HOSTING.md`. No backend change, no compose change.

**Scope boundary (D1 split):** S11 ships the headless **PAT** path only. Enabling the browser **OAuth** flow (`MCP_OAUTH_ENABLED=true`) is a separate stage (S11b) because proving it requires the authorize -> console-login(`returnTo`) -> consent -> token loop under local auth, a distinct and larger proof surface. S11 must not set the flag.

**Tech stack:** Vite + React + MUI + `@connectai/ui`, `@/services/api` `apiRequest`, react-router v7, Vitest + Testing Library (console), the existing API test harness (`app.inject`) for the cross-cutting auth proof.

---

## File structure

- **Create** `apps/selfhost-console/src/features/agents/AgentTokensPage.tsx` — the Agents page (default export). Lists tokens (GET), mints (POST, shows `cmcp_` once + copy), revokes (POST `/:id/revoke`). MUI + Swiss-grid header like AskPage; race discipline (mountedRef + AbortController); errors via Snackbar.
- **Create** `apps/selfhost-console/src/features/agents/AgentTokensPage.test.tsx` — component tests (mock `apiRequest`).
- **Create** `apps/selfhost-console/src/services/access-tokens.ts` — typed thin wrappers over `apiRequest`: `listAccessTokens()`, `createAccessToken({label, ttlDays})`, `revokeAccessToken(id)`, plus the `AccessToken` type. (Keeps the page declarative + unit-testable.)
- **Create** `apps/selfhost-console/src/services/access-tokens.test.ts` — wrapper unit tests (path/method/body/response mapping).
- **Modify** `apps/selfhost-console/src/App.tsx` — add `{ path: "agents", element: <AgentTokensPage /> }` under `RequireAuth`.
- **Modify** `apps/selfhost-console/src/components/AppShell.tsx` — add `{ label: "Agents", to: "/agents" }` to the Operate nav section.
- **Create** `apps/api/test/mcp/pat-local-auth.integration.test.ts` — the cross-cutting proof-as-test: under `AUTH_MODE=local`, a cookie-authed operator can mint a PAT, the `cmcp_` token authenticates `POST /mcp` (tools/list + tools/call), and a revoked token gets 401. (No Firebase.)
- **Modify** `SELF_HOSTING.md` — new "Connect your agents" section + a troubleshooting row.

---

## Task 1: Access-token service wrappers (console)

**Files:** Create `apps/selfhost-console/src/services/access-tokens.ts` + `.test.ts`.

Contract (from `apps/api/src/routes/mcp/oauth/pat.ts`):
- `GET /access-tokens` -> `{ ok, data: { tokens: AccessToken[] } }`, `AccessToken = { id, label, lastUsedAt, createdAt, revokedAt, expiresAt, readCount }`.
- `POST /access-tokens` body `{ label: string, ttlDays?: number|null }` -> `201 { ok, data: { id, label, token } }` (`token` is `cmcp_...`, shown once).
- `POST /access-tokens/:id/revoke` -> `{ ok, data: { revoked: boolean } }`.

- [ ] **Step 1: Write failing tests.** Mock `apiRequest`; assert `listAccessTokens()` calls `GET /access-tokens` and returns `.data.tokens`; `createAccessToken({label:"ci", ttlDays:90})` POSTs that body to `/access-tokens` and returns `.data`; `revokeAccessToken("id1")` POSTs `/access-tokens/id1/revoke` and returns `.data.revoked`.
- [ ] **Step 2: Run, verify red.** `npm test -w @connectai/selfhost-console -- access-tokens` -> FAIL (module missing).
- [ ] **Step 3: Implement** the wrappers over `apiRequest<{ ok: boolean; data: ... }>` (the console's `apiRequest` already sends `credentials: "include"`; the cookie is the credential, no Bearer).
- [ ] **Step 4: Run, verify green.**
- [ ] **Step 5: Commit** `feat(selfhost-console): access-token service wrappers`.

## Task 2: AgentTokensPage (console UI)

**Files:** Create `AgentTokensPage.tsx` + `AgentTokensPage.test.tsx`.

Behavior: a Swiss-grid "Operate / Agents" header; an explainer (read-only token for your agents to query the brain over `POST /mcp`); a create form (label required, ttl select 30/90/365/never); a table of existing tokens (label, created, last used, expiry/revoked, Revoke button); on mint, a one-time `cmcp_` reveal panel with copy-to-clipboard and a "you will not see this again" caveat; errors to a Snackbar; race discipline (mountedRef + AbortController) and a busy guard on submit/revoke.

- [ ] **Step 1: Write failing tests** (mock the Task-1 service): renders the empty state + form; submitting a label calls `createAccessToken` and reveals the returned `cmcp_...` once; the list renders tokens from `listAccessTokens`; clicking Revoke calls `revokeAccessToken` and refreshes; a create error shows the toast; the mint reveal is gone after dismiss/refresh.
- [ ] **Step 2: Run, verify red.**
- [ ] **Step 3: Implement** the page (default export), matching AskPage's MUI + `var(--con-mono)` header, `data-testid` conventions, mountedRef/AbortController, Snackbar error split.
- [ ] **Step 4: Run, verify green.**
- [ ] **Step 5: Commit** `feat(selfhost-console): Agents page to mint/revoke read-only agent tokens`.

## Task 3: Route + nav

**Files:** Modify `App.tsx`, `AppShell.tsx`.

- [ ] **Step 1: Write failing test** in an `App.routes.test.tsx` (or extend an existing routing test): asserts a `/agents` route exists under `RequireAuth` and the nav has an "Agents" item. (If no routing test exists, add a minimal render test that navigates to `/agents` and finds the page title.)
- [ ] **Step 2: Run, verify red.**
- [ ] **Step 3: Implement** the route entry + nav item (Operate section, after Ask).
- [ ] **Step 4: Run, verify green** + full console suite green.
- [ ] **Step 5: Commit** `feat(selfhost-console): route + nav for the Agents page`.

## Task 4: Cross-cutting auth proof-as-test (API)

**Files:** Create `apps/api/test/mcp/pat-local-auth.integration.test.ts`.

This is the regression lock for the spec's core claim, runnable in CI (no Firebase, no browser).

- [ ] **Step 1: Write the test.** With `AUTH_MODE=local`: provision a workspace + local operator + signed `__session`; `POST /access-tokens` with the cookie (same-origin) -> 201 `cmcp_...`; call `POST /mcp` `tools/list` with `Authorization: Bearer cmcp_...` -> 200 with the tool catalog (`search`, `ask`, ...); `POST /mcp` `tools/call search` -> a valid JSON-RPC result envelope; `revoke` the PAT; the same `POST /mcp` -> 401. Assert no Firebase env is required.
- [ ] **Step 2: Run, verify** it drives the real handlers (red first if a gap exists, e.g. cookie-on-POST for `/access-tokens` under local mode; the S7 same-origin exception should already permit it, confirm).
- [ ] **Step 3: Fix any gap** surfaced (e.g. if `/access-tokens` is not reachable by cookie under local mode, that is a real S11 finding to fix at the seam, not in the test).
- [ ] **Step 4: Green.**
- [ ] **Step 5: Commit** `test(api): PAT mint + MCP call + revoke under local auth (no Firebase)`.

## Task 5: Runbook "Connect your agents"

**Files:** Modify `SELF_HOSTING.md`.

- [ ] **Step 1:** Add a top-level "Connect your agents" section after "Connecting data sources": what the agent endpoint is (`POST /mcp`, read-only, RLS + governed-raw egress scoped, JSON-RPC 2.0); mint a PAT in the console Agents page; a copy-paste example calling `POST /mcp` with `Authorization: Bearer cmcp_...` (tools/list + tools/call `search`); revoke = instant cutoff; a note that the full browser OAuth flow for third-party agent apps is available behind `MCP_OAUTH_ENABLED` (advanced, see S11b/the mcp-bank-access design). No em dashes.
- [ ] **Step 2:** Add a troubleshooting row (mint returns 403 `subscriptionRequired` -> `BILLING_ENABLED` is set to true; unset it for self-host).
- [ ] **Step 3: Commit** `docs(selfhost): Connect your agents (mint a PAT, call POST /mcp)`.

---

## Verification plan (written before implementation; specToProvenPR step 2)

**Observable proof in the running stack (the booted self-host instance, AUTH_MODE=local, no Firebase):**

1. **UI mint:** Log into the console, open **Agents**, mint a token labeled `cto-agent`. EXPECT: a `cmcp_...` value revealed exactly once with a copy button.
2. **Headless agent call:** From outside the browser, `curl -s -X POST http://localhost:4000/mcp -H "Authorization: Bearer cmcp_..." -H 'Content-Type: application/json' -d '{"jsonrpc":"2.0","id":1,"method":"tools/list"}'`. EXPECT: 200 with the read-only tool catalog (proves the minted token authorizes an agent with zero Firebase). Then `tools/call` `search` -> a valid JSON-RPC result envelope.
3. **Revoke cutoff:** Revoke the token in the UI; repeat the `curl`. EXPECT: 401 (proves revoke is real).
4. **Independent cross-check:** the `McpAccessLog` table gains one row per `POST /mcp` call (hand `SELECT count(*)` before/after matches the number of calls), proving the call hit the real audited path, not a stub.
5. **No-data honesty (if brain is empty):** `tools/call search` returns a valid empty result, not a 500 (the auth path is what S11 proves; grounded retrieval with data is already proven by the brain's own suite). If feasible, seed one episode so `search` returns a grounded hit + breadcrumb.

**Stop conditions:** if `POST /access-tokens` 403s under local auth (entitlement or CSRF), or `POST /mcp` rejects a valid `cmcp_` token, that is a real backend gap to fix at the seam before proceeding (do not paper over in the test).

**Gates:** `/review` (correctness, security, api-contract, testing) to ZERO; `/cso` (OWASP + STRIDE) on the token-mint + MCP-egress surface with zero Critical/High; full console + api suites + CI green. Then open the PR `--base plan/oss-selfhost-console` with the captured proof, and merge into the epic per granted authority.
