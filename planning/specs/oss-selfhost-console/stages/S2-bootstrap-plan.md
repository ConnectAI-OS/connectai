# S2 plan: hardened bootstrap surface + migration ownership

_Stage S2 of the OSS self-host console epic. Branch `stage/s2-bootstrap`, based on the epic (S1 auth seam landed). TDD: failing test, impl, pass, commit per logical unit._

Implements the SEC-gated portion of `engineering.md` ADR-5 plus `TASKS.md` TASK-3, TASK-16, TASK-17. References `product.md` REQ-E1/REQ-S1/REQ-W1 and `VERIFICATION_PLAN.md` S2. S2 owns ONLY the bootstrap provisioning surface + migration ownership; the wizard UI (TASK-12, console), runtime-config (S1, shipped), and health decomposition (TASK-4) are other stages.

## Grounding (verified against the worktree)

- S1 shipped `apps/api/src/auth/local-provider.ts` with `createLocalAdmin(prisma, { email, password, workspaceName })` (Workspace + OWNER User subject `local:<uuid>` + LocalCredential, atomic txn). `workspaceName` is **required** by the current signature, so the bootstrap route defaults it when the body omits it.
- `resolveAuthMode()` returns `firebase | local | oidc` (`apps/api/src/auth/auth-mode.ts`).
- Vault helpers `writeSecret/readSecret/deleteSecret` (`@connectai/vault`); `readSecret` THROWS on absent.
- `session-key.ts` single-flight + read-after-write-reconcile is the template for the setup-token vault convergence.
- `local-login.ts` is the template for: `authRequired:false` raw route, zod body with bounded email/password, ERROR_CODE/STATUS envelope, the per-email in-memory sliding-window throttle (with `__reset*ForTest` + clock seam), and the 404-outside-local-mode guard.
- Migration today: the **api** Dockerfile `CMD` runs `npm run db:migrate -w @connectai/database && db:seed:catalog && tsx`. `db:migrate` = `prisma migrate deploy && prisma db execute manual-indexes.sql && manual-views.sql && manual-rls.sql`. `loop-svc` does NOT migrate. Prisma's own advisory lock covers `migrate deploy` only; the three manual `db execute` calls are unprotected, so concurrent api replicas can race on them. (Note: the grounding's `db:reset:hard` is not in the current CMD; nothing to touch there.)
- `prisma.user.count()` under `authRequired:false` runs with NO ALS workspace context, so the tenancy backstop exempts it (verified in `packages/database/src/index.ts` `assertTenantScope`: no ctx -> return).
- `authRequired:false` routes carry no `request.auth`, so the entitlement hook lets them through; no OPEN_PREFIXES change needed.

## TASK-17: single migration runner (one advisory lock over the whole sequence)

**Advisory-lock const:** `9_2_17_2026` decimal = `9217172026`? No: pick a documented fixed 64-bit constant. Chosen: **`0x53484D31`** is too small to be memorable; use the decimal literal **`7794837171529`** derived from ASCII "S2MIG" is opaque. Final decision (documented in the script): **`pg_advisory_lock(427_017)`** where `427017` reads as "4=DB, 27=migrate, 017=TASK-17". A single fixed bigint key, namespaced to this repo's migration step, unlikely to collide with Prisma's own lock (Prisma uses its own derived advisory key, not this constant).

- New script `packages/database/scripts/migrate-locked.mjs`:
  - Connect via `DATABASE_URL` using `pg` (already a transitive dep) or, to avoid a new dep, use `prisma db execute` for the lock SQL. Decision: use the `pg` Client if resolvable; else fall back to running the lock via a tiny `psql`-free path. Simpler + dependency-free: shell out to `prisma db execute --stdin` for `SELECT pg_advisory_lock(427017);` is NOT session-scoped across separate `db execute` invocations (each opens its own connection), so it MUST be one long-lived connection. Therefore use the `pg` package (present under `node_modules` via Prisma's engine? not guaranteed). **Decision: depend on `pg`** explicitly in `packages/database` devDeps/deps if not already present, open ONE client, `pg_advisory_lock(427017)`, run the existing `db:migrate` sequence via `execSync('npm run db:migrate ...')`, then `pg_advisory_unlock(427017)` in a `finally`, close, exit non-zero on error.
  - Session-level lock (not xact-level) so it spans the multiple child `prisma` processes the `db:migrate` script spawns; held on the runner's own connection for the whole sequence.
- New package script `db:migrate:locked` -> `node scripts/migrate-locked.mjs`.
- Update the api `Dockerfile` CMD: `db:migrate` -> `db:migrate:locked`. Keep `db:seed:catalog` + `tsx` as-is.
- Tests:
  - Unit: the lock key constant + the acquire/try-finally-release wrapper (extract the lock-key + a `withAdvisoryLock(client, fn)` helper into a testable module; assert lock acquired, fn ran, unlock called even when fn throws). No DB.
  - Integration (throwaway pg, S1 pattern): run two `migrate-locked` invocations CONCURRENTLY against the same fresh DB; assert both exit 0, no duplicate-index / deadlock error, and the schema is present (e.g. a known table + a manual index exist). Documents + proves the serialization guarantee over the WHOLE sequence.

## TASK-3 / TASK-16: hardened bootstrap surface

### setup-token module (`apps/api/src/auth/setup-token.ts`)
- `getSetupToken()`: if `process.env.SETUP_TOKEN` is set and non-empty, return it (operator override; not stored in vault, not regenerated). Else single-flight (session-key pattern): try `readSecret(SETUP_TOKEN_KEY)`; on hit return it; on miss generate `randomBytes(32).toString("base64url")` (>=32 bytes entropy), `writeSecret`, read-after-write reconcile, and **log it ONCE** to stdout: `Self-host setup token: <token> — use it at POST /bootstrap/setup, then it is consumed`. A module-level `emitted` guard ensures the line prints at most once per process.
- `consumeSetupToken()`: `deleteSecret(SETUP_TOKEN_KEY)` (single-use). Env-override tokens have nothing to delete (no-op-safe).
- `verifySetupToken(provided)`: constant-time compare (timingSafeEqual with a length guard, the `dev-principal.ts` pattern) against `getSetupToken()`.
- `__resetSetupTokenForTest()`: clears the cache + emitted flag.
- The token is NEVER logged again, NEVER returned by any endpoint.

### POST /bootstrap/setup (`apps/api/src/routes/bootstrap.ts`, authRequired:false)
zod body `{ token, email, password, workspaceName? }`, email/password bounded like local-login (email max 320, password max 1024). Guards in order, ALL independent hard-stops:
1. `resolveAuthMode() !== "local"` -> **404** not_found (firebase/oidc never expose bootstrap).
2. `await prisma.user.count() > 0` -> **410 Gone** "already configured" (the tamper-evident latch: existence of ANY user; checked BEFORE any expensive work / argon2 / token compare so it cannot be bypassed and is not a resettable boolean).
3. Per-token throttle (reuse the local-login sliding-window pattern, keyed by a single `"setup"` bucket since there is one token) -> 429 on brute-force.
4. `verifySetupToken(token)` mismatch -> **401** generic (no detail leak). Record a throttle failure.
5. Success: `createLocalAdmin(prisma, { email, password, workspaceName: workspaceName ?? <default> })`, then `consumeSetupToken()`, return **200 `{ ok: true }`**.

Migrations are NOT run here (TASK-17 owns that); bootstrap assumes a migrated schema (the `user.count()` query proves the table exists).

### GET /bootstrap/status (authRequired:false)
Returns `{ configured: boolean, authMode }`, `configured = (await prisma.user.count()) > 0`. NO secrets, NO token. Lets the S7 wizard decide whether to show setup.

### Wiring + OpenAPI
- `registerBootstrapRoutes(app, prisma)` registered in `index.ts` near `registerConfigRoute`.
- Add zod schemas + `registerPath` for both routes in `openapi/registry.ts` (404/410/401/429 documented for setup; 200 for status). Add `gone: 410` to `STATUS` and a `gone` ERROR_CODE/ERROR_MESSAGE in `constants.ts`.
- `npm run openapi` to regen `openapi.json` + web client so `openapi:check` passes.

## Security properties (SEC-gated) and how each is tested

| Property | Mechanism | Test |
|---|---|---|
| Not reachable once configured | `user.count() > 0` -> 410, checked BEFORE token compare / argon2 | integration: after a successful setup, a second setup -> 410; status -> configured:true |
| Latch is tamper-evident, not a boolean | latch = existence of a User row (deleting a flag cannot re-open; you would have to delete the operator) | integration asserts 410 keyed on the row, not an env/flag |
| High-entropy token (>=32 bytes) | `randomBytes(32).toString("base64url")` | unit asserts decoded length >= 32 |
| Constant-time compare | `timingSafeEqual` + length guard | unit on `verifySetupToken` (equal/longer/shorter) |
| Token never logged after first emit | module `emitted` guard | unit: spy stdout, call getSetupToken twice, one emission |
| Single-use (consumed on success) | `consumeSetupToken` deletes vault key | integration: after success the vault key is gone; unit on consume |
| No default admin/password | first admin ONLY via this token-gated path | existing createLocalAdmin has no default; no seed creates a User |
| Not localhost-dependent | gate on token + state only, no IP/X-Forwarded check | by construction; route has no network-position logic |
| No secret in logs except the one-time emit | only the token line; 401 is generic; no token echoed | unit (generic 401, no token in body) |
| Token brute-force | per-token sliding-window throttle -> 429 | integration: repeated wrong tokens -> 429 |
| firebase mode untouched | 404 in firebase mode | integration: AUTH_MODE=firebase -> 404 for both routes |

## DB stand-up for integration tests
Throwaway `pgvector/pgvector:pg16` docker container on a unique port + name (S1 `local-login.integration.test.ts` pattern): `docker run -d`, wait `pg_isready`, `prisma migrate deploy`, `createPrismaClient(DB_URL)`, mock `@connectai/vault` with an in-memory store. The migrate-locked integration test additionally runs the locked runner itself (no pre-migrate) to prove serialization on a virgin DB.

## Commit plan (one logical unit each)
1. TASK-17: migrate-locked runner + script + Dockerfile CMD + unit + integration tests.
2. constants: add `gone` (410) status + error code/message (shared, used by TASK-3).
3. TASK-16: setup-token module + unit tests.
4. TASK-3: bootstrap routes + integration tests + wiring.
5. OpenAPI: registry entries + regenerated spec + web client.

## Deviations / notes
- Grounding mentioned `db:reset:hard` in the CMD; the current CMD has no such step, so "do not touch hard-reset" is vacuously satisfied.
- `createLocalAdmin` requires `workspaceName`; the route defaults it (`"My Workspace"`) when the body omits it, matching the optional-in-body contract.
- The throttle is per-process best-effort (same caveat as local-login); a durable token lockout is out of S2 scope.
