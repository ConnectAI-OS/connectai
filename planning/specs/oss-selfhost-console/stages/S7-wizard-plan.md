# S7 plan: setup wizard UI + Ollama model-pull

_Stage S7 of the oss-selfhost-console epic. Branch `stage/s7-wizard`. Owner: engineering._
_Implements TASK-8 (first-run wizard UI) + TASK-20 (Ollama model status + pull). REQ-U1/E1/W1/S1, REQ-O3/S2; AC-1/AC-2._

No em dashes (CLAUDE.md). Conventions: bundler/extensionless TS, ERROR_CODE/STATUS envelope, the console's existing `@/`-aliased patterns, `@connectai/ui` theme, the S3 inference guard (never ping the ConnectAI gateway).

## 1. Backend (TASK-20): Ollama model status + pull (apps/api)

Two operator-only (`authRequired:true`) endpoints, mode-aware, fault-isolated, never touching the forbidden gateway.

### GET /setup/inference/models -> `operationId: getSetupInferenceModels`
- Resolve the inference mode via the canonical `resolveInferenceMode()` (the SAME strict resolver dispatch + component-health use; "OLLAMA" with bad casing resolves to hosted, kept honest).
- `mode: "local"` (Ollama): report the two REQUIRED models, chat = `OLLAMA_MODEL` (default `qwen3.5:latest`) and embed = `OLLAMA_EMBED_MODEL` (default `mxbai-embed-large`), resolved from the inference catalog (`OLLAMA_LOCAL_MODEL.modelId`, `OLLAMA_EMBED_MODEL.modelId`). Query Ollama `GET <OLLAMA_BASE_URL>/api/tags` once (timeout-bounded, AbortSignal). For each required model, status:
  - `present` if its name (or `name:latest`) is in the tags list;
  - `pulling` + `progressPct` if the in-memory pull registry has an active pull;
  - `missing` otherwise.
  - `ready: true` only when BOTH required models are `present`.
  - Ollama unreachable -> `reachable:false` + a clear `detail`, models still listed as `missing` (not a 500).
- `mode: "byo"`: report mode + the configured BYO endpoint host (no secret) + a best-effort reachability check (`GET <base>/models` with the operator bearer, https-or-loopback gate mirroring byo.ts). No pull. `models: []`.
- `mode: "hosted"`: report mode only, `pullable:false`, no outbound ping (S3). `models: []`.
- Response data shape:
  ```
  { mode, reachable, detail?, ready, pullable,
    models: [{ name, role: "chat"|"embed", status: "present"|"missing"|"pulling", progressPct? }] }
  ```

### POST /setup/inference/models/pull `{ model }` -> `operationId: pullSetupInferenceModel`
- Only valid in `mode==="local"`; otherwise 400 (named cause). `{ model }` must be one of the two REQUIRED model names (reject others 400, so this is not an arbitrary pull primitive).
- If already `present` or already `pulling` -> 200 no-op `{ status }` (idempotent, one pull per model).
- Else start a background pull: proxy Ollama `POST /api/pull {name, stream:true}`, read the NDJSON stream, and update an in-memory registry entry `{ status:"pulling", progressPct }` derived from each line's `completed`/`total`. On stream end with `status:"success"` -> mark done (the next GET sees it as `present` from /api/tags); on error -> drop the registry entry so GET reports `missing` again. Ollama unreachable -> 502-style named error (`inference_unreachable`), not a 500.
- Returns `{ model, status: "pulling" }` immediately (the pull continues server-side; the wizard polls GET).

### Pull-progress tracking
A small module `apps/api/src/application/services/setup/ollama-pull-registry.ts`: a `Map<modelName, { status, progressPct, startedAt }>` process-global, with `startPull`, `getStatus`, `markPresentFromTags`, and a `__resetForTest`. The NDJSON reader (`apps/api/src/application/services/setup/ollama-models.ts`) is injectable (a `fetchFn` seam) so tests drive `/api/tags` + `/api/pull` with a mocked fetch (NDJSON ReadableStream) and assert present/missing/pulling + progressPct. Both the probe and the pull are confined here; the route file is thin.

### Registration + OpenAPI
- Raw `app.route` registration in a new `apps/api/src/routes/setup-inference.ts` (`registerSetupInferenceRoutes(app)`), wired in `index.ts` after `registerBootstrapRoutes` (mirrors the bootstrap raw-route pattern). `authRequired:true`.
- Manual `registry.registerPath(...)` + zod schemas in `openapi/registry.ts` (`SetupInferenceModelsDataSchema`, `SetupInferencePullBodySchema`, `SetupInferencePullDataSchema`), `security: bearerSecurity`. Regenerate `npm run openapi` (spec + both web clients); `openapi:check` passes.
- Mode-only / hosted path returns no models and `pullable:false`, so the cloud SPA client gains harmless methods it never calls.

## 2. Frontend (TASK-8): the first-run wizard (apps/selfhost-console)

Replace the `SetupPage` placeholder with a real multi-step wizard. Swiss-grid, `@connectai/ui` theme, dense/honest admin register (design-brief moments 1, 2/inference-note, 4). Files under `src/features/setup/`:
- `SetupWizard.tsx` (the step orchestrator + step state machine + footer),
- `steps/WelcomeStep.tsx`, `steps/AuthStep.tsx`, `steps/InferenceStep.tsx`, `steps/DoneStep.tsx`,
- `StepIndicator.tsx` (the left step rail), `WizardNote.tsx` (the info callout).

### Routing / reachability
The wizard must be reachable on a FRESH instance with no session (bootstrap is `authRequired:false`). Move `/setup` to a PUBLIC route (outside `RequireAuth`), rendering the wizard inside the console theme (not the AppShell, which requires auth). The wizard then:
- reads `GET /bootstrap/status`: if `configured` AND the operator is already authenticated -> the wizard is done-ish, route on to `/health`; if `configured` but not authed -> skip the auth step is moot (send to `/login`); if unconfigured -> start at Welcome.
- `HomeRedirect` (authed index) keeps routing configured->/health, unconfigured->/setup.
- `LoginPage` gains a pre-check: on mount, read `GET /bootstrap/status`; if `!configured`, redirect to `/setup` (so a fresh operator who hits `/login` is sent into the wizard instead of a login form for an account that does not exist yet).
- Persisted progress: step state lives in component state seeded from `bootstrap/status` + auth status, so a reload mid-wizard resumes (once the admin exists, the auth step is marked done and skipped; the wizard resumes at inference).

### Steps
1. **Welcome** — brief "let's stand up your instance", Continue.
2. **Auth** — the one-time setup token (help text: "copy it from your container logs: `docker compose logs api | grep -i setup`"), admin email, password + confirm, optional workspace name. Inline validation (email format, password >= 8, confirm match). Submit -> `bootstrapSetup({ token, email, password, workspaceName })`. On 200: auto-login via `useAuth().signIn(email, password)` (POST /auth/local/login) so steps 3-4 are authed; advance to Inference. Errors: 401 -> "Invalid setup token" (field); 410 -> "This instance is already set up; continuing to the console" then route on; 400 -> field-level validation errors.
3. **Inference** — read `GET /config` (mode) + `getSetupInferenceModels()`. A "your inference runs on your own infrastructure" note (REQ-O3/AC-5 reassurance). If `local`: list the two required models with status pills; each MISSING model gets a Download action (`pullSetupInferenceModel`) with a live progress bar driven by polling `getSetupInferenceModels()` (~1.5s) while any model is `pulling`; a "ready to query" indicator gated until `ready===true`. If `byo`/`hosted`: show the configured endpoint/mode + reachability, no pull, ready immediately. Continue enabled once `ready` (local) or immediately (byo/hosted).
4. **Done** — summary (admin email, auth=local, inference mode, models ready) + "Enter console" -> navigate to `/health`.

### Services
The generated client gains `getSetupInferenceModels` + `pullSetupInferenceModel` from the regenerated OpenAPI. The wizard imports them from `@/services/generated/api-client`.

## 3. Proof (VERIFICATION_PLAN S7, AC-1/AC-2)
- Console + API typecheck/build green; eslint green; `openapi:check` green.
- API tests: `setup-inference` unit/integration with a mocked Ollama fetch (`/api/tags` + `/api/pull` NDJSON) asserting present/missing/pulling + progressPct + mode-only byo/hosted + unreachable-not-500.
- Console component tests: wizard steps render + validate; auth step posts `bootstrapSetup` then auto-logs-in (mock client + mock useAuth.signIn); inference step shows model status + drives a pull with progress (mock client, fake timers for the poll); the 410-already-configured path; the LoginPage->/setup pre-check.
- LIVE: boot apps/api (AUTH_MODE=local, COBRAIN_DEPLOYMENT_MODE=selfhost, COBRAIN_INFERENCE_PROVIDER=ollama, throwaway pg via docker, dev vault, capture the setup token from boot logs), point OLLAMA_BASE_URL at a tiny local NDJSON mock server (no real ollama assumed) to prove the model-status + pull-progress UI; serve the built console; drive the wizard with Playwright unconfigured -> token+admin -> /bootstrap/setup 200 -> auto-login -> inference model status + pull progress -> Done -> console shell; capture a screenshot. Note in the report that Ollama was mocked. `docker stop` (not rm -f) the throwaway pg.

## 4. Constraints / non-goals
- apps/web + cloud + docker-compose untouched (the generated cloud client gets the new methods, harmless).
- Respect the S3 guard: the hosted path never pings the gateway; `resolveInferenceMode()` is the single source of mode truth.
- No connector wiring (S8/TASK-9), no day-2 settings (TASK-21), no vault-profile step (deferred). The wizard's vault is the bundled Infisical, provisioned by the existing bootstrap; no vault choice in v1.
- Do NOT fake green.
