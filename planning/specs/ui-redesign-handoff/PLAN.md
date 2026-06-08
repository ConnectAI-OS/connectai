# UI Redesign to the Claude Design Handoff: Implementation & Verification Plan

> Goal: make the **authed product UI** actually look and read like the
> `cobrain-design-system` handoff packet, across **styling, content, and
> components**, and prove it works with **real data** by running the full stack
> locally (mocks + ollama) and diffing rendered screens against the design
> references. No em dashes (CLAUDE.md).

## 0. Why this plan exists

PR #38 restyled exactly one surface (the Brain Workbench overlay). Every other
authed surface (app shell, take-action feed, the insight card, brain, query,
connections, onboarding, auth) is still **MUI-default on palette tokens**:
generic `Paper`/`Chip`/`Button`, no editorial layout, no bespoke components, and
placeholder copy. The handoff is a complete, opinionated UI kit. Closing that gap
is a surface-by-surface rebuild, not a token tweak.

## 1. The gap (current vs handoff)

| Surface | Handoff target (kit) | Current app | Gap |
|---|---|---|---|
| App shell | 248px sidebar (brand, `Workspace` section, `.nav-item` w/ Lucide icons + counts, user footer w/ avatar + theme toggle) + topbar (`h1` + mono `.sub` + animated `.sensing` pulse) | MUI `AppBar` + 220px `Box` nav, plain text links, email + sign-out | Full rebuild |
| Take-action feed | `.feed` day-grouped stream, a read-only "proffered insight", `.empty` state | MUI `Stack` of `Paper`, `h4 "Feed"` | Full rebuild |
| Insight card | `.insight` two-column **observe / draft** split, `.pillar` + `.conf` badges, contentEditable draft, `.ins-foot` (why + reject/edit/approve), sent/rejected states | MUI `Paper` w/ a chip + 2 buttons | Full rebuild |
| Brain | `.seg` segmented toggle (**Knowledge bank | Query**); KnowledgeBank = 4 `.brain-cat` (Voice/Policies/Entities/Playbooks) w/ pending banner; Query = `.ask-bar` + suggestions + answer + cites | MUI `Tabs` (Entities/Summaries), plain rows | Full rebuild + IA change |
| Connections | `.conn` rows (icon, name, mono sub, `.st` status pill, one CTA) | MUI `Paper` rows + buttons | Full rebuild |
| Onboarding | `.onb` connect screen (tool rows, seeding spinner, CTA) | none (goes straight to /connections) | New surface |
| Auth (login/signup) | editorial `.onb-card`-style card | MUI `Paper` form | Restyle |
| Billing | (not in kit) keep functional, align tokens | MUI | Minor |
| Marketing | already bespoke + animated; leave as-is | bespoke | None |

The full target spec (verbatim copy, class names, px, icons, component
structure) lives in `reference/web-app-kit/{screens,ui,icons,kit}.{jsx,css}`
plus `reference/colors_and_type.css`, all committed alongside this plan so it
stays executable after the source bundle is gone. Stale bitmap screenshots were
removed because they showed pre-D4C branding.

## 2. Strategy decision: port the kit, don't re-skin MUI

The kit is bespoke CSS classes + hand-rolled component structure (an editorial
design system). MUI's component DNA (Paper elevation, default chips, ripple,
density) fights that. To match the handoff **faithfully**, we:

- **Port `kit.css` into the app** as a design-system layer (`apps/web/src/styles/app-kit.css`, imported after `index.css`). Its tokens already match the repo's CSS variables (both derive from the same deck), so it drops in cleanly.
- **Rebuild each authed surface as bespoke JSX** using the kit classes (`.insight`, `.brain-cat`, `.seg`, `.conn`, `.nav-item`, `.ask-bar`, `.btn`, `.pillar`, `.conf`, `.st`), wired to live API data.
- **Keep MUI only for low-level form mechanics** where convenient (text inputs, the existing auth/billing forms), restyled to the kit. Prefer native elements + kit classes for new surfaces.
- Centralize the Lucide icon set as a small `icons.tsx` (the kit already provides the exact SVG paths).

Rejected alternative (MUI theme overrides + `sx`): cannot reproduce the kit's
two-column insight card, segmented toggle, sidebar, or sensing pulse without
extensive fighting, and would not be pixel-faithful.

## 3. Verification: real data + screenshot diff loop

This is the half that makes it "actually work", not just look right in isolation.

### 3.1 Run the real stack locally

```bash
# Terminal A: local inference
ollama serve && ollama pull qwen3.5:latest && ollama pull mxbai-embed-large
# Terminal B: full stack + demo data
COBRAIN_SEED_DEMO=1 npm run dev:stack       # PG+pgvector, Redis, Infisical, Firebase emu, Stripe mock, API:4000, Web:5173
```

Inference is real (ollama), acts are dry-run (`COBRAIN_DEV_STUB_ACT=1`), auth is
the Firebase emulator ("Sign in as dev owner", testid `dev-owner-signin`). The
query/answer path runs through the real API + DB + ollama, so the screens render
**real synthesized content**, not fixtures.

### 3.2 Align the demo seed with the kit's sample content (key idea)

The kit references screenshots use specific sample content (Jordan Diaz /
Northwind Studio; the Sequoia/Acme/Maya insights; Voice/Policies/Entities/
Playbooks; the 5 connections; the April-review query answer). To make a
screenshot diff meaningful (styling **and** content **and** components compared
at once), we extend `packages/database/prisma/demo-seed.ts` so the running app
reproduces the kit's reference state with data flowing through the real pipeline:

- Workspace name + owner display = `Northwind Studio` / `Jordan Diaz`.
- The 3 insights + 1 proffered insight (exact observe/draft/why/pillar/conf copy).
- The 4 brain categories' facts/policies/entities/playbooks (as `BrainFact` /
  `ProceduralRecord` / `DerivedEntity` rows with breadcrumbs).
- The 5 connections at the right statuses (Gmail/Calendar/Granola READY, Slack
  ACTION_REQUIRED, Drive NOT_CONNECTED) via `ProviderConnection` rows.
- A canned query whose grounded answer matches the reference (seed the facts so
  ollama's grounded synthesis lands close; the diff tolerates answer-text
  variance, see thresholds).

This proves "works with real data": the same rows drive the API, the loop, and
the UI.

### 3.3 Generate clean baselines from the kit prototype

Rather than diffing against the provided PNGs (odd sizes), render the kit's own
prototype to per-screen baselines at a fixed viewport:

```
serve ui_kits/web-app/index.html -> navigate each screen (feed/insight/brain-kb/query/connections/onboarding)
-> screenshot to ~/.agentic-workflow/cobrain-os/design/mockup-<screen>-<viewport>.png
```

### 3.4 Screenshot the implementation + diff

Extend the Playwright harness (`apps/web/e2e/`) with a `redesign-verify.spec.ts`:

1. Sign in as dev owner.
2. For each surface (feed, insight-open, brain knowledge-bank, brain query+answer,
   connections, onboarding, login): navigate, wait for live data, screenshot at
   **mobile 375x812, desktop 1440x900** to `design/impl-<screen>-<viewport>.png`.
3. For each, call the **design-comparison MCP** `compare_design(reference=mockup-<screen>, implementation=impl-<screen>)` -> diff % + diff PNG to `design/diff-<screen>.png`.

The `design-comparison` MCP is installed (`~/repos/agentic-workflow/design-comparison-mcp`, registered in `~/.claude/mcp.json`). A small `scripts/dev/verify-redesign.ts` orchestrates seed -> screenshot -> diff -> report so it runs headless in one command.

### 3.5 Acceptance thresholds (per surface)

- **PASS < 2%** pixel diff at desktop (the kit's primary viewport) on the chrome
  + layout regions.
- **2-8%**: review the diff PNG; allowed only where it is answer-text variance
  (ollama wording) or live timestamps, not layout/typography/spacing.
- **> 8%**: fail, iterate.
- Plus functional gates: `scripts/dev/functional-e2e.ts` stays green (login ->
  query -> approve -> ledger hash), and `npm run e2e -w @connectai/web` passes.

## 4. Phased delivery (one PR per phase, each independently shippable + verified)

Each phase: implement to the kit spec -> seed-aligned data -> screenshot diff ->
iterate to threshold -> typecheck/lint/test/build green -> PR.

- **Phase 0 - Foundation & harness.** Port `app-kit.css`; add `icons.tsx`; align
  the demo seed to the kit's sample; build `scripts/dev/verify-redesign.ts` +
  the baseline generator + the Playwright screenshot spec; confirm dev:stack +
  ollama render real data. Deliverable: the loop runs and produces diffs against
  the *current* (unstyled) UI as a baseline-of-shame.
- **Phase 1 - App shell.** Rebuild `AppShell` to the kit sidebar + topbar
  (nav items w/ icons + counts, user footer w/ avatar + theme toggle, sensing
  pulse). Everything else renders inside it, so this lands first. Diff target:
  `app-home-*` chrome.
- **Phase 2 - Feed + Insight card + Proposal.** The atomic unit. `.insight`
  two-column observe/draft, pillars, confidence, foot actions, sent/rejected.
  Wire to `listInsights` + `listProposals` + `decideProposal`. Regenerate D4C
  branded references before diffing.
- **Phase 3 - Brain (knowledge bank + query).** `.seg` toggle; KnowledgeBank from
  `listBrainEntities`/`listBrainSummaries`/`listPolicies` mapped to the 4
  categories + pending banner from policy-proposals; QuerySection reusing the
  live `answerQuestion` path (reconcile with the Brain Workbench overlay, see
  Phase 6). Regenerate D4C branded references before diffing.
- **Phase 4 - Connections.** `.conn` rows from `listConnections` + health; one CTA
  per state. Diff vs the kit connections screen.
- **Phase 5 - Onboarding + Auth.** New `.onb` connect screen in the post-signup
  flow; restyle login/signup to the editorial card.
- **Phase 6 - Reconcile Brain Workbench overlay** with the kit's QuerySection
  (decide: inline query in the Brain tab is the canonical ask; keep the overlay
  as a global quick-ask or retire it). Resolve the earlier citations-treatment
  deviation here.
- **Phase 7 - Cleanup.** Remove obsolete CSS (`.connectai-app`, `.signal-card`,
  old layout blocks), drop now-unused MUI, prune dead palette usages.

## 5. Decisions (confirmed 2026-06-04)

1. **Bespoke rebuild.** Port the kit; drop MUI from the core surfaces (shell,
   feed, insight, brain, connections). Pixel-faithful to the handoff.
2. **Naming.** Keep ConnectAI naming (rebrand #58); adopt the kit's visual
   language, structure, and product copy.
3. **Seed-to-match-design.** The demo seed mirrors the kit's sample content
   (Northwind Studio / Jordan Diaz, the exact insights/facts/connections/query),
   so the running app reproduces the references with real rows through the real
   pipeline.
4. **Content.** Adopt the kit copy verbatim where it is product copy (eyebrows,
   headings, the insight voice, empty states).
5. **Brain IA.** Merge Ask into the Brain tab as a segmented `Query`; that is the
   canonical ask surface. Reconcile/retire the standalone `/ask` route and the
   Brain Workbench overlay in Phase 6.

## 6. Risks

- **Ollama answer variance** inflates query-screen diffs; mitigated by region
  thresholds + diffing the chrome/layout, not the answer prose.
- **JRE/Firebase emulator** required for authed screenshots; if unavailable,
  fall back to a test-only auth shim for the screenshot spec.
- **Two parallel theme branches** (theme-toggle PR #74) touch `AppShell`,
  `tokens.ts`, `index.css`; sequence this work after #74 merges or rebase to
  avoid conflicts.
- **Scope**: 7 phases is large. Each phase is independently shippable so we can
  stop/reprioritize between them.
