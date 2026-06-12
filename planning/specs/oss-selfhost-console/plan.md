# Plan: Standalone Self-Host Console

**Generated:** 2026-06-10 by officeHours
**Feature dir:** plans/20260610-105909-standalone-selfhost-console/

## TL;DR
Build a standalone operator console (`apps/selfhost-console`), separate from the cloud product SPA, that makes self-hosting ConnectAI fast and unblocked: a guided first-run setup wizard, local first-party auth by default (clearing the Firebase wall), a hand-held connect-everything flow for wiring connectors, a legible health dashboard, and an Ask query bar that runs only on the operator's own inference. Self-host DX is competitor macro's blind spot, so a genuinely easy install is where we out-execute them.

## Problem
The only way to run ConnectAI today is the cloud product SPA pointed at our infrastructure. A self-hoster (a technical operator standing it up, not the end owner) gets handed that SPA, which carries marketing, a Stripe paywall, and a hard Firebase dependency, and a blind 3 to 4 step hand-edited config bring-up with no surface telling them whether anything worked. They configure by hand and fly blind.

## Approach
Decision B with component reuse: a genuinely standalone console app with its own entry, routing, and Docker artifact, not a build flag of the product SPA. To prevent drift, extract the reusable presentational components (Ask query bar, connection cards, health widgets) from `apps/web` into a shared `packages/ui` consumed by both frontends. Add pluggable auth (local first-party default, Firebase/OIDC optional), a guarded setup/bootstrap surface that validates config and provisions the vault and migrations then self-disables, a component-level health endpoint, a deployment-mode inference guard that hard-fails on any hosted-ConnectAI path in self-host, and a lightweight file-vault profile. Leans on existing strengths: the API is already headless and OpenAPI-typed, and `packages/inference` already abstracts local vs hosted.

## Design direction (chosen 2026-06-10)
Swiss-grid · Ops dashboard (light, Quiet Instrument register), picked from a 4-variant shotgun. Persistent left nav, strict 12-col grid, dense tabular health/connections with explicit units, functional/semantic color. Full 5-screen reference mockup with every state at `~/.agentic-workflow/cobrain-os/design/shotgun/variant-2-mockup.html`. Minimalist (variant 1) is the warm-it-down fallback.

## User experience
Admin-tool, not consumer-app: dense, honest, fast. Make-or-break moments in order: (1) first-run auth choice that clears the Firebase wall in seconds, (2) a red/green OAuth connect-everything loop showing the exact redirect URL, (3) an "it's alive" health dashboard with named failure causes. Then a guided wizard with no blank `.env`, and a query bar that visibly answers on the operator's own inference. Never marketing, never a stack trace.

## Review reconciliation (2026-06-10, after autoplan five-lens review)

**Decisions made:**
- **Standalone app (Decision B): CONFIRMED** as a deliberate override of the comparison doc's "one app, two builds," on maintainability / separation-of-concerns grounds, with a shared `packages/ui` (UI primitives + data-fetching components) absorbing the duplication risk. Recorded in engineering ADR-1; ADR-2 resized to large.
- **Self-host licensing: DEFERRED** (later problem, not v1). No enforcement or conversion touchpoint is built now; this is the recorded reason the console has no billing surface.

**Critical fixes folded in (direction-independent):**
- Inference guard moved **fail-closed at the `gateway.ts` chokepoint**, covering text AND embeddings (was fail-open in the resolvers, security F4). ADR-4 + TASK-5.
- Bootstrap surface **hardened** (one-time token, tamper-evident latch, no localhost-security assumption), migration ownership moved to a single runner, runtime-config endpoint added (security F1/F2, arch #1, devex). ADR-5 + TASK-16/17/18.
- Lite file-vault **deferred** from v1 (violates binding `database.md` key-separation, security F3 + arch #2); v1 runs bundled Infisical. ADR-7, REQ-O5 deferred.
- DX claims grounded: prebuilt images (TASK-19), Ollama model-pull step (TASK-20), day-2 config editing promoted into v1 (TASK-21).
- Design: accessibility subsection + per-moment state matrix required before mockups (TASK-22).

## Blocking open questions — RESOLVED (2026-06-10)
- **Local auth → first-party local + OIDC-by-config.** Seam at `verifyToUid` + session issuance; argon2id local provider, `LocalCredential` table, signed session key in vault, first admin gated by the bootstrap token; OIDC against the operator's own external IdP (no bundled IdP); Firebase stays cloud. ADR-3, TASK-1.
- **REQ-O4 → build BYO hosted now (in v1).** Add a third `InferenceProviderKind` (operator's own base URL + key, OpenAI-compatible). "Ours vs theirs" is structural: our `GATEWAY` credential is absent in self-host, so the only hosted path is the operator's. ADR-4, TASK-23. REQ-O4 moves from deferred to in-scope.

## Open questions (remaining, non-blocking)
- Bootstrap surface: guarded mode in `apps/api` vs a separate responder (lean: guarded mode). The ADR-5 hardening contract holds either way.
- Does the console replace the `web` service entirely in self-host compose, or do both ship?
- Secret-config values (service-account JSON, OAuth secrets, BYO inference key) written by the wizard: vault, never env-on-disk/logs (lean: vault; security F7 touches this).
- BYO provider config shape: one OpenAI-compatible base-URL+key in v1 vs a named-provider matrix (lean: single OpenAI-compatible endpoint first).

## Parallel deliverable (tracked, not part of the console feature)
- **TASK-14: README "How recall works" section**, prism-coder style (named algorithms, one diagram, representative snippets, links out): governed-raw substrate, hybrid retrieval (pgvector HNSW + Postgres FTS), chunking with `Chunk.seq` + parent-retrieval, ACT-R recency re-rank, reinforce/decay/prune link graph, entity resolution, MCP bank-access query path. Showcases why ConnectAI is good for agents querying a large company dataset. Can be drafted independently of the console build.

## Domain documents
- [Product](product.md) — owner: product
- [Engineering](engineering.md) — owner: engineering
- [Design brief](design-brief.md) — owner: design
- [Tasks](TASKS.md) — owner: tech lead

## Next steps
- `/autoplan` — fan out reviews across product, architecture, design, devex, and security lenses
- `/archReview` — standalone deep architecture review (auth, bootstrap surface, inference guard are security-sensitive)
- `/cso --plan` — threat-model the auth + bootstrap + inference-guard surfaces before build
