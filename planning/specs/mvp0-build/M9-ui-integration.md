# M9: Integrate the cofounder's UI (scaffolding + styling) into the epic

> Milestone M9 of the cobrain-os MVP-0 build (`epic/mvp0-build`). Self-contained once the "Inputs required" section is filled. No em dashes (CLAUDE.md); use commas, colons, periods, or parentheses. The binding privacy rule (`.claude/rules/database.md`) and the M5 auth/agent-parity contracts are NON-NEGOTIABLE through this swap. Writes happen inside `apps/web` (and a small amount of `apps/api/src/openapi` only if a new read shape is needed).

## Why this milestone exists

`apps/web` today is the M5a/M5b product UI we built to prove the loop end to end (Firebase login, browser connect, take-action feed, query/chat, brain view, connection health). A cofounder is building the UI app "correctly" (proper scaffolding + styling + design system). M9 pulls that work into the epic: replace or re-skin `apps/web` with the cofounder's UI, while KEEPING every backend contract and invariant M5 established, so the product looks/feels right without regressing auth, tenancy, privacy, or agent parity.

M9 is a UI-layer swap, not a backend change. The api (`/auth/session`, the F4 OAuth routes, `/query`, `/insights`, `/proposals`, `/connections`, `/brain/*`, the M8-3 disconnect), the openapi-generated typed client, and the derived-only data contracts are the stable seam the cofounder's UI plugs into.

## Inputs required (fill before implementing)

This milestone cannot be executed until these are known. The orchestrator collects them from the cofounder and records them here:

- **Source of the UI:** repo URL / branch / PR, or a Figma/Storybook/zip export. Is it a full app or scaffolding + a component/style kit?
- **Stack:** same Vite + React + react-router as `apps/web`, or a different framework (Next.js, etc.)? MVP-0 assumes the SPA stays a Vite/React app in the Turborepo `apps/web` workspace; a framework change is a larger decision to flag.
- **Styling system:** Tailwind (matching the repo) vs a separate design system / CSS-in-JS; the design tokens (colors, type, spacing) and component primitives.
- **Screen inventory + mapping:** the cofounder's screens mapped to the MVP-0 surfaces: login/onboarding, connections (connect/reconnect/disconnect), take-action feed (insight cards + proposal cards), query/chat (answer + citations + freshness + declined), brain view, connection health. Anything extra (out of MVP-0 scope) is deferred.
- **Integration mode:** REPLACE `apps/web/src` wholesale, or RE-SKIN (keep the M5 data/auth layer, swap the presentation)? Recommendation below.

## Objective

Stand up the cofounder's UI as `apps/web`, wired to the existing api via the openapi-generated typed client, preserving:
- **The auth model (M5):** Firebase id token as a Bearer header on every fetch, plus `POST /auth/session` once at login for the one OAuth top-level navigation. The mutating routes ride Bearer, never cookie-only (the documented CSRF posture). `workspaceId` never leaves the SPA.
- **The generated client seam:** new api operations reach the SPA via `npm run openapi`, never hand-edited. The cofounder's data layer consumes `services/generated/api-client.ts` (or is adapted to it).
- **Derived-only render (BINDING):** every value shown is a derived statement, a breadcrumb link, a masked handle, or non-content metadata. NO raw body / subject / display name / email address. The "view source" breadcrumb degrades to "derived; source no longer available".
- **UI/agent parity:** every UI mutation (connect, reconnect, disconnect, approve/edit/reject, draft-from-insight, query) maps to an existing api/tool-bus path. No UI-only capability.
- **The MVP-0 surfaces + behaviors:** citations on every grounded answer, freshness ALWAYS visible, a stale source flagged + reconnectable, the typed `declined` rendered as texture (not an error), one-tap approve showing state + ledger confirmation.

## Depends on

- **Merge order:** M9 branches off the current `epic/mvp0-build` tip. It supersedes the M5a/M5b presentation layer, so it should land AFTER M8-3 (disconnect) so the cofounder's UI can wire the disconnect control against a real route, OR coordinate so M8-3's route lands first. M9 depends on M2 (query shape), M4 (insights), M6 (freshness/stale), F7 (approval), and the M5 auth wiring it inherits.
- **Decisions inherited:** D1/D3/D4 and the M5 "auth model" section (Bearer + cookie split). The design language: the cofounder's design system becomes the source of truth, superseding the M5 editorial theme tokens, UNLESS the team decides to reconcile both (open question).

## Recommended integration mode

**RE-SKIN over REPLACE, if the cofounder's stack is Vite/React.** Keep the proven, security-load-bearing layer (`apps/web/src/context/AuthContext.tsx`, `services/api.ts` with the Bearer/cookie wiring + 401 re-auth, `services/generated/*` the typed client, the route guard) and swap the PRESENTATION (the page/component tree, the theme/tokens, the layout) for the cofounder's. This preserves the auth/CSRF/tenancy/parity invariants that took two review rounds to get right, while adopting the cofounder's scaffolding + styling. If the cofounder's app is a different framework or a full app, then REPLACE, but RE-IMPLEMENT the auth model + the generated-client seam + the derived-only discipline inside it (do not drop them); the M5 `AuthContext`/`api.ts` are the reference.

## Source files / current code (the seam to preserve)

| Path | Role | Verdict under M9 |
|---|---|---|
| `apps/web/src/context/AuthContext.tsx` | Firebase auth + the Bearer/cookie split | **Preserve** (re-skin) or re-implement faithfully (replace). |
| `apps/web/src/services/api.ts` | Bearer + `credentials:'include'` + 401 re-auth + frozen `apiRequest` | **Preserve**; the cofounder's data layer calls through it. |
| `apps/web/src/services/generated/{api-client,api-types}.ts` | The openapi-generated typed client | **Keep, regenerate via `npm run openapi`**; never hand-edit. The cofounder's components consume these. |
| `apps/web/src/components/RequireAuth.tsx` | Route guard | Preserve or re-implement. |
| `apps/web/src/features/{auth,connections,feed,ask,brain}/*`, `theme/*` | The M5 presentation | **Replace** with the cofounder's screens + design system (the surfaces map 1:1). |
| `apps/api/src/openapi/registry.ts` | The api contract | Only touch if the cofounder's UI needs a new read shape; add the op + regenerate. |

## Target / steps (after Inputs are filled)

1. Land the cofounder's UI source into `apps/web` per the chosen mode (re-skin: import their component/style kit + page tree; replace: vendor the app, then re-wire). Keep the Turborepo workspace wiring (`apps/web` builds under `turbo run build`).
2. Wire data + auth: every data read/write goes through `services/generated/api-client.ts` + `services/api.ts` (Bearer + cookie split). The SPA sends no `workspaceId`. Adapt the cofounder's data-fetching to the typed client (or inject the client into their data layer).
3. Map each surface: login/onboarding, connections (connect navigation to the F4 authorize route, reconnect, the M8-3 disconnect), feed (insights + proposals, one-tap approve/edit/reject + draft-from-insight), ask (answer + citations + freshness + declined texture), brain, connection health. Preserve the behaviors (citations always, freshness always, stale flagged, declined as texture).
4. Reconcile design tokens: the cofounder's design system is the source of truth; remove the M5 editorial theme if fully superseded (or document a reconciliation).
5. Regenerate the web client (`npm run openapi`); typecheck/lint/build green.
6. Re-run the founder click-through (the M5b acceptance) against the new UI: login, connect, feed shows a real insight + proposal, ask returns a cited + freshness-stamped answer, approve sends and shows the ledger confirmation, a stale source is flagged + reconnectable. No terminal.

## Acceptance criteria

- `npm install` clean; `npm run openapi` (idempotent); `npx turbo run typecheck lint build` green (the SPA builds).
- The auth model is intact: Bearer on every fetch (incl. mutations), `POST /auth/session` before the OAuth navigation, no `workspaceId` from the SPA (`grep -rn "workspaceId" apps/web/src` clean).
- Derived-only render: `grep -rni "subject\|rawBody\|emailAddress\|displayName\|senderName" apps/web/src` shows no raw-field render; the connections payload + every card render derived text / breadcrumb / masked handle only.
- UI/agent parity holds: every UI mutation maps to an api/tool-bus path (connect, reconnect, disconnect, approve/edit/reject, draft-from-insight, query); no UI-only capability.
- The founder click-through passes on the new UI (Playwright or a documented manual walk-through): login, connect, feed, ask (cited + freshness + a declined case), approve (real send + ledger), stale-flag + reconnect.
- Design fidelity: the surfaces render in the cofounder's design system (not the M5 placeholder theme), and the MVP-0 principles (citations, freshness, stale, plain-language) are preserved.

## Review focus

- **Privacy (BINDING) + tenancy:** the swap did not introduce a raw-field render or a `workspaceId` leak; the disconnect/connect/approve paths are session-scoped.
- **Auth/CSRF:** mutations ride Bearer, not cookie-only; the generated client is regenerated, never hand-edited.
- **Agent parity:** no UI-only mutation or retrieval the loop lacks.
- **Design fidelity (against the cofounder's design system):** the intended look/feel renders; the MVP-0 behaviors (C-1..C-4) are preserved.

## Risks / open questions

- **The Inputs are unknown.** This doc is a framework; it is executable only once the cofounder's UI source, stack, styling system, and screen mapping are recorded above. Until then M9 is a placeholder milestone.
- **Framework change:** if the cofounder's app is not Vite/React, the Turborepo `apps/web` workspace + the generated-client + the auth wiring need re-homing; flag as a larger decision (and confirm it still satisfies the openapi-client seam + the auth model).
- **Losing the M5 security wiring:** the biggest risk of a wholesale REPLACE is silently dropping the Bearer/cookie CSRF split, the no-`workspaceId` discipline, the derived-only render, or the agent-parity. RE-SKIN preserves them; a REPLACE must re-implement them and re-pass the M5/M8 review lenses.
- **Design-token reconciliation:** decide whether the cofounder's design system fully supersedes the M5 editorial theme or they merge; avoid shipping two palettes.
- **Sequencing with M8-3:** the disconnect control needs the M8-3 route; coordinate which lands first.

## Implementer subagent brief

Do NOT dispatch until the "Inputs required" section is filled (the cofounder's UI source, stack, styling, and screen mapping). Then: integrate the cofounder's UI into `apps/web` per the recommended mode (re-skin if Vite/React, else replace + re-implement the seam), PRESERVING the M5 auth model (Bearer + cookie-for-OAuth-nav, no `workspaceId` from the SPA), the openapi-generated typed-client seam (`npm run openapi`, never hand-edit), the derived-only render (no raw body/subject/name/address), and UI/agent parity (every mutation maps to an api/tool-bus path, including the M8-3 disconnect). Map the cofounder's screens to the MVP-0 surfaces and preserve the behaviors (citations always, freshness always, stale flagged + reconnectable, declined as texture, one-tap approve with ledger confirmation). Validate: `npm run openapi` idempotent, `turbo run typecheck lint build` green, the no-`workspaceId` + no-raw-field greps clean, and the founder click-through passes on the new UI. Report the integration mode, the design-token decision, and any surface that did not map cleanly.
