# S6 plan: scaffold `apps/selfhost-console`

_Stage S6 of the self-host console epic. Implements TASK-6 (ADR-1), REQ-U5._
_Branch: `stage/s6-console`. No em dashes (CLAUDE.md)._

## Goal

Scaffold a standalone Vite + React + TS operator console (`@connectai/selfhost-console`),
mirroring `apps/web`'s config family, that:

- Boots as its own app on a different port (5273).
- Is LOCAL-AUTH-FIRST: reads `GET /config`, renders a password login that posts
  `POST /auth/local/login`, restores a cookie session on boot, NEVER imports Firebase.
- Renders a Swiss-grid operator shell (left nav rail: Operate / Brain / Admin) with
  placeholder routes (Setup, Health, Connections, Ask, Settings) for S7/S8 to fill.
- Consumes `@connectai/ui` (theme, `UiApiClientProvider`, shared widgets).
- Has NO marketing and NO billing routes, NO firebase dependency.

Scaffold ONLY: the real wizard (S7) and operator surfaces (S8) are out of scope.

## What I am mirroring (grounding)

- `apps/web` config family: `vite.config.ts`, `tsconfig.json` / `tsconfig.all.json` /
  `tsconfig.node.json` / `tsconfig.test.json`, `vitest.config.ts`, `index.html`, scripts.
- S1 local-auth pattern: `RuntimeConfigContext` (fetch `GET /config`), `LocalAuthContext`
  (local login, boot session-restore probe, `getIdToken -> null`, the cor-5
  `authDecisionMade` guard), the exhaustive `renderForMode` switch in `main.tsx`.
- `services/api.ts` (`apiRequest` + `credentials:'include'` + injected token getter) and the
  generated OpenAPI client (`scripts/openapi/generate-web-client.mjs`).
- `packages/ui` exports: `createConnectAITheme`, `UiApiClientProvider`, primitives.
- Design direction: `design/variant-2-mockup.html` (Swiss-grid ops dashboard, left nav rail).

## Approach

### 1. App skeleton
`apps/selfhost-console/` with `package.json` (`@connectai/selfhost-console`, deps:
`@connectai/ui`, MUI, emotion, react, react-router-dom; dev: vite, vitest, testing-library,
tailwind NOT required, **no firebase**), `vite.config.ts` (port 5273, `@` alias),
the four tsconfigs, `vitest.config.ts`, `index.html`, `eslint`-covered via the root config
(add a browser-globals glob for the console).

### 2. OpenAPI client (no shared client package exists)
Generalize `scripts/openapi/generate-web-client.mjs` to emit BOTH the web client AND an
identical console client into `apps/selfhost-console/src/services/generated/{api-types,api-client}.ts`
(same `@/services/api` import, same `@` alias). The console ships its own thin
`services/api.ts` (the apiRequest wrapper, `credentials:'include'`, injected token getter).
Wire `openapi:check` so a stale console client fails CI like the web one.

### 3. Local-auth-first wiring
- `context/RuntimeConfigContext.tsx`: adapted from web; fallback is NOT firebase. For the
  console (self-host), if a transient `/config` failure occurs we fall back to `local` so the
  console still renders its login (the console is never a cloud deployment).
- `context/AuthContext.tsx`: the shared `AuthContextValue` shape + context, but with a LOCAL
  user type (`{ email }`), NO firebase import.
- `context/LocalAuthContext.tsx`: the S1 provider, firebase-free (local user type), boot probe,
  cor-5 guard.
- `main.tsx`: `renderForMode` is local-first. `firebase`/`oidc` render a clear
  "this console is for self-host (local auth)" message instead of initializing Firebase.

### 4. Shell + routes
- `components/AppShell.tsx`: Swiss-grid styled shell, left nav rail with sections
  Operate (Setup, Health, Connections, Ask) / Brain (placeholder) / Admin (Settings), an
  `<Outlet/>` content area, sign-out in the footer. Uses `createConnectAITheme` via a
  `ThemeProvider` + `CssBaseline`.
- `components/RequireAuth.tsx`: gates the shell; `loading` -> spinner, `unauthenticated` ->
  `/login`, `authenticated` -> `<AppShell/>`.
- `features/auth/LoginPage.tsx`: the local password form (posts `/auth/local/login`).
- `pages/`: minimal placeholder pages (SetupPage, HealthPage, ConnectionsPage, AskPage,
  SettingsPage), each a labeled stub.
- `App.tsx`: the router. `/login` public; everything else under `RequireAuth`. The index route
  reads `GET /bootstrap/status` (stub-tolerant) to land on Setup when unconfigured, else Health.
  NO `/marketing`, `/pricing`, `/signup`, `/billing` routes.
- `UiApiClientProvider` wraps the shell so shared `@connectai/ui` data-components work in S8.

### 5. Monorepo wiring
`apps/*` workspace glob already includes it. Confirm root `build`/`test`/`typecheck`/`lint`
pick it up via turbo. The console `build` is `tsc -b && vite build`, `typecheck` is
`tsc -b tsconfig.all.json`, matching web.

## Proof (VERIFICATION_PLAN S6)

- `cd apps/selfhost-console && npm run build` green.
- Unit/component tests (vitest):
  - LocalAuthProvider: local login posts `/auth/local/login`; boot probe restores session on 200,
    unauthenticated on 401; no firebase module imported on this path.
  - AppShell renders the operator nav sections (Setup/Health/Connections/Ask/Settings).
  - RequireAuth redirects unauthenticated -> /login.
  - Route guard: NO marketing/billing routes exist (assert the router has none).
- LIVE boot proof: boot `apps/api` in local mode (AUTH_MODE=local, throwaway pg + dev vault),
  seed an admin (bootstrap or createLocalAdmin), serve the built console, then drive the login
  flow (Playwright or a lean fetch+DOM check) and capture evidence. If full browser e2e is too
  heavy, prove via component tests + build + a dev-server-up smoke and state exactly what was
  proven.
- Root `npm run typecheck`, console `build`, `npx eslint` on the console, root `test`
  (apps/web must stay green).

## Deviations / notes

- No shared OpenAPI client package exists, so I generalize the existing generator rather than
  introduce a new package (smallest change, single source of truth).
- The console defines its own `AuthContextValue`/local user type instead of importing
  `firebase/auth`'s `User` (web's `LocalAuthContext` imports the `User` TYPE only; the console
  must carry zero firebase dependency, so it cannot).
- apps/web is left UNTOUCHED except the shared generator script (which still emits byte-identical
  web output, verified by `openapi:check`).
