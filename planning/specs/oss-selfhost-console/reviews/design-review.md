# Plan Design Review — Standalone Self-Host Console

**Plan:** plans/20260610-105909-standalone-selfhost-console/design-brief.md (with product.md, plan.md, engineering.md, TASKS.md)
**Reviewed:** 2026-06-10
**Lens:** DESIGN (admin-tool tone target, five key moments)
**Design system:** `DESIGN.md` (root). No `design-tokens.json` / `.impeccable.md` present; design language read from `DESIGN.md` directly (the brief points there explicitly).

---

## Verdict

This is a strong, well-targeted design brief. It correctly names the persona (a technical operator, not the cloud end-owner), commits to the right register ("instrument," not marketing), and ranks its five key moments by make-or-break order with traceable constraints (C-1..C-6) that map cleanly to product requirements. The principles ("name the cause, not the trace," "copyable truth," "one decision per step") are exactly the right spine for an admin tool, and the brief deserves credit for explicitly listing anti-goals ("the cloud product with the marketing filed off") that an implementer can actually fail against.

The gap is not direction, it is **state coverage**. The brief describes the happy-path success state of each moment vividly but specifies almost none of the loading, empty, partial, and multi-failure states that an admin tool lives or dies on, and an admin tool is precisely the genre where the *failure* states are the product. The OAuth verify loop names red/green but never pending, timeout, rate-limited, or partial-scope. The wizard is described as linear but never addresses resume-after-close, back-navigation with side effects (vault provisioned, migrations run), or the 3x-credential-fail dead-end. Accessibility is delegated wholesale to `DESIGN.md` with no feature-specific commitment, and the brief's own headline device (red/green status) is the exact color-only-status anti-pattern `DESIGN.md` forbids, yet the brief never says "with a text label." Finally, the reuse-vs-purpose-built tension (consumer query bar and connection cards pulled into an admin shell via `packages/ui`) is asserted as a clean win in the brief but is a real tone-fight that no one has been tasked to resolve. None of these are fatal; all are addressable at mockup time. The right next step is a wizard-focused mockup pass that forces every state onto the canvas before build, because TASK-7 ("approved mockups for the five key moments") is currently the only design deliverable and it is scoped to the *moments*, not their states.

---

## Ratings

| Dimension | Score | Top gap |
|---|---|---|
| Information architecture | 4/5 | Wizard step order is implied, never specified; console shell nav (post-setup) is named only as "lean operator console" with no IA. |
| Interaction states | 2/5 | Only success states are specified. Pending/partial/timeout for OAuth verify, sync, and health are absent; wizard step states undefined. |
| User flows | 2/5 | No resume-after-close, no back-navigation-with-side-effects, no 3x-fail dead-end, no sync-stall, no "configured but unhealthy" branch. |
| Error/edge UX | 4/5 | "Name the cause" is a strong, traceable principle (C-5) and maps to REQ-W1..W4, but message *content* and the multi-failure / cascading-failure case are unspecified. |
| Admin-tool consistency / anti-slop | 4/5 | Commits to real density (tables, status rows, mono, no hero imagery) and names anti-goals. Risk concentrated in the reused consumer components. |
| Accessibility | 1/5 | Delegated entirely to `DESIGN.md`; the brief's own red/green device is the color-only-status anti-pattern and is never labeled. Keyboard flow for the dense wizard/tables unaddressed. |
| Reuse vs purpose-built | 3/5 | `packages/ui` reuse is sound for drift, but the brief asserts the consumer query bar "feels familiar" without resolving the admin-vs-consumer tone fight at the seam. |
| Design-system fit | 5/5 | Correctly selects the quieter "instrument" register, names Quiet Instrument Light + Geist Mono for IDs/URLs, bans marketing motion and hero imagery. Textbook use of `DESIGN.md`. |

---

## Strongest moments

- **Persona discipline.** product.md L8 and the brief consistently separate "the operator who installs it" from "the owner who taps approve," and Scope Boundaries (brief L74-77) correctly pushes Signals-approval surfaces out of scope. This keeps the console from drifting into the cloud product.
- **The anti-goals are load-bearing.** "Like the cloud product with the marketing filed off" (brief L14) and "No marketing, no upsell, no paywall" give an implementer a concrete failure to test against, not a vibe. C-4 makes it a hard constraint with a requirement trace.
- **"Copyable truth."** The redirect-URL-as-copyable-monospace-with-one-click-copy (brief L54, L60 C-2) is the single highest-leverage detail in the whole brief: it is the exact failure point in product.md ("a single wrong character fails opaquely," L15) turned into a designed control.
- **Design-system register selection is exactly right.** Brief L82, L86-90 pick Quiet Instrument Light, Geist Mono for redirect URLs / env keys / status values / IDs, table-and-status-row density over cards-with-imagery, and minimal functional motion. This is a faithful read of the `DESIGN.md` "instrument" register and the Layout/Density and Motion sections.
- **"Name the cause, not the trace" with traces.** C-5 binds every error to a plain-language cause and traces to REQ-W1..W4, and product.md gives concrete causes (invalid field, redirect mismatch with expected value, unreachable dependency, "inference unavailable" naming the provider). This is a genuinely actionable error principle, rare in a brief.

---

## Missing states & flows (highest-value section — exhaustive)

### Moment 1 — First-run auth choice
- **No "already configured" branch from the operator's POV.** REQ-S1 routes unconfigured instances into the wizard, but the brief never specifies what the operator sees if they hit the console URL *after* setup (redirect to login? to health?). The first screen's identity depends on instance state and only one state is drawn.
- **Local-auth credential creation is undrawn.** "Working login within seconds" (brief L26) skips the actual moment: does the operator *set* the first admin username/password here, or is one generated? Where is the "create operator credential" step, its validation (password rules), and its success confirmation? This is the literal first interaction and it is missing.
- **Auth-mode switch consequences.** Picking Firebase/OIDC as the "clearly secondary" option (L26) implies a different sub-form (project id, service-account JSON upload, OIDC discovery URL). None of those field sets, their validation, or their error states are specified.

### Moment 2 — Connect-everything OAuth loop (the most under-specified moment)
- **No pending/verifying state.** The brief promises "an immediate red or green check" (L31) but credential verification against a live provider is a network round-trip. There is no spinner/verifying row, no timeout state, and no "provider unreachable vs credential rejected" distinction. Red is currently overloaded to mean four different failures.
- **No partial-success state.** OAuth can succeed for auth but fail on scope/permission (token valid, but missing a required scope). "Green" vs "red" has no room for "connected but insufficient scope, here is the scope to add."
- **3x-credential-fail dead-end (explicitly called out in the prompt).** There is no escalation path: after repeated failure, what does the operator get? A link to that provider's OAuth-app docs? A "copy diagnostic" affordance? A way to skip this connector and continue? The loop as drawn can trap the operator on one provider.
- **Redirect-URL-mismatch UX is named but not drawn.** REQ-W2 / C-2 promise the console flags a base-URL mismatch and shows the expected value, but the brief never says where this surfaces (inline on the connector screen, or as a wizard-level base-URL warning) or whether it is blocking.
- **Progress-at-a-glance is asserted, not designed.** "Progress across connectors is visible at a glance" (L31) implies a connector roster with per-row status (not-started / pending / green / red / partial), but no such roster artifact, ordering, or count is specified. This is the moment's backbone and it is one sentence.
- **First-sync states (REQ-E4, REQ-S3) are thin.** "Trigger an initial sync and watch it move" — but no empty (0 items), no stalled/stuck-sync state, no error-mid-sync, no rate-limited-by-provider, no "done with N items / M skipped" terminal summary. Sync-stall (in the prompt) has no UX.

### Moment 3 — "It's alive" health dashboard
- **Initial/loading state of the dashboard itself.** Before the first poll returns, what do rows show? "Checking…" vs blank vs last-known? Undefined.
- **Degraded/partial vs hard-down.** REQ-S2 says "degraded" but the rows are binary green/red (brief L36). Where does "vault reachable but slow," "inference responding but model not pulled," or "db reachable, migration pending" (Q-5) render? The model needs at least a third state (warn/degraded), which `DESIGN.md`'s palette supports (`--clay` for warnings) but the brief reduces to two.
- **Cascading-failure readability.** If db is down, vault and inference checks may also fail. The dashboard needs a root-cause-vs-symptom treatment so the operator sees "db is the cause, the rest are downstream," or the screen becomes a wall of red that violates "name the cause."
- **No recovery/auto-refresh affordance.** Is the dashboard live-polling (and at what cadence), or does it need a manual refresh? After a row goes green again, is there confirmation? The "it's alive" payoff has no recovery moment.
- **Per-connector health vs connector roster overlap.** Health shows "per-connector state" (L36) and the console also has a connections view (REQ-U3). The brief does not reconcile whether these are the same surface or two places showing connector status — an IA seam that will confuse the operator.

### Moment 4 — Guided wizard
- **Step order is never stated.** The brief lists decisions (base URL, auth mode, inference, vault profile, connectors) but does not commit an order. "One decision per step" (L53) is asserted yet base-URL must precede the redirect-URL display (it is derived from it), and auth/vault/inference are independent — the dependency-driven ordering is undesigned. *This is the core IA question for the wizard and it is open.*
- **Resume-after-close (in the prompt).** The operator closes the tab mid-wizard after the vault is provisioned and migrations run (irreversible side effects per ADR-5). On return: does the wizard resume at the right step, re-detect completed steps, or restart? Undefined, and the side effects make this high-stakes.
- **Back-navigation with side effects.** Can the operator go back a step after a step has provisioned the vault or written config? What is reversible? The wizard is described as forward-only ("validating as it goes") with no back-edit model.
- **Per-step states.** No empty/default, validating, field-error, step-success, or step-blocked states are specified for any step. C-1 ("working login in 2 steps or fewer") and REQ-E1 (validate → provision vault → run migrations → report readiness) imply a long-running final step with sub-progress (provisioning vault… running migrations…) that has no loading/partial/failure design.
- **The "writes the config" success state.** REQ-E1 ends in "report readiness" — what does the handoff from wizard to console look like? Is there a summary/confirmation screen ("config written, stack healthy, enter console"), or does it jump straight to health? The make-or-break "went green, land in the console" transition is unspecified.
- **Validation failure that needs a re-decision.** If inference validation fails (Ollama not reachable) at the inference step, can the operator switch to own-key inference without restarting? Cross-step error recovery is undrawn.

### Moment 5 — Ask query bar
- **States beyond success.** Only the answered state is drawn (brief L46). Missing: empty (no brain data yet — likely the *first* state a fresh operator hits, since sync may still be running), loading/streaming, "no answer found / honest decline," and the REQ-W4 "inference unavailable naming the provider" error.
- **Provider indicator states.** C-6 / REQ-E5 require showing *which* inference answered, but the indicator has no design for: which model (not just provider), local-vs-own-key distinction, or the unavailable state where there is no answering provider to show.
- **Empty-brain timing.** A fresh operator will likely query before the first sync completes. The brief never addresses the "you can ask, but the brain is still filling" state, which is the realistic first-query experience and a trust risk if it returns nothing without explanation.

### Cross-cutting
- **No global navigation / shell IA.** The brief frames "the operator console shell" (L72) but never specifies its nav. `DESIGN.md` mandates a sidebar-only shell with specific destinations (Signals, Brain, Connections, Ledger) — most of which are out of scope here. The console needs its *own* IA (Health, Connections, Ask, Settings?) and it is undefined. This is the biggest IA gap after wizard step order.
- **No "configured but unhealthy" landing.** If setup completed but a dependency died afterward, where does the operator land — console-with-red-health, or back to a remediation flow? REQ-S2 covers the state but not the routing.
- **No multi-failure error composition.** product.md REQ-W1..W4 each handle one failure; the brief never addresses two at once (invalid field *and* unreachable vault), which an admin tool routinely faces.

---

## Accessibility gaps (rated 1/5 — most urgent dimension)

- **Color-only status is the brief's headline device.** "plain green or red rows" (L36), "an immediate red or green check" (L31), red/green throughout. `DESIGN.md` Accessibility section explicitly requires "No color-only status" and "connection states need text labels." The brief never pairs red/green with a text label or icon shape. This is a direct, named contradiction with the design system and must be fixed in the brief, not deferred to mockup. Every status must carry a word (Connected / Failed / Pending / Degraded) and ideally a non-color glyph.
- **Degraded state has no non-color encoding either.** Adding `--clay` warn does not help a color-blind operator unless it is labeled and shaped.
- **No keyboard flow for the dense surfaces.** An admin tool with tables, status rows, a connector roster, and a multi-step wizard needs explicit tab order, a documented focus model (especially the long-running final wizard step and the live-polling health table), and copy-to-clipboard reachable by keyboard with confirmation. `DESIGN.md` requires "full keyboard access" and "visible focus on all interactive elements" but the brief makes no feature-specific commitment.
- **Live-region semantics for async truth.** Health rows flipping red, OAuth verify resolving, and sync progress all change without user action. None are specified as ARIA live regions, so a screen-reader operator gets no announcement of the exact state changes the brief calls the product's core value.
- **Copy-to-clipboard confirmation.** "One click to copy" (L54) needs an accessible, announced confirmation ("Redirect URL copied"), not a color-only toast.
- **Contrast under the chosen register.** Quiet Instrument Light is the right pick, but red/green status text on `--surface` must meet WCAG 2.2 AA (DESIGN.md), and dense mono IDs must not drop below readable size — unverified at brief stage.

**Recommendation:** add an explicit "Accessibility for this feature" subsection to the brief that (1) mandates label+glyph+color for every status, (2) defines keyboard order and focus for wizard and tables, (3) requires live-region announcements for health/verify/sync, and (4) defines accessible copy confirmation. Do not inherit `DESIGN.md` silently when the brief's central device conflicts with it.

---

## Reuse vs purpose-built — friction flags

- **The query bar carries consumer framing.** `DESIGN.md` defines Global Ask with "grounding, citations, freshness, and coverage" and the product onboarding's editorial pacing. The operator wants a terse instrument that names the answering provider and model (C-6). Pulling the product's Ask bar into `packages/ui` (ADR-2, brief L93) risks importing the consumer answer-card richness (Newsreader headings, generous spacing, delight motion) into an admin surface that should be dense Geist/Geist-Mono. The brief asserts "familiar" as a positive; it should instead specify what the admin variant *strips*.
- **Connection cards vs admin status rows.** `DESIGN.md` Connections uses cards with "one clear action." The brief simultaneously wants "tables, status rows… over cards-with-imagery" (L55) and to reuse the product's connection *cards* (L93). These pull opposite directions. The connect-everything roster (Moment 2) likely wants rows, not the product's cards — so "reuse connection cards" may be the wrong reuse, or the cards need a dense admin variant.
- **`packages/ui` must stay presentational, but tone is not just props.** ADR-2 keeps components data-agnostic, which solves *logic* drift but not *visual-tone* drift. A reused component themed by the instrument tokens still inherits the product's spacing, motion, and copy unless the extraction also parameterizes density/voice. Flag: the extraction task (TASK-2) is scoped as behavior-neutral and does not mention a density/register variant, so the admin tone could silently regress to consumer.

**Recommendation:** before reuse, decide per component: reuse-as-is, reuse-with-admin-variant, or purpose-build. The query bar wants an admin variant (strip citations/freshness chrome, add provider+model indicator); the connect roster likely wants purpose-built status rows over reused cards.

---

## Recommended design next step

`/design-shotgun` then `/design-mockup-web`, focused on the **wizard + connect-everything loop**, with an explicit instruction to render *every state on the canvas*, not just success.

Rationale: TASK-7 is the only design deliverable and is scoped to "the five key moments," which is why the brief has rich success states and thin failure/partial/loading states — the moments got designed, their states did not. A shotgun pass forces the wizard step-order decision (the open IA question) and the OAuth roster onto competing layouts, and a mockup pass must enumerate: pending/red/green/partial for verify, the 3x-fail escalation, resume-after-close, the degraded health third-state with labels, and the empty-brain first query. Before mockups begin, patch the brief with the **Accessibility for this feature** subsection above and a **state matrix** (per moment: empty / loading / success / error / partial / degraded) so the mockup acceptance criterion becomes "all states drawn," not "the moment drawn." Keep `/cso` in the loop for the bootstrap-surface and auth screens, since those screens render security-sensitive state (setup token, credential creation) the design must not leak.
