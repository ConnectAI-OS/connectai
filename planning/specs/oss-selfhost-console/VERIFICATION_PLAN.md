# Verification & Review Plan: Self-Host Console epic

> The autonomous execution harness. Pairs with [`EXECUTION_PLAN.md`](./EXECUTION_PLAN.md) (the stage map).
> Goal: drive all stages to app-proven, review-zero PRs into `plan/oss-selfhost-console` with minimal
> human intervention, per the `/specToProvenPR` discipline (plan -> implement -> prove in the running
> app -> `/review` to zero -> open PR). No stage is "done" on green unit tests alone.

## Granted authority (founder, 2026-06-10)

- **Merge:** I merge each stage PR into `plan/oss-selfhost-console` myself once it is app-proven + review-zero (+ `/cso` clean for SEC stages). The founder keeps the gate only on the final epic -> `main` PR.
- **Run depth:** run S1 -> S10 straight through; pause only on a genuine stop condition below.
- **Proof env:** I may boot `npm run dev:stack` (docker + postgres/pgvector + Infisical + Ollama) here to prove stages against a real running app, managing boot/teardown. Known hazards: host OOM pressure, the stale-worktree vite :5173/:5174 port-CORS gotcha.

## Autonomy contract

For each stage, autonomously:
1. **Plan** the stage (scope = its TASK ids; acceptance = the traced REQ/AC in `product.md`).
2. **Branch** a stage worktree off the current epic tip (or off the prior stage's branch if it depends on unmerged work).
3. **Implement** the scope.
4. **Prove in the running app** per the stage's "Proof" below, capturing concrete evidence (command output, screenshots, traffic captures). Hermetic tests are necessary but never sufficient.
5. **Review loop to zero:** run `/review` (and `/cso` for stages marked SEC). Implement every finding, re-review, repeat until zero open findings. Do not defer findings to a follow-up.
6. **Open the PR** into the epic branch with the evidence and the review summary in the body.
7. Proceed to the next stage without asking.

### Stop conditions (when I pause for you)

I stop and ask ONLY when:
- A **product or architecture decision** arises that is not already settled in `README.md` "Decisions of record" or `engineering.md` ADRs.
- A **proof cannot be made green** after a reasonable number of attempts (genuine blocker: environment, an upstream bug, an infeasible approach).
- A **security finding** surfaces that needs a policy call (e.g. a new `database.md` carve-out).
- A **spec ambiguity or contradiction** that I cannot resolve from the docs.
- I would otherwise **exceed the merge/scope authority** you granted (see the three direction calls).

Anything covered by the spec, the decisions of record, or a recorded "lean" on a non-blocking open question, I decide and proceed, noting it in the PR.

### Review-loop definition (every stage)

- Always-on reviewers: correctness, maintainability, testing, project-standards.
- Conditional reviewers auto-selected by the diff: security (SEC stages + any auth/input/permission diff), api-contract, data-migrations, reliability, performance, the Kieran TS/Rails persona for app code.
- **Zero gate:** the PR opens only when re-review returns no open findings at the configured confidence bar. Each finding is either fixed or, if genuinely invalid, rebutted in writing in the thread.
- **SEC gate:** `/cso` (OWASP + STRIDE) must pass; any Critical/High must be fixed before the PR opens.

## Per-stage proof + review

### S1 (SEC) — Auth foundation (TASK-1, TASK-18)
- **Proof:** boot the API; create the first admin via the bootstrap path; log in with local first-party credentials end to end with **no Firebase project configured**; confirm a protected route authorizes and an unauthenticated one 401s; confirm the runtime-config endpoint drives auth-mode selection (no rebuild). Show argon2id hashing and that the session signing key is read from the vault, not env.
- **Review:** correctness, security (auth), api-contract (auth routes), testing. **SEC: `/cso`** on the auth + session surface (hashing, cookie flags, lockout, signing-key provenance, first-admin no-backdoor).
- **Done-when:** AC-1 local-login path green with zero external accounts; cloud Firebase path unchanged (regression check on `apps/web` auth).

### S2 (SEC) — Bootstrap surface + migration ownership (TASK-3, TASK-16, TASK-17)
- **Proof:** from an unconfigured instance, complete the bootstrap with the one-time token (copied from container logs) -> healthy configured stack; confirm the surface is unreachable afterward and that deleting the latch does NOT re-open it; confirm exactly one process applies migrations (no concurrent-migration race on `api` + `loop-svc` boot).
- **Review:** correctness, reliability, security. **SEC: `/cso`** on the bootstrap surface (pre-auth reachability, token entropy/leakage, replay-after-disable, TOCTOU on migrations).
- **Done-when:** AC-2 zero-hand-edited-config path green; bootstrap provably single-use.

### S3 (SEC) — Inference fail-closed guard + BYO provider (TASK-5, TASK-23)
- **Proof:** in self-host mode, capture outbound traffic for BOTH a query AND an embedding op and show **zero** calls to ConnectAI's gateway; show a hosted-gateway selection (typo/override) throws rather than falling through; configure a BYO endpoint+key and show queries/embeddings route there.
- **Review:** correctness, security, reliability. **SEC: `/cso`** on the guard (bypass paths, fail-open regressions, embeddings path parity, key handling/redaction).
- **Done-when:** AC-5 holds for query and embedding; BYO key vaulted, never logged.

### S4 — Component health aggregator (TASK-4)
- **Proof:** `/health` reports discrete db / migration / vault / inference / per-connector states; kill each dependency and show the matching component flips to a named failure within seconds; checks are non-blocking.
- **Review:** correctness, reliability, api-contract, testing.
- **Done-when:** AC-4 (named cause on dependency kill) green.

### S5 — Extract shared `packages/ui` (TASK-2)
- **Proof:** `apps/web` builds and its existing test suite is green with components consumed from `packages/ui`; visually confirm the cloud SPA is unchanged; the package is importable by a second app with an injected client.
- **Review:** maintainability, correctness, project-standards, testing, performance (bundle/build graph).
- **Done-when:** cloud SPA behavior-neutral; package data-agnostic (no `@/` leakage).

### S6 — Scaffold `apps/selfhost-console` (TASK-6)
- **Proof:** the console boots as its own app/Docker artifact; local login works; shell renders with no marketing/billing routes; consumes `packages/ui`.
- **Review:** maintainability, correctness, project-standards, Kieran-TS.
- **Done-when:** console authenticates via local auth and renders the operator shell.

### S7 — Setup wizard UI + model-pull (TASK-8, TASK-20)
- **Proof:** drive the wizard in the running console from unconfigured to healthy with zero hand-edited config; inline validation on a bad field; the Ollama model-pull shows progress and gates "ready to query." Verify against the D1 state matrix.
- **Review:** correctness, testing, Julik-frontend-races (async wizard), accessibility check vs the brief.
- **Done-when:** AC-1/AC-2 reproduced through the UI.

### S8 — Operator surfaces (TASK-9, TASK-10, TASK-11) [may split S8a/S8b]
- **Proof:** in the running console, connect a real connector via the shown redirect URL + green credential check and watch a sync; show the health dashboard flip red with a named cause on a killed dep; ask a question and confirm the answer used the operator's own inference (provider chip + no ConnectAI-gateway traffic).
- **Review:** correctness, Julik-frontend-races, reliability, accessibility, security (OAuth wiring).
- **Done-when:** AC-3 and AC-5 reproduced through the UI; every connector state from the matrix renders.

### S9 — Day-2 config editing (TASK-21)
- **Proof:** change a config value (inference provider, an OAuth credential) post-setup through the console; the change takes effect without a rebuild (via the runtime-config endpoint).
- **Review:** correctness, security (secret handling/redaction), reliability.
- **Done-when:** config is not write-once; secrets stay vaulted.

### S10 — One-command boot + images + docs (TASK-13, TASK-19, TASK-15)
- **Proof:** on a clean checkout, a single command brings the stack to a healthy, console-served state using prebuilt images (no cold source build); a cold operator follows `SELF_HOSTING.md` to a connected, queryable instance.
- **Review:** reliability, project-standards, devex (docs), data-migrations (compose/migration ordering).
- **Done-when:** the headline DX claims are reproducible from the docs alone.

### D1 — Design refine (TASK-7, TASK-22), S0 — README (TASK-14, shipped PR #195)
- D1 is a design deliverable (mockups + state matrix), proven by the mockup screenshots, not app-proving. Feeds S7/S8. S0 is a reviewed docs PR.

## Logging

Each stage appends a one-line status to `EXECUTION_PLAN.md`'s stage map (PR #, proven y/n, review-zero y/n) as it completes, so the epic state is always legible without reading every PR.
