# S1 plan: token reconciliation (foundation)

> Stage 1 of `/specToProvenPR` for selfhost-console-redesign. One PR. No visible console change.
> No em dashes (CLAUDE.md).

## What the codebase already provides (verified)

- `packages/ui/src/styles/tokens.css`: `:root` = dark default, `:root[data-theme='light']` = light override. Defines the core color/radius/shadow/font/motion set.
- `packages/ui/src/styles/app-kit.css`: a `:root` "bridge" block already defines `--accent-faint`, `--accent-ring`, `--ease`, `--ease-drawer`, `--line-subtle`, `--ok-wash`, `--radius-2xl`, `--shadow-card`, `--shadow-xs`, `--shadow-sm`, `--text-base` (derived via `color-mix`/`var` off theme-aware base tokens, so they resolve correctly in both themes already).
- The console root already sets `data-theme` (light default, dark when `localStorage["connectai-theme"]==="dark"`) before first paint (`apps/selfhost-console/index.html`).

## Tokens the new mockup references that are genuinely unresolved today

Only four: `--alert-wash`, `--warn-wash`, `--fg-on-ink`, `--inverse-bg`.

## Scope of S1 (additive superset, values from `colors_and_type.css`)

Add to `tokens.css` (the canonical token layer), strictly additive, never changing an existing value or flipping `:root` polarity:

- Theme-varying NEW tokens, dark in `:root` + light in `:root[data-theme='light']`:
  `--warn-wash`, `--alert-wash`, `--idle-wash`, `--inverse-bg`, `--inverse-fg`, `--shadow-deck`.
- `--fg-on-ink` (same in both themes): `:root` only.
- Theme-independent scales in `:root` (inherited by both themes): full type scale (`--text-xs..6xl`, `--leading-*`, `--tracking-*`, `--weight-*`), spacing scale (`--space-*`), `--radius-xs`.

Add to `app-kit.css` (the class/design-system layer, alongside `.eyebrow`/`.btn`):
- The `.t-eyebrow/.t-display/.t-h1/.t-h2/.t-h3/.t-lead/.t-body/.t-small/.t-mono/.t-serif-italic` role classes from `colors_and_type.css` section 6.

Do NOT touch the existing bridge values (apps/web consumes them) and do NOT re-add `--ease`, `--accent-faint`, `--accent-ring`, `--ok-wash`, `--line-subtle`, `--radius-2xl`, `--shadow-card/xs/sm`, `--text-base` (already resolve).

## Verification plan (before implementing)

1. Token probe page imports `tokens.css` + `app-kit.css`, renders every new token + `.t-*` class under `data-theme="light"` and `data-theme="dark"`. Signal: `getComputedStyle(documentElement).getPropertyValue(tok)` non-empty in both themes for every new token; theme-varying tokens differ light vs dark. Screenshot both.
2. apps/web non-regression: screenshot marketing landing + a SaaS surface before/after; pixel-identical.
3. Structural cross-check: `git diff tokens.css app-kit.css` shows only additions, zero edits to existing declarations.

## Acceptance

All mockup tokens resolve in both themes; apps/web visually unchanged; build + tests green; `/review` zero findings.
