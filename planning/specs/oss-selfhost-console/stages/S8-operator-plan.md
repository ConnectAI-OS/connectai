# S8 plan: operator surfaces (health dashboard + connect-everything + Ask query bar)

_Stage S8 of the oss-selfhost-console epic. Branch `stage/s8-operator`. Owner: engineering._
_Implements TASK-10 (health dashboard), TASK-9 (connect-everything), TASK-11 (Ask query bar). REQ-U2/U3/U4/E2/E3/E4/E5/S2/S3/W2/W3, REQ-O3/O4; AC-3/AC-4/AC-5._

No em dashes (CLAUDE.md). Conventions: bundler/extensionless TS, the console's `@/`-aliased patterns, `@connectai/ui` theme + injected `UiApiClient`, the S3 inference guard (never ping/hit the ConnectAI gateway), and the S7 review's cancelled/mountedRef + poll-lifecycle discipline (a stable `shouldPoll` boolean drives a single interval; every async setState is guarded by `mountedRef`).

These are FRONTEND-ONLY surfaces. Every backend endpoint S8 needs already exists and ships in the console's generated client: `getComponentHealth` (S4), `listConnections` / `connectGranola` / `connectGitHub` / `connectDiscord` / `disconnectConnection` (M5a + connector-platform), the OAuth `/oauth/:provider/authorize` flow (F4), `answerQuestion` (POST /query), and `getConfig` (runtime config). No API, OpenAPI, or schema changes. `openapi:check` is unaffected.

## 1. Health dashboard (TASK-10, REQ-U2/S2/W3; AC-4) — `features/health/HealthPage.tsx`

Consume `getComponentHealth()` (GET /health/components). The endpoint always returns 200; a failing component is reported `down` with a named `detail` (never a 500), so the page renders the report, not an error.

- Overall status banner: the report `status` (`ok` / `degraded` / `down`), text-labelled ("All systems operational" / "Degraded" / "Down"), with a glyph + semantic color (NOT color-only, design-brief accessibility / C-3).
- Per-component rows for `database`, `migrations`, `vault`, `inference`, `connectors`. Each row: component name, a status token with THREE distinct states (ok / degraded / down) carrying BOTH a glyph and a text label, the named `detail` cause (monospace), and `latencyMs` when present (monospace, "12 ms").
- A killed dependency renders `down` with its `detail` as the named cause (AC-4). `inference` carries the mode in its detail, reinforcing the operator's own-inference posture.
- Manual Refresh button + light auto-poll (~5s) via a single stable interval (`shouldPoll` always-true while mounted, torn down on unmount). `mountedRef` guards every setState; the in-flight fetch is `AbortSignal`-cancelled on unmount/refetch so a late resolve is a no-op. `checkedAt` shown as a "last checked" stamp.
- Accessibility: an `aria-live="polite"` region announces the overall status on change; each status token has a text label, not color alone; a `<table>`/row structure with headers.
- Errors: a transport failure (the whole request rejects, not a component-down) shows a plain-language retry alert, never a stack trace (C-5).

A small presentational `ComponentStatusBadge` ({ status, label, glyph }) lives in the feature so the health rows and the connections page can share the ok/degraded/down token (one palette, semantic hues only).

## 2. Connect-everything (TASK-9, REQ-U3/E2/E3/E4/S3/W2; AC-3) — `features/connections/ConnectionsPage.tsx`

Adapt the cloud SPA's `apps/web` ConnectionsPage pattern (do NOT import it; it uses Tailwind `.conn` classes + app `@/` modules). Rebuild in the console MUI/Swiss-grid register, reusing `@connectai/ui` `ConnectionHealth` for the connected-row status pill + disconnect/reconnect.

- Roster: the provider catalog (the same enum `GET /connections` returns, minus the connector-platform-only paste/installation providers that are not OAuth: Granola/GitHub/Discord are shown but routed to their non-OAuth connect affordance). Convey "connecting many fast": a dense, searchable list, each row showing its state. List via `listConnections()` (a `useAsync`-style fetch with cancel + reload).
- Per-connector state (design-brief moment 2): `connected` (READY) / `needs-setup` (NOT_CONNECTED) / `verifying` (PENDING) / `error` (ACTION_REQUIRED, "redirect URL mismatch" / session expired). Mapped from the `GET /connections` status enum.
- THE EXACT OAuth REDIRECT URL (REQ-E2, C-2): for each OAuth connector, an expandable "Add" panel shows the exact callback URL the operator must register in the provider console, derived as `${apiBase}/oauth/${slug}/callback` (this is the `redirectUri` the authorize route byte-matches against the provider). `apiBase` comes from the console's `apiBaseUrl` (the live `UiApiClient.apiBaseUrl` / `services/api.apiBaseUrl`). Shown in monospace, one-click COPYABLE (copy button + copied confirmation). This is the value a wrong character of which fails opaquely today.
- Take/initiate OAuth connect (REQ-E3): clicking Connect does a top-level browser navigation (`window.location.assign`) to `${apiBase}/oauth/${slug}/authorize?returnTo=/connections` (carries the httpOnly `__session` cookie; the F4 authorize + callback own the exchange, the console does NOT re-implement it). On return the F4 callback redirects to `${WEB_ORIGIN}/connections?oauth=<outcome>...`; in self-host `WEB_ORIGIN` is the console origin, so the page reads `?oauth=` on mount, renders the outcome, then clears it (mirrors apps/web). `oauth=success` triggers a `listConnections` reload (status reflects connected); a typed error (`state_mismatch` / `missing_config` / `error` with a reason) renders a red "redirect URL mismatch / expected URL" style cause naming the expected callback URL (REQ-W2). A green check renders on `success` + READY.
- Non-OAuth connect affordances (kept minimal, reusing the existing generated calls): Granola = paste `grn_` key (`connectGranola`); GitHub = installation id (`connectGitHub`); Discord = bot token (`connectDiscord`). These show NO redirect URL (not OAuth) and pass `suppressReconnect` to `ConnectionHealth`.
- Disconnect (REQ-U3): via `ConnectionHealth`'s injected `disconnectConnection({ provider })` (DELETE /connections/:provider). `onDisconnected` reloads the list.
- First sync (REQ-E4/S3): a "Sync now" affordance on a connected row reloads the connection list (the cold-start sync is enqueued by the callback; the live per-connection freshness/status reflects progress). A short syncing indicator with a cleared-on-unmount timer (the apps/web `syncTimerRef` pattern) conveys progress without a fake spinner that never resolves.
- Reuse `@connectai/ui` `ConnectionHealth` per row for the status pill + disconnect/reconnect (it builds its own authorize URL from the injected client's `apiBaseUrl`).

## 3. Ask query bar (TASK-11, REQ-U4/E5; AC-5) — `features/ask/AskPage.tsx`

Adapt the cloud SPA AskPage pattern, rendering through `@connectai/ui` `AnswerView`.

- A query bar + transcript of question -> answer turns. On submit, `answerQuestion({ question })` (POST /query); render the routed answer via `AnswerView` (grounded answer + citations + freshness + coverage, OR the typed `declined` / `clarifying` texture). An `ApiError` (4xx/5xx, e.g. inference unavailable) is a toast, distinct from a `declined` render (honest empty/decline reuse). Concurrent-submit guard (`busy`), mountedRef guard on the async setState, drop the in-flight turn on error.
- PROVIDER INDICATOR (REQ-E5, C-6, AC-5): a chip above/with the query bar from `useRuntimeConfig().inferenceMode` (GET /config): `local` -> "answered by: your local Ollama", `byo` -> "answered by: your own hosted endpoint (BYO)", `hosted` -> the self-host console never expects this (it would name a misconfiguration). The chip states the answer ran on the operator's OWN inference; the S3 guard enforces this server-side (the console never selects a provider), the UI just surfaces it. The chip is shown on the grounded answer too.
- AC-5 (no ConnectAI gateway): the query runs through POST /query, which in self-host (`COBRAIN_DEPLOYMENT_MODE=selfhost`) is fail-closed at the inference gateway chokepoint (S3/TASK-5). The UI adds no inference path of its own. The live proof inspects outbound network traffic to confirm no ConnectAI-gateway call.

## 4. Wiring

- `App.tsx` / `pages/index.tsx`: replace the three placeholder routes (`/health`, `/connections`, `/ask`) with the real pages. Keep `/settings` placeholder (S9). The AppShell nav already routes to these paths.
- `UiApiClientProvider` is already wired in `main.tsx` with `consoleUiClient`; `ConnectionHealth` consumes it. No main.tsx change beyond confirming the provider wraps the router (it does).
- The `consoleUiClient` already exposes `apiBaseUrl` + `disconnectConnection`; that is all `ConnectionHealth` needs. The connections page reads `apiBaseUrl` from `services/api` directly for the redirect-URL panel + authorize navigation (same module the client wraps).

## 5. Proof (VERIFICATION_PLAN S8; AC-3/AC-4/AC-5)

- Console + api build green; root typecheck, eslint, console + api test suites, `openapi:check` all green.
- Component tests (mock client), one per surface:
  - Health: renders all five rows; the three states ok/degraded/down each render with a text label + glyph + named cause; a killed dependency (mock `down` with a `detail`) shows down + cause; refresh refetches; overall banner reflects worst.
  - Connections: lists connector states; an OAuth connector's Add panel shows the EXACT redirect URL `${apiBase}/oauth/<slug>/callback` (copyable); an `?oauth=success` reads + reloads; an `?oauth=error` renders the mismatch cause naming the expected URL; disconnect calls the injected client.
  - Ask: posts `answerQuestion` + renders `AnswerView` (grounded); the provider indicator reflects `inferenceMode` (local/byo); a `declined` answer renders the decline texture (not a toast); an `ApiError` renders the toast.
- LIVE (Playwright, like S6/S7): boot apps/api (`AUTH_MODE=local`, `COBRAIN_DEPLOYMENT_MODE=selfhost`, `COBRAIN_INFERENCE_PROVIDER=ollama` or a mock, throwaway pg via docker, dev/file vault, seed an admin via the bootstrap token), `WEB_ORIGIN` = the served console origin so the OAuth callback returns to the console. Serve the built console, log in, and verify:
  - (a) Health dashboard renders component states; kill a dependency (stop the throwaway pg) and confirm the row flips to `down` with a named cause.
  - (b) Connections page lists connectors + shows the exact redirect URL for an OAuth connector + a disconnect affordance.
  - (c) Ask bar answers a query (real Ollama if present, else a mocked POST /query) showing the provider indicator; capture `browser_network_requests` to confirm NO call to a ConnectAI inference gateway (AC-5). Mock what is unavailable and SAY SO in the report.
  - Capture screenshots/DOM per surface into `planning/specs/oss-selfhost-console/stages/s8-evidence/`. `docker stop` (not rm -f) the throwaway pg.

## 6. Commit grouping

Three logical commits: (1) health dashboard, (2) connect-everything, (3) Ask query bar + route wiring. Plus the plan + evidence.

## 7. Out of scope (later stages)

Day-2 config editing / settings (S9/TASK-21). The bundled-Ollama model-pull setup step (S7/TASK-20, done). One-command boot + images + docs (S10). The connections page does not add a connector beyond the shipped catalog (no marketplace).
