# S14 Implementation Plan: Shared agent-connect UI (single source of truth)

> specToProvenPR stage. One PR into `plan/oss-selfhost-console`. TDD. Corrects S11's design miss.

**Goal:** the console Agents page and the web connect flow render the SAME agent-token UI from `@connectai/ui`, matching the design language. S11's `AgentTokensPage` hand-rolled raw MUI (copy button, code surface, token rows, mint form, date format) that already existed in `apps/web/src/features/connect` and belonged in the shared package. This extracts those into `@connectai/ui` (MUI + `palette` tokens, exactly like the proven `ConnectionHealth`/`AnswerView`), then has BOTH apps compose them.

**Architecture (settled by recon):** Both apps wrap in a MUI `ThemeProvider` with `createConnectAITheme` and already render shared MUI components (`ConnectionHealth`, `AnswerView`) styled purely via the `palette` object (NO app CSS vars). The new components follow that pattern. The one gap is a monospace token: the shared theme defines sans but not mono (console uses `--con-mono`, web uses `--font-mono`), so add a `fontMono` token to `@connectai/ui` and reference it from shared components (app-agnostic, no `var(--*)`). The token list/mint/revoke data path uses the existing injected `UiApiClient` seam, extended with access-token methods (each app implements them over its own `apiRequest`).

## Files

### New in `@connectai/ui` (packages/ui)
- **Modify** `src/theme/tokens.ts` — add a `fontMono` family token.
- **Create** `src/lib/format.ts` — `when(iso)`, `expiryNote(expiresAt)` (lift from apps/web `connect/format.ts`).
- **Create** `src/primitives/CopyButton.tsx` — MUI button, "Copy" -> "Copied" state, non-secure-context fallback (no silent fail), `palette`-styled.
- **Create** `src/primitives/CodeSnippet.tsx` — mono code surface (`palette.bg.sunken` + `fontMono`) with an optional built-in `CopyButton`. For tokens + the MCP client config.
- **Create** `src/feature/AccessTokensPanel.tsx` — the mint/list/revoke UI: explainer, mint form (label + ttl select), one-time minted reveal (CodeSnippet + Copy + "shown once"), token-list rows with Revoke. Uses the injected client + the primitives + `format`. Race discipline (mountedRef + monotonic load + busy guard) as before but now in one shared place.
- **Modify** `src/client/UiApiClient.tsx` — extend the contract: `listAccessTokens()`, `createAccessToken({label, ttlDays})`, `revokeAccessToken(id)`; export `UiAccessToken`/`UiMintedAccessToken` types.
- **Modify** `src/index.ts` — export the new primitives, feature, format helpers, types.

### Console (apps/selfhost-console)
- **Create** `src/components/PageHeader.tsx` — extract the duplicated "Operate"-label + h1 + description header into one component (kills the `monoChip` copy across pages); used by the Agents page.
- **Modify** `src/services/uiClient.ts` — implement the three access-token methods (over the existing `access-tokens.ts` / `apiRequest`).
- **Rewrite** `src/features/agents/AgentTokensPage.tsx` — now a thin composition: `<PageHeader title="Agents"/>` + a `<CodeSnippet>` for the MCP endpoint/client-config + `<AccessTokensPanel/>` (client from the provider). Remove the hand-rolled MUI internals + the local `when`/`monoChip`/copy logic.
- **Update** the Agents page test to the thinner surface (the panel's behavior is now tested in `@connectai/ui`).

### Web (apps/web) - de-dupe (single source of truth)
- **Modify** `src/services/...` UiApiClient impl — implement the access-token methods (over web's `apiRequest`).
- **Replace** `src/features/connect/AdvancedTokens.tsx` usage with `<AccessTokensPanel/>` (delete or thin AdvancedTokens). Replace `CopyButton`/`Snippet` usages (ClientSetup, ConnectedAgents) with the shared `@connectai/ui` `CopyButton`/`CodeSnippet`; keep web's `format.ts` re-exporting the shared helpers (or update call sites). Keep the connect page coherent.
- Keep apps/web's existing connect tests green (update the AdvancedTokens test to the shared panel; the panel's own behavior is covered in `@connectai/ui`).

## Tests
- `@connectai/ui`: `CopyButton` (copy + fallback), `CodeSnippet` (renders value + copy), `format` (when/expiryNote), `AccessTokensPanel` (mint reveal-once, list, revoke, error toast, ttl=Never->null, busy guard) with a mock client.
- console: `AgentTokensPage` renders the header + endpoint snippet + panel, injects the client.
- web: connect-flow tests green; the panel swap does not regress.

## Verification plan (before code)
- **Hermetic:** the `@connectai/ui` component tests above (the panel behavior moves here).
- **Live, BOTH apps:** boot the self-host stack -> console Agents page mints/reveals/revokes via the shared panel and looks consistent with Connections/Ask (Playwright screenshot vs ConnectionsPage). Boot the web dev stack (or render the connect route) -> the connect page's token section uses the shared panel and still mints/revokes + looks coherent with its siblings (Playwright). Screenshot both for the design-fidelity check.

**Gates:** `/review` to zero (correctness, testing, design-fidelity, plus a design-implementation-reviewer pass comparing the rendered Agents page to the Connections/Ask design language); apps/web full suite stays green; typecheck + lint across `@connectai/ui` + both apps. `/cso` N/A (UI; the auth/egress surface is unchanged from S11).
