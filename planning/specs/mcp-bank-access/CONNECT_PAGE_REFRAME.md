# DESIGN: Reframe the /connect page around OAuth (MUI-style config, login-on-connect)

> Status: approved design (2026-06-08), ready for implementation planning. Extends
> `planning/specs/mcp-bank-access/DESIGN.md` (the M1 to M6 build). No em dashes (CLAUDE.md);
> use commas, colons, periods, or parentheses.

## 1. Problem

The shipped `/connect` page ("Connect your assistant", `apps/web/src/features/connect/ConnectAssistantPage.tsx`)
presents two auth paths at equal weight: the OAuth flow (paste URL, sign in, approve) and a manual
Personal Access Token (PAT) flow. Three concrete problems:

1. **Wrong default.** The only copyable client config hardcodes
   `--header Authorization:Bearer <token>`, which forces the manual-PAT path and defeats OAuth.
   `mcp-remote` and native remote-MCP clients run the OAuth browser dance themselves, so the hero
   config should carry no token.
2. **Confusing information architecture.** The manual PAT section is as prominent as OAuth, so the
   page reads as "you must create a token by hand," when most users should never touch a PAT.
3. **Fragile error handling.** A single failed status fetch (`GET /access-tokens` or
   `GET /connected-agents`) sets a page-level error banner, making the whole page look broken even
   though the connect instructions need no API. This is what produced the observed
   "Request failed with status 404" banner.

The desired experience (founder direction, 2026-06-08): expose per-client configuration the way
MUI's MCP docs do (`https://mui.com/material-ui/getting-started/mcp/`, stacked copyable blocks per
client), and let the OAuth login window that opens when the client starts be the sole source of the
agent's auth in the happy path. PAT stays only as a headless fallback.

## 2. Goals and non-goals

**Goals**
- OAuth is the unmistakable primary path: add server, a sign-in window opens, approve, done. No
  token to copy in the happy path.
- MUI-style per-client setup: stacked, copyable, client-specific config blocks.
- A successful OAuth connect is observable on the page without polling infrastructure.
- PAT demoted to a collapsed "Advanced / headless clients" section, capability preserved.
- The page never looks broken when the status APIs are unreachable: connect instructions always
  render; only the API-backed sections degrade.

**Non-goals**
- No backend auth changes. The OAuth AS, the MCP resource server, `McpConsent`, `McpAccessToken`,
  and the `/connected-agents` + `/access-tokens` routes are unchanged. This is a web-surface reframe
  plus graceful-degradation wiring.
- Not removing PAT. (Considered and rejected for now: OAuth already covers Claude, Cursor, and
  CLI-via-`mcp-remote`; PAT earns its place only for genuinely headless or static-header clients, so
  it is kept but demoted.)
- The prod 404 itself is a deploy/rollout issue (see section 6), tracked separately from this
  surface change.

## 3. Page structure

The page is rebuilt as four sections. Sections 1 and 2 are static (no API dependency). Sections 3
and 4 are API-backed and degrade independently.

### Section 1: Connect your AI assistant (hero, static)
- One-line pitch.
- The MCP server URL with a copy button: `${apiBaseUrl}/mcp`.
- A short "how it works" line: add the server to your client; when it starts, a ConnectAI sign-in
  window opens; approve read-only access for this workspace; nothing to copy, no token to manage.

### Section 2: Per-client setup (static, MUI-style stacked copyable blocks)
Each block is client-specific and copyable. **All hero blocks are tokenless.** Default client set:
- **Claude (Desktop / claude.ai):** Settings, Connectors, Add custom connector, paste the URL, the
  sign-in window opens, approve. (Native remote MCP, no bridge.)
- **Cursor / VS Code / Windsurf:** a tokenless `mcpServers` JSON block pointing at the URL.
- **Claude Code (CLI):** the `claude mcp add` one-liner; OAuth opens in the browser.
- **Any other client (bridge):** `npx -y mcp-remote ${apiBaseUrl}/mcp` with no `--header`;
  `mcp-remote` runs OAuth.

Implementation note: the exact per-client snippet syntax (Cursor/VS Code JSON shape, the
`claude mcp add --transport http` form) must be verified against each client's current docs during
implementation rather than assumed. The IA above is fixed; the literal strings are verified at build
time.

### Section 3: Connected agents (API-backed: `GET /connected-agents`)
- Lists agents that completed OAuth (from `McpConsent`, enriched with `McpAccessLog` usage), with
  revoke.
- **Connect confirmation (no polling infra):** refetch on `window` focus. When the user tabs back
  from approving in their client, the newly connected agent appears automatically.
- Empty state: "Agents you connect will appear here once they sign in."

### Section 4: Advanced, Personal access tokens (API-backed, collapsed by default)
- Behind a disclosure labeled for headless / no-browser clients (CI, server cron).
- Keeps mint, list, revoke, the once-shown token, and expiry selection unchanged.
- The `--header Authorization:Bearer <token>` config snippet lives here only, and only here.

## 4. Error handling and graceful degradation

This is the fix for the scary banner and a hard requirement, not a nicety.

- The page-level error banner is removed. Connect instructions (sections 1 and 2) are pure static
  content and always render regardless of API state.
- The two status fetches are decoupled and independently fault-tolerant: a failure of
  `/connected-agents` shows a soft inline notice inside section 3 only; a failure of `/access-tokens`
  shows a soft inline notice inside section 4 only. One failing does not blank or error the other,
  and neither touches sections 1 and 2.
- Action-level errors (mint failed, revoke failed) surface inline next to that action, not at page
  scope.

## 5. Components and data flow

- One page component, `ConnectAssistantPage`, composed of four section components so each section
  owns its own loading/error state and can be reasoned about independently:
  - `ConnectHero` (static): URL + copy + how-it-works.
  - `ClientSetup` (static): the stacked per-client blocks; a small data table of
    `{ client, kind: 'native' | 'json' | 'cli' | 'bridge', snippet }` drives rendering so adding a
    client is a data edit, not new markup.
  - `ConnectedAgents` (fetches `/connected-agents`, owns its empty/error/refetch-on-focus).
  - `AdvancedTokens` (fetches `/access-tokens`, collapsed disclosure, owns mint/list/revoke).
- `CopyButton` is reused as-is.
- No new API calls or shapes. Existing `apiRequest` against `/connected-agents`, `/access-tokens`,
  `POST /access-tokens`, `/access-tokens/:id/revoke`, `/connected-agents/:clientId/revoke`.

## 6. Out of scope but linked: the prod 404

The observed "Request failed with status 404" is a deploy/rollout symptom, not a bug in this surface.
The M5/M6 routes are registered unconditionally (`apps/api/src/index.ts:179,182`, outside the
`MCP_OAUTH_ENABLED` kill-switch) and merged to main in PR #154 (merge commit `1af9700`, 2026-06-08).
If the page still 404s, the API revision serving traffic predates those routes (the rollout did not
swap the running image). Confirmation: the failing request's response body is JSON
`{"ok":false,"error":{"code":"not_found",...}}` (Fastify ran, route missing in the running build,
so redeploy/pin the API to `1af9700`) rather than an edge HTML 404 (proxy routing). Tracked in the
work list as a deploy verification, separate from the web reframe. The graceful-degradation work in
section 4 ensures this class of failure never blanks the page again.

## 7. Testing

- Static sections render with no API available (mock both status fetches as rejecting): sections 1
  and 2 present, no page-level banner, sections 3 and 4 show their own inline notices.
- `/connected-agents` resolving with agents renders the list with revoke; empty resolves to the
  empty-state copy.
- Refetch-on-focus: dispatching a `focus` event triggers a re-fetch of `/connected-agents`.
- Advanced section is collapsed by default; expanding reveals mint/list and the `--header` snippet;
  minting shows the once-only token; revoke calls the revoke route.
- Per-client blocks copy the exact (verified) snippet string.
