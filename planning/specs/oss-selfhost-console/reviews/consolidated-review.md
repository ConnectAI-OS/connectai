# Consolidated Plan Review — Standalone Self-Host Console

**Plan:** `plans/20260610-105909-standalone-selfhost-console/plan.md`
**Reviewed:** 2026-06-10
**Lenses applied:** product · arch · design · devex · security

> Every lens read the spec AND the real code (`apps/web`, `apps/api`, `packages/inference`, `packages/vault`, `docker-compose.selfhost.yml`, `.claude/rules/database.md`). The findings below are grounded, not abstract. Three lenses independently converged on the same two or three load-bearing problems, which is the strongest signal here.

## Headline

The thesis is right (self-host DX is macro's blind spot and our white space) and the ADRs attack the right blockers in the right order. But the plan as written has **two Critical security surfaces that fail open**, a **lite-vault profile that violates a BINDING rule**, **headline DX claims that the current build pipeline cannot meet**, and it **silently overrode the recommendation that spawned it** (the comparison doc said "one app, two builds, not two apps"; the plan chose the rejected standalone option at a 3-5x effort multiplier). None of this is fatal. It means: reconcile one architecture decision, cut/harden two surfaces, and patch the spec before anyone writes code.

## Top tensions (cross-lens)

1. **Standalone app (Decision B) vs the comparison doc's "one app, two builds" — and a 3-5x cost.**
   *Lenses: product + arch.* `OSS_SELFHOST_COMPARISON.md` §3.4 explicitly recommended a feature-flagged operator build (S-M effort) and rated the standalone path as the rejected alternative. The plan chose standalone `apps/selfhost-console` + a `packages/ui` extraction (~6-9 eng-weeks). Arch confirms a second app is genuinely cheap (`apps/web` injects its token through one seam, `setAuthTokenGetter`), but also that the reuse targets are **49 data-fetching, `@/`-aliased page-level components, not pure presentational primitives**, so the `packages/ui` extraction (TASK-2) is larger than "medium." *Note: you explicitly chose B with component reuse, so this is a tension to reconcile consciously, not relitigate. Resolution options: (a) keep B, accept and budget the cost, and down-scope `packages/ui` to a few genuinely shared primitives; (b) ship a `selfhost` flag on `apps/web` for v1 to validate demand, then split to a standalone app once proven. Either is defensible; the plan should record WHY, which it currently does not.*

2. **Easy self-host vs the paid-production BSL model.**
   *Lenses: product (+ security context).* The comparison doc's own logic (§2.2) is that easy self-host is exactly what makes the BSL production-right a giveaway. This console builds maximal convenience and, by REQ-U5, strips every billing/license surface, so there is **no license touchpoint and no enforcement anywhere**. All five success metrics are install-DX metrics; **none measure license conversion**. The feature can fully succeed and move zero dollars. This is a founder decision, not an engineering one, and it should be made before the weeks are spent.

3. **The browser setup wizard is simultaneously the highest-effort, highest-security-risk, and least-essential piece.**
   *Lenses: product + security + devex converge.* Security rates the bootstrap surface a **Critical pre-auth remote secret-writing primitive** (F1/F2). Product notes a **CLI `.env` generator gets ~80% of the win** without browser-driven secret provisioning. Devex notes a runtime wizard collides with **build-time-baked `VITE_*` config**. Three lenses, one conclusion: **downgrade the first-run wizard to a CLI/headless config generator for v1**, or invest heavily to harden it. The browser wizard is a v2 nicety, not the MVP.

4. **"Make it easy" DX claims vs the actual build/runtime pipeline.**
   *Lenses: devex + arch.* `docker-compose.selfhost.yml` declares `build:` from source (no published images), so first `up` is a cold multi-image `npm ci` + `vite build`. The default Ollama path can't answer a query until **multi-GB models finish downloading**. `VITE_*` is baked at build time, so a runtime wizard can't rewrite the base URL without a runtime-config endpoint no task covers. Verdict on the headline metrics: "<5 min to login" **Optimistic**, "queryable in 5 min" **Unrealistic on the default profile**, "one-command boot" **Optimistic-to-Unrealistic** as written.

5. **Day-2 / upgrade gap.**
   *Lenses: devex + design.* The wizard self-disables after first config (ADR-5), so there is **no surface to change a value later**, regressing to the exact hand-edited-`.env` state the spec promised to kill. Upgrades between versions are out of scope, but migrations already run on every container boot, which interacts badly with the bootstrap surface (see arch #1). Promote open-question Q-5 into v1 scope as a day-2 config story.

## Per-lens highlights

### Product — verdict: ITERATE
- **Top wins:** correctly identifies pluggable auth as the real #1 blocker; the inference guard and component-health items are genuine competitive wins vs macro.
- **Top gaps:** [HIGH] buyer ≠ persona, zero revenue link in the metrics; [HIGH] self-host-vs-paid-production tension unaddressed; [MED] wizard is highest-effort/highest-risk yet least essential; [MED] `packages/ui` refactor touches the revenue-bearing cloud SPA to serve the non-revenue app.
- **Recommended v1 cut:** drop the standalone app + `packages/ui` (ship behind a flag), downgrade wizard to CLI, defer lite vault, move TASK-14 out. Takes ~7-11 weeks → ~3-4 and removes both worst security surfaces while keeping every real macro-beating win.
- File: `product-review.md`

### Architecture — verdict: NEEDS WORK (Complexity 6/10, Scalability 7/10, Maintainability 7/10)
- **Validates cleanly:** ADR-1 (clean SPA seam), ADR-4 mechanism exists (two-provider selection, ollama already self-host default), ADR-3's true abstraction boundary is the ~30-line `resolveAuth()` in `middleware/auth.ts`.
- **Load-bearing findings:** (1) **migration-ownership race** — migrations already run on every container boot via Dockerfile `CMD`, `api` + `loop-svc` boot concurrently (the Dockerfile itself flags `dk-1`); the bootstrap surface owning migrations collides with this and nobody decided ownership. (2) **lite vault crosses a fail-closed guard** (`infisical-client.ts:127` throws in production; file store is per-container `/tmp`, so api writes a credential `loop-svc` can't read, no lock, silent corrupt→fresh data-loss). (3) **"RLS" is actually ALS** (`session-context.ts` AsyncLocalStorage default-deny `$extends`); Firebase-UID→`authSubjectId` mapping and the Bearer-for-mutations CSRF gate are unaddressed. (4) **inference guard must cover embeddings** (separate selector defaults to gateway). (5) ADR-2 bigger than medium (49 files). (6) ADR-6 health is a hardcoded `status:"ok"` stub, so net-new not "extend."
- **Riskiest task:** TASK-3 (bootstrap). **Longest pole:** TASK-1 + TASK-2 → TASK-6.
- File: `arch-review.md`

### Design — verdict: strong direction, under-specified states
- **Ratings:** IA 4/5 · Interaction states **2/5** · User flows **2/5** · Error UX 4/5 · Admin consistency 4/5 · **Accessibility 1/5** · Reuse-vs-purpose-built 3/5 · Design-system fit 5/5.
- **Highest-value gaps:** the OAuth verify loop (Moment 2) specifies only success; "red" is overloaded for four distinct failures with no pending/partial-scope/timeout/3x-fail-escalation; the connector roster is asserted with no artifact. **Accessibility directly contradicts `DESIGN.md`** — the headline red/green device is color-only status with no label/glyph, plus no keyboard model for dense wizard/tables and no live-region announcements for the async changes the brief calls the core value. Wizard step order (the central IA decision) is undefined; resume-after-close is high-stakes because ADR-5 has irreversible side effects. Health needs a third "degraded" state (`--clay`) and root-cause-vs-symptom treatment or it becomes a wall of red.
- **Next step:** patch the brief with an accessibility subsection + per-moment state matrix, then `/design-shotgun` → `/design-mockup-web` on the wizard + connect loop with "render every state" as the acceptance criterion.
- File: `design-review.md`

### Devex — verdict: correctly framed, headline claims assume the hard parts are solved
- **Three highest-severity gaps:** (1) **images build from source, not pulled** — no publishing task, cold first `up` blows the time budget; (2) **Ollama multi-GB model-pull time bomb** — buried in an `.env` comment, never a wizard step, makes "queryable in 5 min" unrealistic; (3) **build-time `VITE_*` vs runtime wizard** — needs a runtime-config endpoint no task covers.
- **Also:** OAuth-app registration under-scoped (irreducible, per-provider, Google verification can take days); no headless/SSH diagnostics story; console has no healthcheck/`depends_on`; lite-vault selected in two places (wizard vs compose profile); SELF_HOSTING.md (TASK-15) sequenced last and under-budgeted despite being the load-bearing artifact for a won't-read-source persona.
- File: `devex-review.md`

### Security — verdict: HIGH risk, FIX-CRITICAL-FIRST (16 findings: 4 Critical, 3 High, 7 Med, 2 Low)
- **F1/F2 (Critical) bootstrap surface:** a network-reachable endpoint that provisions the vault, writes secrets, and runs migrations **before any operator exists** = remote pre-auth secret-writing primitive. "Bind to localhost" is meaningless in the shipped Docker/reverse-proxy topology (API binds `0.0.0.0` in-container; X-Forwarded spoofing). The "disabled" latch storage/tamper-resistance is unspecified; a resettable boolean re-opens it (replay-after-disable).
- **F3 (Critical) file AES vault conflicts with BINDING `database.md` §5/§7:** AES key in `ENCRYPTION_SECRET` (env) + ciphertext JSON on the **same disk** (`/tmp` default) = key+crown-jewel secrets co-located = no key separation. Promoting it to "supported" violates the binding rule and needs an explicit founder carve-out.
- **F4 (Critical) inference guard fails OPEN:** `resolveDefaultModel()`/`resolveDefaultEmbeddingModel()` in `packages/inference/src/models.ts` pick Ollama only on `COBRAIN_INFERENCE_PROVIDER==="ollama"`; every other value, typo, or model override falls through to the hosted Vercel gateway. That is exactly the privacy failure REQ-W4/AC-5 promise to prevent. Text and embeddings are separate selectors. Fix must **throw at the gateway chokepoint (`gateway.ts`), fail-closed**, not in the resolvers.
- **2 explicit `database.md` BINDING conflicts:** F3 (vault key-separation) and F7 (OAuth secrets via UI vs "no secrets in DB / never in logs"), plus F4 undermining the governed-raw trust claim.
- File: `security-review.md`

## Recommended next actions

1. **Patch the spec to fail-closed and de-scope the two Critical surfaces — before any build.** Concretely: (a) move the inference guard to a fail-closed throw at the `gateway.ts` chokepoint covering BOTH text and embeddings (security F4, arch #4); (b) downgrade the first-run browser wizard to a CLI/headless config generator for v1 and either drop the network-reachable bootstrap surface or give it a one-time high-entropy token + tamper-resistant latch + non-localhost-dependent guard (product + security F1/F2 + devex); (c) drop the lite file-vault from v1 OR get an explicit founder carve-out against `database.md` §5/§7 and fix the per-container `/tmp` split (security F3, arch #2). — *Raised by: security, product, arch, devex (convergent).*

2. **Get the two founder decisions that gate the weeks of work.** (a) Strategic: does easy self-host need a license touchpoint / enforcement, or is the open self-host instance deliberately ungated and conversion happens elsewhere? (b) Architecture: consciously confirm Decision B (standalone app) despite the comparison doc's "one app, two builds" recommendation and the 3-5x cost, OR ship behind a flag for v1 to validate demand first. Record the rationale in the spec either way. — *Raised by: product (+ arch).*

3. **Make the DX claims real or restate them.** Add tasks for: publishing prebuilt images (no cold source build on first `up`), a model-pull step/state in setup (the Ollama time bomb), a runtime-config endpoint so config survives a build, a day-2 config-edit surface (promote Q-5), the migration-ownership decision, and SELF_HOSTING.md sequenced earlier. Then rewrite the headline metrics to what's actually achievable (e.g. scope "<5 min" to login on prebuilt images, not first query on a cold model pull). — *Raised by: devex (+ arch + design).*

## Lens status

| Lens | File | Status |
|---|---|---|
| Product | product-review.md | ✓ ITERATE |
| Architecture | arch-review.md | ✓ NEEDS WORK |
| Design | design-review.md | ✓ strong direction, under-specified states |
| Devex | devex-review.md | ✓ claims need grounding |
| Security | security-review.md | ✓ HIGH, fix-critical-first |
