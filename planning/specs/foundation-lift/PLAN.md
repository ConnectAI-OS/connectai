# Foundation Lift: porting hardened code from predecessor (crew-workforce) and FairShareEstate

> Delegation-ready plan. Goal: lift as much hardened infrastructure as possible from the two reference repos into cobrain-os to maximize the MVP-0 starting point, rebuilding only the loop abstraction (which is the wrong shape). No em dashes in prose (CLAUDE.md).
>
> Sources: `/home/thor/repos/crew-workforce` (predecessor) and `/home/thor/repos/FairShareEstate` (FS). Grounded in `planning/SELF_IMPROVING_COMPANY_PIVOT.md` §3 keep-vs-rebuild and the MVP-0 engineering spec.

## 0. Posture and resolved decisions (maximal-lift defaults, override if wrong)

- **Posture: lift maximally.** Prefer porting actual files and re-pointing their coupling over reuse-from-scratch. Even the loop engine is lifted as scaffolding (dispatcher/executor/cron/heartbeat) and re-keyed, not rewritten blank.
- **D1 (1 user = 1 workspace): ADOPT.** predecessor assumes `Workspace.userId @unique`; auth resolves the workspace from the user's single workspace. This is the cheapest lift and matches MVP-0 (single privileged user). The auth layer hides this behind `{ userId, workspaceId }` so a future membership model is a single swap point.
- **D2 (durable execution): pg-boss + explicit `ProposedAction` state machine.** predecessor's runtime is Postgres-row-state + heartbeat reaping (no durable-step engine), so the Postgres path lets us LIFT predecessor's dispatcher patterns directly and reuses connectai's existing `ProposedActionState`/`ActionLedgerEntry`/budget columns. Inngest stays a documented alternative if pause/resume ergonomics demand it later.
- **D3 (auth/IdP): keep Firebase.** Lift predecessor's Firebase admin token-verify path. `workspaceId` is resolved server-side from the session (the user's single workspace), never client-settable. Swap point preserved if a different IdP is wanted later.
- **D4 (email-body privacy): keep connectai's derived-durable / raw-ephemeral posture.** Compatible with predecessor's "never persist bodies" stance; the Gmail `read()` contract returns derived content + breadcrumb, raw bodies live only in the TTL raw zone during ingest.

These are starting assumptions. Each is isolated behind an interface so reversing it is contained.

## 1. Target layout this plan creates

```
packages/
  vault/            lift wholesale  (predecessor lib/vault) + Credential model
  internal-auth/    lift wholesale  (predecessor @predecessor/internal-auth: timing-safe compare)
  inference/        lift-and-adapt  (predecessor dispatch/llm.ts + inference-models catalog)
  connectors-core/  NEW interface   Connector { read/act/healthCheck/capabilities }
  connections/      lift-and-adapt  HMAC OAuth state codec + Gmail/Calendar OAuth + token refresh
  tool-bus/         lift-and-adapt  (predecessor dispatch/* pipeline) as the query + action bus
apps/
  api/              EXISTS; ADD auth hook + AppContext + scoped ports/adapters + tool/query layer + OAuth routes
  web/              EXISTS; UI component lift is a separate later track (Next->Vite de-coupling)
  loop-svc/         NEW (later)     continuous per-workspace loop; lifts predecessor dispatcher scaffolding, re-keyed
  browser-worker/   NEW (MVP-2)     fully greenfield (no predecessor analog)
packages/database/  EXTEND with Credential, ProviderConnection, ProviderAccount, ConnectionStatus, provider enums
```

## 2. Git workflow

Same as the bootstrap (see `planning/specs/repo-stack-bootstrap/PLAN.md` §0): epic branch `epic/foundation-lift`, each stage a worktree under `.worktrees/` branched off the current epic tip, opened as a PR into the epic, run through the per-stage loop, merged into the epic; the `epic -> main` PR is the human gate. Per-stage loop: implementer subagent -> `/review` -> `/addressReview` until all severities resolved or waived -> merge -> advance.

## 3. Lift manifest (source -> verdict -> target)

Verdicts: **LW** lift-wholesale, **LA** lift-and-adapt, **RP** reuse-pattern-rebuild, **DROP**. All predecessor `lib/...` paths are under `agent-configuration-service/src/`; runtime paths under `agent-runtime-service/apps/api/src/`. FS paths under `functions/src/`.

### 3.1 Auth and tenancy
| Subsystem | Source | Verdict | Target | MVP-0 |
|---|---|---|---|---|
| Firebase token verify -> `{userId, workspaceId}` | predecessor `lib/auth/verify.ts`, `lib/firebase-admin.ts`, `app/api/auth/session/route.ts` | LA (token path is framework-agnostic; session route + admin init lift) | `apps/api/src/middleware/auth.ts` (Fastify `onRequest`), `apps/api/src/lib/firebase-admin.ts`, `apps/api/src/routes/auth/session.ts` | yes |
| Middleware chain shape + `authRequired` opt-out | FS `transport/rest/middleware/auth.ts`, `RouteOptions` | LA (the pattern; one hook + per-route opt-out via defineRoute) | wire into `apps/api` `defineRoute`/`registerControllers` | yes |
| `AppContext` + `toAppContext` (scope from session, never from body) | FS `transport/rest/context.ts`, `application/context.ts` | LA | `apps/api/src/application/context.ts` + `.../transport/rest/context.ts` | yes |
| Scoped repository ports (`workspaceId`-first methods, `Omit<_,"workspaceId">` inputs, miss->404) | FS `application/ports/*`, `data/firestore/*`, `application/services/*`, tenancy tests | LA (Firestore->Prisma) | `apps/api/src/application/ports/*`, `apps/api/src/infrastructure/prisma/*`, `apps/api/test/tenancy/*` | yes |
| Composite-unique tenant schema (`@@unique([id, workspaceId])`, denormalized `workspaceId`) | predecessor schema discipline | LA (adopt from the start) | `packages/database` | yes |
| ALS-bound Prisma extension auto-asserting `workspaceId` | NET-NEW (neither repo has it; synthesizes SR-1/SR-2 structurally) | build | `packages/database` (ALS context + `$extends`) | yes (recommended) |
| Service-to-service timing-safe secret | predecessor `@predecessor/internal-auth` | LW | `packages/internal-auth` | when multi-service |
| `get-session.ts` (Next cookie) | predecessor `lib/auth/get-session.ts` | RP (Next-coupled, rebuild on Fastify) | apps/api | later |
| rate-limit / anomaly / mfa / terms / entitlement | predecessor `lib/auth/*`, FS middleware | reference-only | apps/api (later) | no |

### 3.2 Vault and connection model
| Subsystem | Source | Verdict | Target | MVP-0 |
|---|---|---|---|---|
| Credential vault (Infisical + AES-256-GCM dev fallback, `cred_<id>`, split metadata/secret) | predecessor `lib/vault/{vault,infisical-client,index}.ts` (+ tests) | LW | `packages/vault` | yes |
| `Credential` model + `CredentialType` enum (trim to shipped providers) | predecessor schema `Credential` | LA | `packages/database` | yes |
| HMAC-SHA256 signed OAuth state codec (TTL, nonce, constant-time, clock-skew) | predecessor `lib/email/oauth/state.ts` | LW (swap Next cookie type) | `packages/connections` | yes |
| `safe-return-to` open-redirect guard | predecessor `lib/email/oauth/safe-return-to.ts` | LW (battle-tested) | `packages/connections` | yes |
| ProviderConnection / ProviderAccount models + status lifecycle (NOT_CONNECTED/PENDING/READY/ACTION_REQUIRED) | predecessor schema | LA (simplify; rename to `ConnectionStatus`, drop BANNED for MVP) | `packages/database` | yes |
| OAuth callback wiring (state verify -> exchange -> vault write -> upsert connection/account) | predecessor `app/.../oauth/[provider]/callback/route.ts` | RP (rebuild generic on Fastify; drop label-as-key fragility) | `apps/api/src/routes/oauth/[provider]/callback.ts` | yes |
| `ModuleConnection` / adapter-resolver | predecessor `packages/modules` | DROP (decoupled, zero cost) | - | - |

### 3.3 Connectors (Gmail, Calendar)
| Subsystem | Source | Verdict | Target | MVP-0 |
|---|---|---|---|---|
| `Connector` interface (read/act/healthCheck/capabilities) | NEW (predecessor has only a messaging-shaped adapter) | build | `packages/connectors-core` | yes |
| `AppResult<T>` result type | predecessor `lib/api/result.ts` | LW (~25 LOC; connectai api already has the equivalent ApiResponse; align) | `packages/connectors-core` / reuse api result | yes |
| Gmail pure mechanics: scopes, search, thread, send | predecessor `lib/communication/providers/gmail/{scopes,search,thread,send}.ts` | LW (pure, DI-shaped) | `packages/connections` (gmail) | yes |
| Gmail OAuth: token-exchange, refresh, transport (RFC822 build + send), platforms config | predecessor `lib/email/oauth/{token-exchange,refresh,transport,platforms}.ts` | LW (platforms LA: drop Outlook, add Calendar entry) | `packages/connections` | yes |
| Gmail adapter (reshape messaging-adapter -> Connector) | predecessor `lib/communication/providers/gmail/adapter.ts` | LA (reshape to read/act/healthCheck/capabilities) | `packages/connections` | yes |
| Google Calendar connector (second source) | NEW, modeled on the Gmail OAuth + Connector shape | build (reuse the OAuth/connector scaffolding) | `packages/connections` | yes |
| Gmail realtime watch + Pub/Sub webhook (+ renew-watches cron) | predecessor `gmail/{watch,webhook,renew-watches}.ts`, `app/api/webhooks/gmail-push/route.ts` | LA code, but DEFER (needs GCP Pub/Sub infra) | ingestion route (later) | no (poll first) |

### 3.4 Tool bus, approval, ledger, inference
| Subsystem | Source | Verdict | Target | MVP-0 |
|---|---|---|---|---|
| Typed `dispatchToolCall` pipeline (zod registry + middleware composer + AppResult) | predecessor `dispatch/{pipeline,tool,auth,credentials,tool-execute}.ts`, `tools/{registry,compile}.ts` | LA (re-point envelope runId/runStepId/workerId -> workspaceId/proposedActionId; drop credential-Buffer teardown to connectai vault) | `packages/tool-bus` (used by apps/api query layer + loop) | yes (query side + 2 actions) |
| Approval gate (pause -> review item -> resume idempotent, fail-closed, status-guarded, cross-tenant FK check) | predecessor `dispatch/approval.ts` | RP onto `ProposedAction` (better substrate; has EDITED). MAKE RESUME FIRST-CLASS (predecessor punted it) | `apps/api` proposal/approval service | yes (2-action) |
| Hash-chain ledger (canonicalize + `SHA256(prev||input||output||ts)`, chain-verify, per-workspace advisory-lock serialization) | predecessor `dispatch/audit.ts`, `dispatcher/cron-audit-integrity.ts` | LA the hashing + verify + serialization (skip two-phase outbox + SECURITY DEFINER for MVP) | `packages/database` helper + `ActionLedgerEntry` write path | yes (lean) |
| Inference chokepoint (single lint-enforced entry, provider matrix, retry/timeout, 402 circuit breaker, audit-on-call) | predecessor `dispatch/llm.ts`, `packages/inference-models` | LA; wire `Workspace.tokenBudget`/`dailySynthesisBudget` as the cost gate | `packages/inference` | yes |
| Inference model catalog | predecessor `inference-models/models.ts` | RP (catalog pattern; connectai's own model list) | `packages/inference` | yes |
| `runtime-events` SSE contract | predecessor `packages/runtime-events` | DROP as loop trigger (UI presentation contract; reuse the convention for UI streaming later) | - | no |

### 3.5 Agent runtime / the loop (the rebuild, lifted maximally)
| Subsystem | Source | Verdict | Target | MVP-0 |
|---|---|---|---|---|
| Dispatcher scaffolding: claim-CAS, `FOR UPDATE SKIP LOCKED`, `pg_advisory_xact_lock` per-tick, idempotent terminal transition, per-replica concurrency cap, SIGTERM drain | predecessor `dispatcher/{dispatcher,run-executor,cron-tick}.ts`, `cron/in-process-timer.ts`, `runtime/{heartbeat,cancel-registry}.ts` | LA (lift the files, re-key per-Worker -> per-workspace; swap the Run/skill-spec core for sense-derive-propose) | `apps/loop-svc` | later (thin slice MVP-0) |
| Run / trigger / `compile.ts` execution core, RunStep, Issue, skill-spec resolution | predecessor `dispatch/claimed-run.ts`, `tools/compile.ts`, `dispatch/skill-spec-resolve.ts` | REBUILD/DROP (wrong shape: discrete task vs continuous loop) | - | - |
| Skill-spec catalog | predecessor `legacy skill catalog`, `skill-packs` | DROP (pivot) | - | - |

### 3.6 Services and packages overview
| predecessor service/package | connectai disposition |
|---|---|
| agent-configuration-service (Next UI + Gmail/vault/oauth + webhooks) | SPLIT: UI -> `apps/web` (carve-out, not a lift); connector/vault/oauth -> packages + `apps/api` (ingestion lives in apps/api for MVP, own service later) |
| agent-runtime-service (Fastify runtime) | -> `apps/loop-svc` (rebuild engine, lift dispatcher patterns) |
| agent-render-service (Remotion) | DROP |
| agent-provisioning-service | N/A (empty stub) |
| packages: database, inference-models, internal-auth, observability | reuse-pattern / lift (see above); observability LA later |
| packages: modules, skill-catalog, skill-packs, remotion-shared, website-* | DROP |

## 4. Cross-repo auth + scoping design (the synthesis that satisfies SR-1/SR-2)

The strongest combined pattern: **FS's structural enforcement + predecessor's Firebase + schema discipline.**

1. **Auth hook** (`apps/api/src/middleware/auth.ts`, Fastify `onRequest`): lift predecessor's `verify.ts` token path; verify Firebase ID token (or session cookie), resolve the user's single workspace, set `request.auth = { userId, workspaceId }`. 401 on miss. Honor `defineRoute` `authRequired:false`.
2. **Context** (`toAppContext`): `AppContext = { requestId, actor: { userId, workspaceId }, now }`. Controllers start with `toAppContext(req)`.
3. **SR-1 (workspaceId never client-settable):** Zod request schemas never include `workspaceId`; service input types are `Omit<_, "workspaceId">`; the use-case injects `ctx.actor.workspaceId`. Compile-time enforced (FS's exact technique).
4. **SR-2 (default-deny in the primitive):** scoped repository ports whose every method takes `workspaceId` first; Prisma adapters use `findFirst/updateMany/deleteMany({ where: { workspaceId, ... } })`; wrong-tenant id -> null/0 -> `err(notFound, 404)` (no existence leak). Plus the ALS-bound `$extends` belt-and-suspenders, and denormalized non-null `workspaceId` on every tenant table.
5. **Tenancy regression suite** (CI gate): unit (repo-miss -> 404) + integration (workspace B session gets 404 on workspace A ids), mirroring FS `test/unit/estate-by-id.services.test.ts` and `test/integration/firestore-rules.test.ts`.

## 5. Staged work breakdown (delegation-ready)

Dependency-ordered. Each stage is one worktree/PR into the epic. Effort: S/M/L.

- **F1 - Auth + tenancy spine (M).** Lift Firebase admin init + token verify -> Fastify auth `onRequest` hook (`request.auth`); `AppContext`+`toAppContext`; the scoped-repository ports/adapters pattern with `workspaceId`-first signatures + `Omit` inputs; convert the scaffold's `getWorkspace` controller to a scoped repo; ALS + Prisma `$extends` workspace assertion; the tenancy regression suite as a gate. Source: predecessor `lib/auth/*`, `lib/firebase-admin.ts`; FS `transport/rest/{middleware/auth,context}.ts`, `application/{context,result}.ts`, `application/ports/*`, `data/firestore/*`, tenancy tests. **Acceptance:** an authed request resolves `{userId, workspaceId}`; no route reads `workspaceId` from input; cross-workspace id -> 404; tenancy suite green; typecheck/lint/build clean.
- **F2 - Vault + Credential model (S/M).** Lift `lib/vault/*` into `packages/vault`; add `Credential` model + trimmed `CredentialType` to `packages/database`; drop the unused `encrypt.ts`; port the vault tests; AES dev fallback works without Infisical, Infisical path configured by env. Source: predecessor `lib/vault/*`. **Acceptance:** round-trip a secret through dev fallback and (if configured) Infisical; metadata in `Credential`, secret under `cred_<id>`; migration clean; tests green.
- **F3 - Inference chokepoint (M).** Lift `dispatch/llm.ts` + `inference-models` into `packages/inference`; single lint-enforced entry; provider matrix; retry/timeout/circuit; wire `Workspace.tokenBudget`/`dailySynthesisBudget` as the cost gate; deterministic mock seam. Source: predecessor `dispatch/llm.ts`, `packages/inference-models`, `eslint.config.mjs` lint rule. **Acceptance:** a model call goes through the chokepoint (lint blocks direct SDK import); budget gate enforced; mock-seam test green.
- **F4 - Connection model + OAuth state + Gmail OAuth (L).** Add ProviderConnection/ProviderAccount/ConnectionStatus + provider enums to db; lift the HMAC OAuth state codec + safe-return-to into `packages/connections`; lift Gmail OAuth (token-exchange/refresh/transport/platforms) + the pure Gmail mechanics; generic Fastify authorize + callback routes (state verify -> exchange -> vault write -> upsert connection/account). Source: predecessor `lib/email/oauth/*`, `lib/communication/providers/gmail/*`, the callback route. **Acceptance:** a real Google account completes the OAuth round-trip, a credential round-trips through the vault, and a Gmail search + send works against the live API. (Kick off Google OAuth restricted-scope verification now: weeks of lead time.)
- **F5 - connectors-core + Gmail/Calendar as Connectors (M).** Define the `Connector` interface; reshape the Gmail adapter to read/act/healthCheck/capabilities; add Google Calendar as the second connector on the same OAuth/connector scaffolding; a registry mapping connector-id -> instance. Source: predecessor `gmail/adapter.ts`, `server-adapters.ts` (reference). **Acceptance:** `read()` returns derived Gmail/Calendar records (raw bodies dropped per D4); `act()` sends an email / creates a calendar event; `healthCheck()` detects an expired token -> ACTION_REQUIRED.
- **F6 - Tool/query bus (M).** Lift the `dispatch/*` pipeline into `packages/tool-bus`; re-point the envelope to `workspaceId`/`proposedActionId`; zod tool registry; the query-side tools the brain needs; the 2 write actions registered behind the approval+audit stages. Source: predecessor `dispatch/{pipeline,tool,auth,audit,tool-execute}.ts`, `tools/{registry,compile}.ts`. **Acceptance:** a typed tool dispatches through the pipeline; auth/audit stages run; the LLM cannot bypass the bus.
- **F7 - Approval gate + lean hashed ledger (M).** Reimplement the approval mechanism on `ProposedAction` (idempotent pause/resume, fail-closed, status-guarded, cross-tenant FK check, TTL+expiry sweep), with first-class resume (`PENDING -> APPROVED/EDITED -> EXECUTED`, re-drive act exactly once); port the ledger hash formula + chain-verify + per-workspace advisory-lock serialization onto `ActionLedgerEntry`. Source: predecessor `dispatch/{approval,audit}.ts`, `dispatcher/cron-audit-integrity.ts`. **Acceptance:** a 2-action path drafts -> awaits approval -> on approval executes once and writes a hash-chained ledger row; chain-verify passes; concurrent writes do not fork the chain.
- **F8 (later) - loop-svc thin slice.** Lift the dispatcher scaffolding (claim-CAS, SKIP-LOCKED, advisory-lock tick, heartbeat, per-replica cap, drain) re-keyed to per-workspace; a thin sense->derive->propose pass that produces the 2-action approval path; pg-boss + `ProposedAction` state machine. Source: predecessor `dispatcher/*`, `cron/in-process-timer.ts`. **Acceptance:** the loop claims a workspace, derives an insight, and produces a proposal through F7. (Full continuous loop, fairness, ingestion-as-own-service, browser-worker: post-MVP-0.)

## 6. Risks and long-lead items

- **Google OAuth restricted-scope verification (start in F4, blocks production):** `gmail.modify`/`gmail.send` (and Calendar scopes) are restricted; production needs OAuth app verification + a CASA assessment (weeks, external). Code lifts now; verification runs in parallel.
- **Gmail Pub/Sub infra** (watch/webhook) needs a GCP topic + push subscription + OIDC/secret. Deferred; MVP-0 ships poll-based read.
- **Durable execution (D2)** is a starting assumption; if pause/resume plumbing on pg-boss gets heavy, Inngest is the documented pivot.
- **1user=1workspace (D1)** is assumed throughout the auth layer; revisit before any multi-user requirement.
- **Privacy (D4):** the Gmail `read()` contract must drop raw bodies after synthesis; verify in F5 against the raw-ephemeral posture.
- **Chain-write serialization** is a real gap in connectai's current ledger; F7 must add the per-workspace advisory lock or concurrent writes fork the chain.

## 7. Source path index (for implementers)

- predecessor auth/vault/oauth/gmail: `crew-workforce/agent-configuration-service/src/lib/{auth,vault,email/oauth,communication/providers/gmail,api}/`
- predecessor runtime (dispatch pipeline, dispatcher, llm, approval, audit): `crew-workforce/agent-runtime-service/apps/api/src/{dispatch,dispatcher,tools,runtime,cron}/`
- predecessor packages: `crew-workforce/packages/{internal-auth,inference-models,observability}/`
- FS auth/scoping/architecture: `FairShareEstate/functions/src/{transport/rest/middleware,transport/rest/context.ts,application/{context,result,services,ports},data/firestore,infrastructure}/` + `functions/test/{unit,integration}/`
