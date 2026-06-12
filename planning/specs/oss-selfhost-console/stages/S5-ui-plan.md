# S5 plan: extract shared `packages/ui` (@connectai/ui)

_Stage S5 of the self-host console epic. Implements ADR-2 / TASK-2._
_Branch: `stage/s5-ui`. No em dashes (CLAUDE.md)._

## The #1 acceptance

This is a REFACTOR with regression risk. The binding gate: the cloud SPA
(`apps/web`) stays behavior-identical, and its full test suite + build stay
green. Baseline before any change: **119 tests pass, 15 files** (captured
2026-06-10). The extraction is behavior-neutral; `apps/web` re-exports or imports
the moved code so call sites are untouched in behavior.

## What the survey found (correcting the spec's mental model)

ADR-2 anticipated "~49 page-level data-fetching components with `@/` aliases".
The reality of `apps/web/src` is narrower and cleaner:

- `components/ui/*` is **empty** (only `.gitkeep`). There is no base-primitive
  folder to lift. The shared presentational layer is the **theme/tokens** plus a
  handful of small pure leaf components.
- The "Ask query bar" and "connection cards/health" the console needs (S6-S8)
  decompose into:
  - `features/ask/AnswerView.tsx` — renders one `/query` answer. Takes the
    answer as a **prop**; does **no** data fetching. Its only deps are other
    leaf components + theme. CLEANLY extractable.
  - `features/connections/ConnectionHealth.tsx` — the per-provider health pill +
    reconnect/disconnect. Fetches: calls `disconnectConnection()` and reads
    `apiBaseUrl` (for the authorize URL). Needs an INJECTED client.
  - `features/ask/AskPage.tsx` and `features/connections/ConnectionsPage.tsx` and
    `features/brain/QueryWorkbench.tsx` are PAGE shells that are deeply
    app-entangled (app CSS classes `.conn`/`.btn`, `@/components/icons`, gsap,
    `@/assets/*`, `@/hooks/useAsync`, router). These are the console's OWN
    surfaces to build in S6-S8; they are NOT good extraction targets. See
    "Deferred" below.

## Scope (bounded)

### Extract into `packages/ui` (@connectai/ui)

1. **Design tokens / theme** (`src/theme/`):
   - `tokens.ts` (palette light/dark hex, the CSS-var semantic shims, status
     colors, shadows) — the single source both apps render against.
   - `theme.ts` (`createConnectAITheme` MUI factory) — moved here so both apps
     build the identical MUI theme.
   - The `data-theme` / CSS-vars shim mechanism is NOT moved: the actual CSS
     custom properties live in `apps/web/src/index.css` (and the console will
     ship its own equivalent). The package exposes the token MAP (`var(--...)`
     shims) that both CSS files must satisfy. This keeps the documented theming
     architecture intact: the package owns the token contract, each app owns its
     CSS-var definitions.

2. **Pure presentational leaf components** (low risk, no fetch):
   - `ViewSourceLink` (breadcrumb -> "view source" link; uses MUI + theme only).
   - `ClarifyChips` (clarify-turn chips; MUI + theme only).
   - `AnswerView` (renders a `QueryAnswer` prop; depends on the two above +
     `declineText` + a `providerLabel` helper + theme + `react-router-dom`
     `Link`). The `react-router-dom` reconnect `Link` is kept but `react-router-dom`
     is declared a **peerDependency** so each app supplies its own router.

3. **Pure helpers** (no fetch):
   - `declineText` + `hasConnectedSources` (typed-decline copy; pure).
   - `providerLabel` + `freshnessLabel` (pure label formatters extracted from
     `hooks/useFreshness.ts`; the data-fetching `useFreshness` hook itself stays
     in `apps/web` because it is bound to `@/hooks/useAsync` + the app client).

4. **The injected-client feature component**:
   - `ConnectionHealth` — refactored to take an injected `UiApiClient`
     (see below) instead of importing `@/services/*`. `apiBaseUrl` and
     `disconnectConnection` come through the client, not module imports.

### The injected-client interface

`packages/ui` defines a minimal structural client interface, `UiApiClient`,
covering ONLY the calls the extracted components make:

```ts
export interface UiApiClient {
  apiBaseUrl: string;
  disconnectConnection(params: { provider: string }): Promise<unknown>;
}
```

Components receive it via a small React context (`UiApiClientProvider` +
`useUiApiClient`) so a tree can supply one client once, matching how the apps
already wire a single client. A component may also accept it as a prop for
direct unit tests. The package depends on NO `@/` module and NO generated
client; both apps satisfy `UiApiClient` with their own configured client
(`apps/web` wraps its `apiBaseUrl` + `disconnectConnection`).

Shared TYPES the components need (`QueryAnswer`, `ConnectionRow`, breadcrumb)
are declared structurally in the package (a minimal local shape), so the package
does not import `apps/web/src/services/generated`. `apps/web` passes its
generated-typed values in; structural typing makes them compatible.

### Package shape (matches repo convention)

Like `@connectai/result` / `@connectai/inference`: consumed as **TS source**
(`main`/`types` -> `src/index.ts`), no separate build step. The web Vite/Vitest
bundler compiles the package TS/JSX. `peerDependencies`: `react`, `react-dom`,
`@mui/material`, `@emotion/*`, `react-router-dom`. Own `tsconfig.json` extending
`tsconfig.base.json`, `eslint`/`vitest` like the other packages. NodeNext `.js`
import specifiers within the package.

### Update `apps/web` to consume `@connectai/ui`

- Add `@connectai/ui: "*"` to `apps/web` deps.
- `apps/web/src/theme/index.ts` re-exports the package theme + tokens (so the
  many `@/theme` import sites are untouched).
- `apps/web/src/hooks/useFreshness.ts` re-exports `providerLabel`/`freshnessLabel`
  from the package (call sites untouched).
- `apps/web/src/lib/declineText.ts` re-exports from the package.
- `ViewSourceLink`, `ClarifyChips`, `AnswerView` in `apps/web` become thin
  re-export shims of the package versions (call sites `@/components/...` /
  `@/features/ask/AnswerView` untouched).
- `ConnectionHealth` in `apps/web` becomes a thin wrapper that injects the app's
  client into the package component (call sites untouched).
- `apps/web` provides the `UiApiClient` at its root (or the wrapper injects it).

This re-export-shim strategy is what keeps the change behavior-neutral and the
diff small: no call site in `apps/web` changes its import path or behavior.

## Deferred (left in `apps/web`, by design)

- `AskPage`, `ConnectionsPage`, `QueryWorkbench`, `BrainPage`, the feed, marketing,
  auth pages, `AppShell`, `@/components/icons`, `@/hooks/useAsync`, the gsap
  chat surface, `@/assets/*`. These are page-level shells bound to app CSS,
  icons, routing, and app state. They are the console's OWN surfaces (S6-S8
  builds the console's versions reusing the extracted leaf components +
  `ConnectionHealth` + `AnswerView`). Extracting them would balloon the refactor
  and risk the cloud SPA for no S5 benefit. Prefer a clean bounded extraction.
- `useFreshness` (the hook) stays in `apps/web` (bound to `useAsync` + app
  client); only its pure label helpers move.
- The CSS-var definitions in `index.css` stay per-app (the theming architecture
  intends each app to define its `data-theme` palette; the package owns the
  token contract those CSS files satisfy).

## Proof / gate

1. `apps/web` build green (`tsc -b && vite build`).
2. Full `apps/web` vitest suite green and behavior-identical (119 -> 119).
3. `packages/ui` builds (typecheck) and has smoke/unit tests: the primitives
   render, `AnswerView` renders a grounded + declined answer, and
   `ConnectionHealth` renders + a disconnect click calls the MOCK injected
   client (proving the injected-client wiring, no real `@/services`).
4. `packages/ui` is `apps/web`-independent: grep proves no `@/` and no
   `apps/web` import in the package; it imports cleanly as a workspace dep.
5. Root `npm run typecheck`, `npm run build`, `npx eslint`, web test suite all
   green. `openapi:check` only if generated types touched (they are not).

## Risk posture

If any extraction proves more entangled than the survey shows, STOP and defer
that piece (note it here) rather than risk the cloud SPA. The shim strategy
bounds blast radius: the package is additive, and `apps/web` files become
re-exports, so a revert is a one-file change per shim.
