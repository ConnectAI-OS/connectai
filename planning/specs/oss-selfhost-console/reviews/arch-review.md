# Architecture Review: Standalone Self-Host Console

_Reviewed by `/archReview` on 2026-06-10. Validated against the live codebase at `.claude/worktrees/oss-selfhost-comparison` (worktree of `main`)._

## Verdict: NEEDS WORK (sound thesis, three under-scoped ADRs)

The plan is directionally correct and leans on real, verified strengths: `apps/web` truly is a decoupled SPA (it imports only the generated OpenAPI client and injects the auth token through a single seam), `packages/inference` already has a clean two-provider chokepoint with `GATEWAY` vs `OLLAMA` selection, and `COBRAIN_INFERENCE_PROVIDER=ollama` is already the self-host default in `deploy/selfhost/.env.example`. Those facts make ADR-1, ADR-4, and ADR-6 cheaper than a naive read would suggest. But three ADRs are materially under-scoped against what the code actually does, and the under-scoping is on exactly the security-sensitive surfaces the plan itself flags:

1. **ADR-5 (bootstrap "runs migrations")** collides with the fact that migrations *already* run on every container boot via the Dockerfile `CMD` (`npm run db:migrate -w @connectai/database && tsx ...`), and `api` + `loop-svc` both start concurrently against the same DB. The bootstrap surface does not own migrations today; the container entrypoint does. This is not addressed, and the existing setup has a documented race (Dockerfile `dk-1`).
2. **ADR-7 (lite vault)** is gated by a deliberate fail-closed guard: `infisical-client.ts` throws if `NODE_ENV === 'production'` and Infisical is unset. Self-host runs `NODE_ENV=production`. "Selectable in the wizard" is not enough; you must intentionally weaken a production safety guard, and the file store has real concurrency/scaling defects (whole-file read-modify-write, no lock, 1000-entry cap) shared across `api` and `loop-svc` containers that do not share `/tmp`.
3. **ADR-3 (pluggable auth)** is the biggest lift but the cut is *better* than the plan describes: the real abstraction boundary is the ~30-line `resolveAuth()` that maps a credential to `{userId, workspaceId}`, and tenancy is enforced by **application-level ALS `$extends` default-deny, not Postgres RLS** (database.md says "RLS" but `session-context.ts` is an `AsyncLocalStorage`). That is good news, but the plan and `database.md` are out of sync on the mechanism, and the Firebase-UID -> `User.authSubjectId` identity mapping for existing rows is unaddressed.

None of these are fatal. They are "the estimate is light and the riskiest 20% is hand-waved." Fix the three above and this is SOUND.

## Scores

| Dimension | Score (1-10) | Notes |
|-----------|:---:|-------|
| Complexity | 6 | Reasonable cuts, but ADR-3/5/7 each hide a sub-problem the plan treats as a one-liner. Component "extraction" is page-level features, not primitives. |
| Scalability | 7 | Single-operator target makes most scale questions moot; the real risk is concurrency between `api` and `loop-svc` (migrations, file vault), not load. |
| Maintainability | 7 | `packages/ui` single-source is the right call; the inference chokepoint and OpenAPI client make the console genuinely cheap to keep in sync. |

## Component Diagram

```mermaid
graph TD
  subgraph Frontends
    WEB[apps/web cloud SPA<br/>Firebase auth, marketing, billing]
    CON[apps/selfhost-console NEW<br/>wizard, health, connect, ask]
    UI[packages/ui NEW<br/>data-agnostic presentational]
  end
  subgraph API[apps/api Fastify]
    AUTHHOOK[middleware/auth.ts<br/>createAuthHook]
    RESOLVE[resolveAuth -> userId, workspaceId]
    AUTHPROV[auth-provider abstraction NEW<br/>local / firebase / oidc]
    BOOT[bootstrap surface NEW<br/>guarded, self-disabling]
    HEALTH[health-controller.ts<br/>STUB today -> component report NEW]
    OAUTH[routes/oauth/:provider/authorize<br/>redirect URL]
  end
  subgraph Packages
    INF[packages/inference<br/>dispatchLLMCall / embed<br/>GATEWAY vs OLLAMA]
    GUARD[deployment-mode guard NEW]
    VAULT[packages/vault<br/>infisical-client + AES file fallback]
    DB[(packages/database<br/>Prisma + ALS default-deny)]
  end
  WEB --> UI
  CON --> UI
  WEB -->|OpenAPI client + Bearer| API
  CON -->|OpenAPI client + session| API
  AUTHHOOK --> RESOLVE --> AUTHPROV
  AUTHPROV -.local.-> DB
  AUTHPROV -.firebase.-> FB[Firebase Admin]
  RESOLVE --> RUNWS[runWithWorkspace ALS]
  RUNWS --> DB
  BOOT --> VAULT
  BOOT --> DB
  HEALTH --> DB
  HEALTH --> VAULT
  HEALTH --> INF
  INF --> GUARD
  GUARD -.self-host: refuse.-> GW[Vercel AI Gateway<br/>ConnectAI hosted inference]
  INF --> OLL[Ollama local]
  VAULT --> INFIS[Infisical]
  VAULT --> FILE[(AES file store)]
```

## Data Flow Diagram

```mermaid
flowchart LR
  OP[Operator] -->|1 first run| WIZ[Console wizard]
  WIZ -->|POST config| BOOT[Bootstrap surface]
  BOOT -->|validate| VAL{config valid?}
  VAL -- no --> WIZ
  VAL -- yes --> VPROV[provision vault]
  VPROV --> MIG[run migrations]
  MIG --> PERSIST[persist config + flip configured flag]
  PERSIST --> DISABLE[self-disable bootstrap]
  OP -->|2 login| AUTH[auth-provider local]
  AUTH --> SESS[first-party session cookie]
  OP -->|3 connect| OAUTHF[OAuth wiring + redirect URL]
  OAUTHF --> VAULTW[(vault: cred_id)]
  OP -->|4 ask| Q[query -> dispatchLLMCall]
  Q --> GUARD{deployment-mode}
  GUARD -- self-host + GATEWAY --> FAIL[hard error]
  GUARD -- OLLAMA --> ANS[answer on operator inference]
```

## Sequence Diagram (the make-or-break flow: first run to healthy)

```mermaid
sequenceDiagram
  participant OP as Operator
  participant CON as Console
  participant BOOT as Bootstrap (apps/api guarded)
  participant DB as Postgres
  participant VAULT as Vault
  participant LOOP as loop-svc

  OP->>CON: docker compose up; open console
  CON->>BOOT: GET /bootstrap/status
  BOOT-->>CON: { configured: false }
  CON->>OP: render wizard (auth, inference, vault)
  OP->>BOOT: POST /bootstrap/apply (config)
  BOOT->>BOOT: validate every field (name invalid field on fail)
  BOOT->>VAULT: provision (Infisical OR lite file)
  BOOT->>DB: prisma migrate deploy
  Note over BOOT,DB: RACE: api CMD + loop-svc already migrate on boot
  BOOT->>DB: write configured=true (single source of truth?)
  BOOT-->>CON: ready
  BOOT->>BOOT: self-disable (assert in /health)
  CON->>OP: route to operator console
  OP->>CON: login (local auth)
  CON-->>OP: session established
```

## Top Risks

| # | Risk | Impact | Likelihood | Mitigation |
|---|------|--------|------------|------------|
| 1 | Migration ownership conflict: `Dockerfile` `CMD` already runs `migrate deploy` on boot; ADR-5 also wants bootstrap to run migrations. `api` + `loop-svc` boot concurrently (Dockerfile `dk-1`). | High | High | Decide one owner. Make migration a one-shot init service in compose (`depends_on: service_completed_successfully`), remove it from both app `CMD`s, and have the bootstrap surface either gate on that init or BE that init. Do not run it in three places. |
| 2 | Lite vault crosses a fail-closed production guard. `infisical-client.ts:127` throws when `NODE_ENV==='production'` and Infisical unset; self-host is `NODE_ENV=production`. | High | High | Add an explicit `VAULT_PROFILE=file` opt-in that is honored *only* alongside an acknowledged `SELF_HOST=1`, not a silent prod weakening. Document that file-vault holds OAuth-token plaintext in one AES file. |
| 3 | Auth becomes our security surface; session + credential store is net-new. Identity mapping for existing Firebase rows (`User.authSubjectId`) is unaddressed. | High | Medium | Gate behind `/cso`. Define `authSubjectId` namespace per provider (e.g. `local:<uuid>`) so providers cannot collide. First-party session: httpOnly, secure, SameSite, rotation, the existing Bearer-for-mutations CSRF gate (`auth.ts:34`) must still hold for cookie sessions. |
| 4 | Inference guard is enforceable at one chokepoint but the leak path is the GATEWAY embed default, not just text. `resolveDefaultEmbeddingModel()` returns the **GATEWAY** `PROD_EMBED` when env != ollama. | Medium | Medium | Put the guard at provider-resolution (`resolveDefaultModel` + `resolveDefaultEmbeddingModel` + `lookupModel`/`lookupEmbeddingModel`), not at the runner. Refuse any `provider==='GATEWAY'` whose slug is ConnectAI-owned in self-host mode. Cover BOTH text and embed. |
| 4b | File vault shared across containers: `api` and `loop-svc` write `cred_*` secrets, but `/tmp/cobrain-local-secrets.json` is per-container in Docker. The console connect-flow would write a credential the loop-svc cannot read. | High | High | The lite store needs a shared volume mount; whole-file write has no lock (last-writer-wins corruption under concurrent connector adds). Fix both before promoting it. |
| 5 | `packages/ui` extraction is larger than "presentational." The reuse targets (`features/ask`, `features/connections`, `features/brain`) are page-level feature components that fetch via the generated client and use `@/` aliases (49 files use `@/`). | Medium | High | Extract leaf primitives + dumb cards first (props-in, no fetch), keep data-fetching in each app. Budget for de-aliasing `@/` imports and a shared MUI/Tailwind/theme story (web bundles MUI + Tailwind v4 + a lifted theme). |
| 6 | Bootstrap surface re-enable / persistence: what stores `configured`, and what if it half-runs (vault provisioned, migrations failed, flag unwritten)? | High | Medium | Make `apply` idempotent and re-runnable; derive `configured` from observable state (migrations applied AND vault reachable AND admin user exists), not a single boolean a partial run could desync. Bind to localhost + one-time token during config. |
| 7 | Plan vs source-of-truth doc tension: `OSS_SELFHOST_COMPARISON.md` recommended a *feature-flagged build of the same app*; the operator chose Decision B (separate app). | Low | n/a | Fine as an operator override, but record it: the comparison doc is now partially superseded and should say so to avoid future confusion. |

## ADR-by-ADR Validation

### ADR-1: Standalone console app — VALID, cheap
Confirmed: `apps/web` imports only `@/services/generated/api-client` and injects the token through `setAuthTokenGetter` (`apps/web/src/services/api.ts`), so a second Vite app consuming the same OpenAPI client is genuinely independent. No workspace-package import to untangle on the API-client axis. Note Q-3 (does `web` ship in self-host too): the compose `web` service bakes Firebase build args (`VITE_FIREBASE_*`), so if you keep it, it still demands Firebase config at build. Recommend the console *replaces* `web` in the self-host compose.

### ADR-2: Extract `packages/ui` — VALID but under-scoped
The reusable surfaces (`AskPage`/`AnswerView`, `ConnectionsPage`/`ConnectionHealth`, `BrainPage`/`QueryWorkbench`) are **feature components**, not pure presentational primitives: they fetch via the generated client and rely on the `@/*` path alias (49 files). "Move reusable, data-agnostic components" requires first *creating* the data-agnostic versions (split fetch from render), then resolving the shared toolchain (MUI 7 + Tailwind v4 + `@/theme`). Turbo implication: a new `packages/ui` needs `build` outputs wired and both apps gain a `^build` dependency on it; otherwise the console's Vite dev server consumes raw TS (fine) but the Docker build graph must include it. Land this first and independently (as the plan says) and verify the cloud SPA after — that sequencing is correct.

### ADR-3: Pluggable auth — VALID, and the cut is better than stated
The real seam is `resolveAuth(prisma, authorization, sessionCookie, isMutating)` in `apps/api/src/middleware/auth.ts:134`, which returns `{userId, workspaceId}`; `createAuthHook` then calls `runWithWorkspace(workspaceId, done)`. Introduce an `AuthProvider` interface with one method `verifyToPrincipal(credential, source) -> {subjectId} | error`; `resolveAuth` keeps the `User.authSubjectId -> workspaceId` resolution provider-agnostic. Key facts the plan misses:
- **It is not Postgres RLS.** `session-context.ts` is an `AsyncLocalStorage` default-deny `$extends`. `database.md` calls it "RLS"; the plan inherits that wording. Tenancy does not change, but say "ALS default-deny" so nobody builds a Postgres-RLS auth assumption.
- **Identity mapping.** Existing rows have a Firebase UID in `authSubjectId`. Local provider must namespace its subject ids (e.g. `local:<uuid>`) to avoid collision and to let a future operator migrate. `UID_PATTERN` (`auth.ts:27`) already allows `[a-zA-Z0-9_-]` but not `:` — that pattern must be widened or the namespace scheme adjusted.
- **Session model.** The CSRF gate (`MUTATING_METHODS` requires Bearer, refuses cookie-only) is load-bearing. A local cookie-session provider must either keep that invariant (mutations carry a CSRF token / Bearer-equivalent) or the gate must be re-expressed for the new session type. This is the part `/cso` must scrutinize.
- Q-2 (build vs adopt): given a session/credential store is small and the ALS plumbing already exists, a minimal first-party store is viable, but argon2/scrypt hashing + session rotation are non-negotiable. A bundled OIDC IdP is heavier than the Firebase wall it replaces and contradicts the "login in seconds" goal.

### ADR-4: Inference deployment-mode guard — VALID, enforce at resolution and cover embeddings
`packages/inference` supports the guard cleanly, but place it correctly. Provider selection happens in `resolveDefaultModel()` / `resolveDefaultEmbeddingModel()` / `lookupModel()` / `lookupEmbeddingModel()` (`models.ts`), keyed on the entry's `provider: 'GATEWAY' | 'OLLAMA'`. The single chokepoints are `dispatchLLMCall` (text) and `embed`/`embedRaw` (embeddings) — there are **two**, and the plan must name both (the embed default is GATEWAY `PROD_EMBED` whenever env != `ollama`, `models.ts:207`). Recommended mechanism: a `deploymentMode()` check (self-host) that, at resolution time, rejects any `GATEWAY` entry pointing at a ConnectAI-owned slug, returning a typed hard error (mirror `ERROR_LLM_PROVIDER_UNREACHABLE`). Important nuance: REQ-O4 *allows* the operator's own hosted key. So the guard is "no ConnectAI-billed gateway," not "no hosted." If the operator brings `AI_GATEWAY_API_KEY`, that is *their* gateway account — the guard must distinguish "our gateway credential" from "their hosted provider," which today is the same `gateway.ts` path. That distinction does not exist in code yet and is the subtle part of ADR-4. AC-5's outbound-traffic check is the right backstop.

### ADR-5: Guarded bootstrap surface — NEEDS REDESIGN around existing migration ownership
The biggest gap. Migrations are **not** unowned today: `Dockerfile` `CMD` runs `npm run db:migrate` before starting the api, and the Dockerfile itself flags the multi-replica race (`dk-1`); `loop-svc` deliberately does *not* migrate (`Dockerfile.loop-svc:13`) and depends on the api having done so. So:
- If the bootstrap surface also runs migrations, you now have two owners (container CMD + bootstrap). Pick one. Cleanest: a one-shot `migrate` init service the app/loop-svc/bootstrap all gate on.
- "Guarded mode in `apps/api` that self-disables" (Q-1): a guarded mode *inside* the long-lived api is reachable from the same port the product serves — re-enable risk if the `configured` flag is ever cleared or desynced. Prefer deriving `configured` from observable state (migrations applied + admin user exists + vault reachable) rather than a writable boolean. Bind to localhost + one-time token while unconfigured.
- Half-run failure modes are unaddressed: vault provisioned but migration fails; flag written but vault unreachable. Make `apply` idempotent and safe to re-run; never leave a state where the surface is disabled but the stack is not actually ready.
- `provision-infisical.sh` today writes `INFISICAL_*` back into the `.env` *file*. A wizard wrapping it must either own that file write or move to a different config-persistence path (Q-4). Writing secrets to `.env` while also offering a vault is a mixed posture worth resolving.

### ADR-6: Component-level health aggregator — VALID, but it is net-new, not "extend"
`health-controller.ts` is a hardcoded stub: `return { ok: true, data: { service, status: "ok" } }`. There is nothing to "build on." That is fine (it is a small build), but the plan's "cheap to build on the existing endpoint" oversells reuse. Make the checks cheap and non-blocking as stated: a migration check is a `_prisma_migrations` count or `prisma migrate status`, vault is a cheap `readSecret` probe of a sentinel, inference is a tiny `/api/tags` (Ollama) or a cached last-call status (do NOT run a real generate on every poll), and per-connector state should read stored connection rows, not live-poll every provider on each `/health` (that is the load trap — see edge cases). Health must remain `authRequired:false` (it already is in the generated client) yet must not leak provider detail to anonymous callers in cloud mode.

### ADR-7: Lightweight vault profile — NEEDS WORK (real defects in the file store)
The file fallback exists (`infisical-client.ts`) but is explicitly dev-only and fail-closed in production. Promoting it is not config-only:
- The `NODE_ENV==='production'` throw must be intentionally bypassed for an acknowledged self-host file profile. Make that an explicit, logged opt-in, not a silent relaxation.
- **Concurrency / multi-container:** `/tmp/cobrain-local-secrets.json` is per-container; `api` and `loop-svc` are separate containers and both use the vault (loop-svc reads `cred_*` to sync). Connecting a connector from the console writes via the api container; loop-svc in another container cannot read it. Requires a shared volume (`LOCAL_SECRET_STORE_PATH` on a mounted volume).
- **No locking:** `loadLocalStore` -> mutate -> `persistLocalStore` is a full-file read-modify-write with no lock. Two concurrent connector adds (or api + loop-svc writing concurrently) lose a write. The 1000-entry cap and "corrupted file -> start fresh" (silent data loss) are also production-unsafe.
- Document honestly: file vault keeps every OAuth token plaintext-equivalent (AES with `ENCRYPTION_SECRET` from env) in one file. That is a real downgrade from Infisical's key separation, which `database.md` SR-10 treats as a crown-jewel control.

## Critical Path / Sequencing Concerns

The dependency graph's true critical path:

```
TASK-1 (auth, large) ─┐
TASK-2 (packages/ui, medium-but-really-large) ─┴─> TASK-6 (console scaffold) ─┬─> TASK-8 (wizard, needs TASK-3+TASK-7)
TASK-3 (bootstrap, large) ──────────────────────────────────────────────────┘
                                                                              ├─> TASK-9 (connect, needs TASK-10)
TASK-4 (health) ─> TASK-10 (health dash) ─────────────────────────────────────┘
TASK-5 (inference guard) ─> TASK-11 (query bar)
                                                  TASK-8/9/10/11 ─> TASK-13 (one-command boot) ─> TASK-15 (docs)
```

- **Riskiest task: TASK-3 (bootstrap surface).** It is `large`, security-sensitive, has the unresolved migration-ownership collision, two open blocking questions (Q-1, Q-2 indirectly, Q-4), and gates TASK-8 (wizard) and TASK-12 (lite vault). It also has the worst half-run failure surface. If anything slips, this is it. Resolve Q-1 and the migration owner *before* starting it.
- **Longest pole: TASK-1 + TASK-2 -> TASK-6.** Both are on the front of the graph and TASK-6 (and everything downstream) blocks on both. TASK-2 is mis-sized as `medium`; treat it as large (feature-to-primitive split + toolchain). These two should run in parallel by different owners on day one.
- **TASK-13 (one-command boot) silently depends on the migration decision and the file-vault multi-container fix.** It sits at the end but inherits the TASK-3/TASK-12 risk. "Single command to healthy" cannot be true while migrations race or the file vault is per-container.
- **Hidden ordering: the inference guard (TASK-5) should land before/with TASK-13's compose change**, because flipping the default frontend and profiles is exactly when a misconfig could route to the gateway. AC-5 verification belongs in TASK-13's DoD, not only TASK-11.
- TASK-14 (README recall section) is genuinely independent and can run anytime; correctly modeled with `depends: []`.

## Edge Case Findings

### Dependency Failures
- **Vault unreachable at boot:** `getCredential` throws a generic wrapped error; the connect-flow and loop-svc both fail. REQ-W3 wants plain-language fail-closed. The health aggregator must probe vault cheaply and the console must render "vault unreachable" not a 500.
- **Ollama down:** already well-handled — `dispatch-llm.ts` maps `ECONNREFUSED` to `ERROR_LLM_PROVIDER_UNREACHABLE` with a remediation hint, and the model-not-pulled 404 case too. REQ-W4 ("inference unavailable, named provider, no fallback") is mostly satisfied by existing code; the guard must ensure the no-fallback also means no silent gateway fallback.
- **Migration mid-failure:** if `prisma migrate deploy` partially applies and the api `CMD` exits non-zero, the container restart loops re-running migrate. Add this to the health "migrated" check rather than trusting boot success.

### Input Validation Gaps
- **Bootstrap `apply` is a new unauthenticated-by-design surface.** It accepts config that becomes env/secrets. Validate every field server-side (REQ-W1 names the invalid field), reject oversized payloads, and never reflect secret values back. The one-time setup token must be constant-time compared.
- **OAuth redirect URL display (TR-7/REQ-W2):** the authorize route builds `redirect_uri` from `publicBase(request)`; if `PUBLIC_BASE_URL` is misconfigured the console must show the *expected* value and flag the mismatch, not just echo whatever the request resolved to.

### Load Concerns
- **Per-connector health on every poll is the load trap.** With ~17 connectors, a `/health` that live-pings each provider on each console poll (and the dashboard polls live) is N external calls per poll per operator. Read stored connection state; refresh provider reachability on a slow background cadence, not on the render path. The plan flags "cheap and non-blocking" but does not say *how* — this is the how.
- Single-operator target means request load is otherwise a non-issue; the only real concurrency is `api` vs `loop-svc`.

### State Leakage Risks
- **ALS tenant context is the isolation primitive.** Any new auth provider MUST resolve `workspaceId` and call `runWithWorkspace` before any tenant query, exactly like `createAuthHook`. A bootstrap or local-login path that queries tenant data without establishing context will hit the default-deny `$extends` (good) — but a path that establishes the *wrong* workspace would leak. With a single operator/workspace in self-host this is low-probability, but the abstraction must not bypass `runWithWorkspace`.
- **File vault is process-global mutable state** loaded into a `Map` per call; under concurrent writes it loses data (see ADR-7). Not cross-tenant leakage, but cross-write loss.
- **`gatewayProvider` is a module singleton** reading `AI_GATEWAY_API_KEY` from env. In self-host with the operator's own key this is fine, but the guard must run before any call reaches it.

## Missing Error Handling
- `health-controller.ts:12` — no error handling because it does nothing yet; the real aggregator must catch each probe independently so one failed check does not 500 the whole report (degrade per-component, REQ-S2).
- Bootstrap half-run rollback — no described compensation if migrations succeed but vault provisioning fails (or vice versa). Define the rollback/idempotency contract explicitly.
- File vault `persistLocalStore` — `writeFileSync` with no lock and no temp-file-rename; a crash mid-write corrupts the store and the next read silently "starts fresh," dropping every credential.

## Suggested Improvements (Prioritized)

| Priority | Improvement | Effort | Impact |
|----------|------------|--------|--------|
| P0 | Resolve migration ownership before TASK-3: one-shot migrate init service; remove `migrate` from api `CMD`; bootstrap/loop-svc gate on it. | M | Unblocks TASK-3/TASK-13; kills the existing multi-replica race. |
| P0 | Inference guard at provider-*resolution* covering text AND embed; distinguish "ConnectAI's gateway credential" from "operator's own hosted key" (REQ-O4). | M | Closes the actual leak path; without it AC-5 can fail on the embed default. |
| P0 | File-vault: explicit `VAULT_PROFILE=file` opt-in (not a silent prod-guard bypass) + shared volume + write lock/atomic-rename, or scope it to single-container-only and forbid with loop-svc. | M | Makes the lite profile actually work across containers without data loss. |
| P0 | Auth provider interface returns a namespaced `subjectId`; keep `resolveAuth`'s workspace resolution provider-agnostic; widen `UID_PATTERN` for the namespace; preserve the Bearer-for-mutations CSRF gate for cookie sessions. `/cso` before merge. | L | The #1 blocker, done without breaking tenancy or cloud Firebase. |
| P1 | Derive `configured` from observable state, not a writable boolean; make bootstrap `apply` idempotent; localhost-bind + one-time token while unconfigured; assert disabled in `/health`. | M | Eliminates re-enable/half-run risk. |
| P1 | Re-size TASK-2 to large; extract leaf primitives + dumb cards first (props-in), de-alias `@/`, wire `packages/ui` into turbo `build`. | L | Prevents the console blocking on a bigger-than-planned refactor. |
| P1 | Reconcile `database.md` + plan wording: tenancy is ALS default-deny `$extends`, not Postgres RLS. | S | Stops a future Postgres-RLS auth assumption. |
| P2 | Health: per-connector state from stored rows + slow background reachability refresh, never live-poll on the render path. | M | Keeps the dashboard cheap (REQ-U2 "cheap, non-blocking"). |
| P2 | Record the Decision-B override vs `OSS_SELFHOST_COMPARISON.md`'s feature-flag recommendation. | S | Doc coherence. |

## Open Technical Questions

1. **Migration owner (blocks ADR-5):** init service, container CMD, or bootstrap surface — pick exactly one. Current code has it in two (`api` CMD; loop-svc waits). What does the console/bootstrap gate on?
2. **"ConnectAI gateway" vs "operator's own hosted" (ADR-4):** REQ-O4 allows the operator's own hosted key, but `gateway.ts` is one path keyed by `AI_GATEWAY_API_KEY`. How does the guard tell "our billed gateway" from "their hosted provider"? Is operator-hosted only allowed via a non-gateway provider entry, or via their own gateway key with our slugs forbidden?
3. **Configured-flag persistence (ADR-5):** what is the durable source of truth, and how is a half-run (vault done, migrate failed) prevented from disabling the surface while the stack is not ready?
4. **File-vault multi-container (ADR-7):** shared volume + locking, or is the file profile single-container only (and therefore incompatible with the `loop-svc` split)?
5. **Local subject-id namespace (ADR-3):** scheme for `User.authSubjectId` under local auth, collision-avoidance with Firebase UIDs, and `UID_PATTERN` compatibility. How do existing Firebase identities coexist or migrate?
6. **Cookie session vs CSRF gate (ADR-3):** does the local session keep the Bearer-for-mutations invariant, or introduce a CSRF token? `/cso` must sign off.
7. **Secret config persistence (Q-4):** does the wizard write OAuth secrets / service-account JSON to the vault, or to `.env` (as `provision-infisical.sh` does today)? A mixed posture undermines the vault.
8. **`web` in self-host compose (Q-3):** the `web` image bakes Firebase build args; keeping it in self-host still demands Firebase at build time. Recommend the console replaces it.

## Cross-cutting: multi-tenant in a single-operator deployment
Most multi-tenant machinery (ALS context, default-deny `$extends`, per-workspace vault keys) is harmless overhead in single-operator self-host and need not change. Cloud-only couplings to neutralize for self-host: **Firebase** (ADR-3), **Stripe** (`BILLING_ENABLED` already off by default — verified in `.env.example`, good), **Vercel AI Gateway** (ADR-4 guard), and **Infisical-always** (ADR-7). The test matrix is real: 2 auth (local, firebase) x 2 vault (infisical, file) x inference (ollama, operator-hosted) = at least the 8-cell grid the plan calls for, plus the cloud regression on `apps/web` after the `packages/ui` extraction. The single most valuable CI cell is **local-auth + file-vault + ollama** (the headline "5-minute, zero external accounts" path, AC-1/AC-2) — make that the smoke test for one-command boot.
