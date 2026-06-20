---
status: approved
approved_by: founder (interview, 2026-06-19)
owner: docs + selfhost
---

# Streamline docs, npm README, and CLI setup console (DESIGN)

> Approved via structured interview (2026-06-19). Privacy/positioning postures in
> CLAUDE.md and `.claude/rules/database.md` are unaffected. No em dashes (CLAUDE.md).

## Problem

Three user-facing surfaces are heavier than they should be:

1. **connai.dev docs** (`apps/web/src/content/docs/pages/*.md`) are prose-dense and
   visually flat. They need streamlining plus real visual structure (diagrams,
   tables, callouts, screenshots).
2. **GitHub is leaking into user-facing surfaces.** The repo is private, so every
   `github.com` hyperlink is a dead/forbidden link. Separately, the functional
   GitHub Container Registry paths (`ghcr.io/connectai-os/...`) are load-bearing
   infra but should not be visible in user-facing docs or console output.
3. **The self-host CLI setup console is noisy.** `npx @connectai/selfhost run`
   streams raw per-layer `docker compose pull` output (`Pulling fs layer`,
   `Downloading`, `Extracting`, image hashes) directly to the operator.

## Goals

- Docs read as a tight funnel with diagrams, comparison tables, callouts, and real
  screenshots.
- Zero `github.com` hyperlinks in any user-facing surface; `ghcr.io` paths hidden
  from user-facing text and console output but unchanged in compose/config/code.
- `run` shows a clean spinner + summary; full docker output available on demand
  (`--verbose` / `CONNECTAI_VERBOSE=1`) and always on error.

## Non-goals

- Migrating container images off GHCR (infra unchanged).
- The `feat/stripe-checkout-gating` work.
- Deferred ("P2") docs pages, or any brain/MCP behavior change.

## Inventory (from exploration, 2026-06-19)

User-facing GitHub hyperlinks to REMOVE:
- `packages/selfhost-cli/README.md:3` and `:90` (`github.com/ConnectAI-OS/connectai`)
- `apps/web/src/content/docs/pages/self-hosting.md:16` and `:210`
  (`github.com/joi-fairshare/connectai/blob/main/SELF_HOSTING.md`)
- `apps/web/src/pages/DocsPage.tsx:32` (`GITHUB_URL = github.com/connectai/connectai`)
  plus the GitHub button it renders in the docs topbar (`DocsPage.tsx:232-238`).

Visible `ghcr.io` references to HIDE (keep working underneath):
- `packages/selfhost-cli/README.md:40` (prose listing the app/console images)
- `apps/web/src/content/docs/pages/self-hosting.md:90` (prose listing prebuilt images)
- `packages/selfhost-cli/lib/boot.js:45` (`ui.raw("  Images: ghcr.io/...")` console line)
- `SELF_HOSTING.md` visible operator-prose references.

Load-bearing `ghcr.io` references to LEAVE UNTOUCHED:
- `packages/selfhost-cli/assets/docker-compose.selfhost.yml` (image: lines)
- `docker-compose.selfhost.yml`, `docker-compose.selfhost.images.yml`
- `packages/selfhost-cli/lib/constants.js`, `lib/compose.js` (comments/resolution)
- `packages/selfhost-cli/lib/cli.js:116-117` (legacy-install detection strings)

Renderer reality (from `docsMarkdown.ts` / `DocsPage.tsx`): dependency-free parser
supports headings, paragraphs, lists, fenced code, blockquote callouts, GFM tables,
inline link/bold/code. It does NOT support Mermaid or images; `CONTENT_CONTRACT.md`
defers both to Phase 2. We are intentionally overriding that deferral.

CLI console flow: `cli.js cmdRun` -> `boot.js runUpScript` (`spawn('bash', [up.sh],
{stdio:'inherit'})`) -> `up.sh` runs `docker compose pull` / `up -d`. No
`--verbose`/`--quiet` flag exists. `lib/ui.js` is a dependency-free console helper
(no `ora`).

## Staged delivery (one PR per stage, proven in the running app)

### Stage 1 - Quiet CLI setup console (`packages/selfhost-cli`)
Replace raw docker-pull spam with a spinner + per-image summary, add a `--verbose`
flag (and `CONNECTAI_VERBOSE=1`) that restores full passthrough output, and always
show full output on error. Scrub the visible `ghcr.io` line from `boot.js`.
- Mechanism: `up.sh` accepts a `CONNECTAI_QUIET` env. In quiet mode it routes
  `docker compose pull` / `up -d` output to a temp log and prints compact phase
  markers; on non-zero exit it dumps the captured log. `boot.js` chooses quiet vs
  inherit from the resolved flag/env and renders progress via `lib/ui.js`.
- Proof: run the CLI path and observe a clean spinner+summary; `--verbose` restores
  full output; a forced pull failure dumps the captured log. (If docker is
  unavailable in-sandbox, prove the wrapper against a stub `up.sh` emitting
  representative docker lines and flag the docker-boot limitation explicitly.)

### Stage 2 - Self-host CLI docs scrub & simplify (`README.md` + root `SELF_HOSTING.md`)
Heavy-simplify `packages/selfhost-cli/README.md` to a tight install -> token ->
setup quickstart with one visual, remove both `github.com` links, and remove the
visible `ghcr.io` prose (point to connai.dev docs for depth). Scrub visible
`ghcr.io` prose from root `SELF_HOSTING.md`.
- Proof: render README, grep both files for `github.com` and user-facing `ghcr.io`
  prose (zero hits), confirm compose/config still reference GHCR.

### Stage 3 - connai.dev docs visual overhaul (`apps/web`)
Extend the renderer for Mermaid + images, rewrite all 4 docs pages with an
architecture diagram, a setup-flow diagram, comparison tables, callouts, and real
screenshots; remove the topbar GitHub button and the `self-hosting.md` GitHub links,
repointing advanced-guide links to the in-app `/docs/self-hosting` page.
- Proof: docs render in the running web app with working Mermaid diagrams and
  embedded screenshots; no `github.com` anywhere user-facing; advanced-guide links
  resolve to `/docs/self-hosting`.

## Verification bar (every stage)
typecheck + lint + test green for the touched workspace; new/updated tests for the
changed behavior; behavior observed in the running app (or an explicitly flagged
high-fidelity stand-in when a runtime dependency is unavailable in-sandbox);
`/review` driven to zero findings before the PR opens.
