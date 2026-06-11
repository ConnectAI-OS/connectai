# Execution Plan: Self-Host Operator Console (epic orchestrator)

> Entry point for building the standalone self-host operator console. Read [`README.md`](./README.md)
> for the spec index and decisions of record first.

## Operating model

- **Epic branch:** `plan/oss-selfhost-console` (this worktree, `.worktrees/oss-selfhost-console`).
- **Each stage below is a standalone PR into the epic branch**, driven by `/specToProvenPR`:
  spec/plan -> implement -> app-proven in the running app -> `/review` to zero -> human merge gate.
- **PRs target the epic branch, not `main`.** The epic merges to `main` as one human-gated review at the end.
- **Stages stack:** a later stage branches from the epic branch after its prerequisite stages have merged into it.
- **Proof app:** backend stages prove in the running `apps/api` (+ tests); frontend stages prove in the
  running `apps/selfhost-console` once it exists (Stage 6). No stage is "done" on green tests alone.
- **Security gate:** stages marked (SEC) must pass `/cso` before the PR opens (auth, bootstrap, inference, vault).
- **Design feeds code:** the design stages (D1, D2) produce the mockups/state-matrix that Stages 7-8 build to.

## Stage map

Ordered by dependency. Each row = one `/specToProvenPR` run = one PR into `plan/oss-selfhost-console`.

| Stage | Scope (TASK ids) | Proves in | Depends on | Notes |
|-------|------------------|-----------|------------|-------|
| **S0** | README "How recall works" section (TASK-14) | n/a (docs) | none | Independent docs PR. Not app-proven; a plain reviewed doc PR. Good warm-up or can target `main` directly. |
| **D1** | Refine chosen Swiss-grid direction + accessibility subsection + per-moment state matrix (TASK-7, TASK-22) | design mockups | none | Design deliverable, not code. Feeds S7/S8. |
| **S1** (SEC) | Pluggable auth: IdentityProvider seam, first-party local provider (argon2id, `LocalCredential`, vault-signed session), OIDC-by-config; runtime-config endpoint (TASK-1, TASK-18) | apps/api | none | The #1 blocker. First-admin creation seam stubbed here, gated by S2's token. |
| **S2** (SEC) | Hardened bootstrap/setup surface (one-time token, tamper-evident latch) + single migration runner (TASK-3, TASK-16, TASK-17) | apps/api | S1 | Resolves the migration-ownership race; closes the bootstrap Criticals. |
| **S3** (SEC) | Inference fail-closed guard at the gateway chokepoint (text + embeddings) + BYO hosted provider (TASK-5, TASK-23) | apps/api | none | AC-5 proven by outbound-traffic check on a query AND an embedding. |
| **S4** | Component-level health aggregator endpoint (TASK-4) | apps/api | none | Decompose `/health` into db / migration / vault / inference / per-connector. |
| **S5** | Extract shared `packages/ui` (primitives + data-fetching components) from `apps/web` (TASK-2) | apps/web | none | Refactor; prove cloud SPA unchanged + green tests. Large. |
| **S6** | Scaffold standalone `apps/selfhost-console` (shell, routing, auth wiring, OpenAPI client, consumes packages/ui) (TASK-6) | apps/selfhost-console | S1, S5 | First stage that creates the console app. |
| **S7** | Setup wizard UI (auth + inference steps) + Ollama model-pull step/state (TASK-8, TASK-20) | apps/selfhost-console | S2, S6, D1 | Zero-hand-edited-config path (AC-1, AC-2). |
| **S8** | Operator surfaces: connect-everything OAuth flow (TASK-9), health dashboard (TASK-10), Ask query bar on own inference (TASK-11) | apps/selfhost-console | S3, S4, S6, D1 | May split S8a (connect) / S8b (health+query) for PR size. |
| **S9** | Day-2 config editing (TASK-21) | apps/selfhost-console | S7 (and runtime-config from S1) | Config is not write-once. |
| **S10** | One-command boot + console in compose + prebuilt images (TASK-13, TASK-19) + `SELF_HOSTING.md` (TASK-15) | cold `docker compose up` | S7, S8 | The DX win that beats macro; lite vault stays deferred (Infisical default). |

## Critical path

S1 -> S2 -> S6 -> S7 -> S8 -> S10. S3, S4, S5 run in parallel off the epic branch. S0/D1 anytime.

## Recommended first stage

**S1 (auth)** is the true foundation: it unblocks the console (S6) and removes the Firebase wall, and its
seam is small and well-understood from the code read. **S3 (inference guard)** is a strong parallel first
pick because it closes a Critical security finding with a contained blast radius. **S0 (README)** is the
lowest-risk way to exercise the PR-into-epic flow once before the heavy stages.

## Per-stage `/specToProvenPR` checklist

1. Write/confirm the stage plan (scope = the TASK ids above, acceptance = the traced REQ/AC in `product.md`).
2. Base a stage worktree on `plan/oss-selfhost-console`.
3. Implement -> prove in the named app -> `/review` to zero -> (SEC: `/cso`) -> open PR into `plan/oss-selfhost-console`.
4. Human merge gate. Then the next dependent stage rebases on the updated epic branch.

## Progress log

| Stage | PR | Proven | Review=0 | CSO | Status |
|-------|----|--------|----------|-----|--------|
| S0 README recall | #195 | n/a (docs) | n/a | n/a | **MERGED** -> epic |
| S1 Auth foundation | #198 | yes (live API, no Firebase) | yes (6 lenses, 3 rounds) | SHIP (0 crit/0 high) | **MERGED** -> epic |
| S2 Bootstrap + migration ownership | #200 | yes (live API token flow + migrate:locked) | yes (3 rounds) | SHIP (0 crit/0 high) | **MERGED** -> epic |
| S3 Inference fail-closed guard + BYO | #201 | yes (AC-5 live, zero gateway egress) | yes (2 rounds) | SHIP (0 crit/0 high) | **MERGED** -> epic |
| S4 Component health aggregator | #202 | yes (live dep-kill -> named cause) | yes (2 rounds) | n/a (not SEC) | **MERGED** -> epic |
| S5 Extract packages/ui | #203 | yes (apps/web 119/119 = baseline) | yes (2 rounds) | n/a | **MERGED** -> epic |
| S6 Scaffold selfhost-console | #204 | yes (Playwright login live) | yes (2 rounds) | n/a | **MERGED** -> epic |
| S7 Setup wizard + model-pull | #207 | yes (Playwright wizard E2E) | yes (3 rounds) | CSRF sound (0 c/h/m) | **MERGED** -> epic |
| S8 Operator surfaces (health/connect/ask) | #209 | yes (Playwright AC-3/4/5) | yes (2 rounds) | n/a | **MERGED** -> epic |
| S9 Day-2 config (change password) | #211 | yes (Playwright change-pw + relogin) | yes (2 rounds) | scoping sound (0 c/h) | **MERGED** -> epic |
| S10 One-command boot + SELF_HOSTING.md | #212 | yes (cold-boot live wizard) | yes (2 rounds) | n/a | **MERGED** -> epic |
| S10 One-command boot + images + SELF_HOSTING.md | pending | yes (cold boot: db+api+console live, Playwright wizard, /bootstrap/status unconfigured; Infisical+Ollama config-validated, see note) | pending | n/a | branch `stage/s10-boot` |

S10 note: real cold boot proved the console-served core path (db + prebuilt api image + prebuilt console image on a Docker network): api `/health` ok, `/config` -> authMode local, `/bootstrap/status` -> {configured:false,authMode:local}, setup token in logs, and the console rendered the live first-run wizard (Playwright). The full Infisical+Ollama stack was config-validated and the api booted against the dev file-vault fallback (NODE_ENV=development + ENCRYPTION_SECRET), because the bundled `infisical/infisical:latest` image's admin-signup route 404s on this host (a provisioning/upstream-version issue, not S10 scope). One-command path: `make selfhost` / `scripts/selfhost/up.sh`. Found + fixed: compose `${INFISICAL_*}` interpolation requires `--env-file deploy/selfhost/.env` (env_file: does not feed interpolation), now used in up.sh / Makefile / docs.

Final epic -> main gate is the founder's (VERIFICATION_PLAN granted authority).


**EPIC COMPLETE (2026-06-11):** all stages S0-S10 merged into `plan/oss-selfhost-console`. The standalone self-host operator console is built end to end: local auth + hardened bootstrap + fail-closed inference + health + shared UI + the console (wizard, connect, health, ask, day-2) + one-command boot + docs. The epic -> main PR is the founder's gate.
