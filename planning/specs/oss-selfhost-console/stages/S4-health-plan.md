# S4 plan: component-level health aggregator (TASK-4)

> Scope: TASK-4. Acceptance: REQ-U2, REQ-S2, REQ-W3; AC-4. No em dashes (CLAUDE.md).

## Goal

Add a NEW operator-only readiness endpoint that reports discrete, named per-component
health, WITHOUT touching the existing `/health` liveness contract. The S8/S10 console
dashboard (TASK-10) consumes it. AC-4: killing a core dependency flips the matching
component to a named failure within seconds, not a stack trace.

## Contract (new, additive)

`GET /health/components` (authRequired: true; operator-only).

Response envelope `{ ok: true, data: ComponentsHealth }`:

```
ComponentsHealth = {
  status: "ok" | "degraded" | "down",   // overall = worst component (down > degraded > ok)
  checkedAt: string,                     // ISO timestamp
  components: ComponentHealth[]
}
ComponentHealth = {
  component: "database" | "migrations" | "vault" | "inference" | "connectors",
  status: "ok" | "degraded" | "down",
  detail: string,                        // plain-language named cause (always present; "ok ..." when healthy)
  latencyMs?: number                     // best-effort per-check timing
}
```

The existing `GET /health` stays the DB-free liveness stub returning
`{ service: "cobrain-api", status: "ok" }`. Untouched.

## Components and how each stays cheap / timeout-bounded / fault-isolated

Every check is wrapped by a shared `runCheck(name, fn, timeoutMs)` helper that:
- races the check against a short timeout (default ~2s; per-check tunable) so a hung
  dependency degrades to `down: "timeout after Nms"` instead of hanging the request (AC-4);
- catches ANY throw and converts it to `{ status: "down", detail: <named cause> }` so one
  component failing never fails the endpoint (fault isolation -> still 200);
- records `latencyMs`.

1. **database**: `SELECT 1` via `prisma.$queryRaw`. Cheap, no table scan. Down with
   "database unreachable: <reason>" on connection error.
2. **migrations**: read `_prisma_migrations` for any row with `finished_at IS NULL` or
   `rolled_back_at IS NOT NULL`. ok = none pending/failed; degraded = a pending row;
   down = a failed/rolled-back row or the table is missing (never applied). Single cheap
   aggregate query, no blocking.
3. **vault**: a lightweight reachability probe via `readSecret` of a fixed health-probe
   key. not-found == reachable-but-empty == ok (we catch the "Secret not found" message
   and treat it as reachable). A connection/transport error == down. NEVER returns or
   logs a secret value (we only branch on reachable-vs-not).
4. **inference**: read the configured mode via `resolveDeploymentMode` +
   `COBRAIN_INFERENCE_PROVIDER`. Report mode (local ollama / byo / hosted) and a
   BEST-EFFORT reachability ping:
   - local (ollama): GET `<OLLAMA_BASE_URL>/api/tags` (cheap list, no generate);
   - byo: GET `<BYO_INFERENCE_BASE_URL>/models` (cheap, no tokens);
   - hosted (cloud): report ok/mode only, NO outbound ping (must not call the gateway;
     and in selfhost mode hosted is structurally forbidden, so we never ping it).
   down/degraded with a named cause if unreachable. Self-host guard respected: we never
   call ConnectAI's gateway.
5. **connectors**: CHEAP per-connection state from the DB (reusing the existing
   `ConnectionStatus` lifecycle + the connection-health module's mapping vocabulary),
   scoped to the authed operator's workspace: count READY / PENDING / ACTION_REQUIRED /
   NOT_CONNECTED. ok = all READY (or none connected); degraded = any ACTION_REQUIRED /
   PENDING; detail names the counts. This reads the durable status the health-pass job
   already writes (no live provider probe in the request path; live probes stay in the
   scheduled `runConnectionHealthPass`).

## Files

- `apps/api/src/application/services/health/component-health.ts` — the pure aggregator
  (each check + `runCheck` timeout/fault-isolation wrapper; dependency-injected probes
  for testability).
- `apps/api/src/controllers/health-controller.ts` — add `getComponentHealth` handler.
- `apps/api/src/routes/health.ts` — add the authRequired:true route.
- `apps/api/src/openapi/registry.ts` — register schema + path; regenerate spec + client.

## Tests (TDD, write first)

- Unit (`test/health/component-health.unit.test.ts`): each check ok when its injected
  probe is healthy; flips to `down` with a NAMED cause when the probe throws (assert the
  cause string, not a thrown 500); timeout -> `down: timeout`; fault isolation (one probe
  throws, others ok, overall = down, all five components present); overall status =
  worst.
- Integration (`test/health/component-health.integration.test.ts`, throwaway pgvector):
  401 unauthenticated; 200 authed with all components; killing a dep (stub probe failure)
  -> that component down + named cause + others ok; assert `/health` liveness is STILL the
  cheap `{ service, status: "ok" }` and did not touch the DB.

## Gates

`npx vitest run` (api), `npm run typecheck`, `eslint src`, `npm run openapi:check` all green.
NodeNext `.js` imports; `{ok,data}`/`{ok,error}` envelope; reuse connection-health vocabulary.
