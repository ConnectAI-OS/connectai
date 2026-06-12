# S12 Implementation Plan: Deploy beyond localhost

> specToProvenPR stage. One PR into `plan/oss-selfhost-console`. TDD.

**Goal:** a CTO can stand the stack up on a real host/domain without hitting the baked-`localhost` cliff: `make selfhost` loudly flags an inconsistent origin config (the #1 self-host failure, audit F2) instead of silently serving a console whose JS calls `localhost`, and the runbook has a "Deploying beyond localhost" section.

**Architecture:** Pure DX + docs. up.sh already rebuilds the console each boot to match `VITE_API_BASE_URL` (so a changed `.env` is honored). The missing piece is a *consistency guard* + guidance. Factor the origin check into a standalone, hermetically-testable `scripts/selfhost/check-origins.sh` that up.sh calls (advisory, never blocks eval), plus a runbook section. No app/compose/backend change.

## Files
- **Create** `scripts/selfhost/check-origins.sh` — reads `PUBLIC_BASE_URL` / `WEB_ORIGIN` / `VITE_API_BASE_URL` from env, prints the resolved three, and emits: a one-line LOCALHOST-MODE notice when all three are localhost (eval), or specific `WARNING:` lines when the config is inconsistent (a localhost `VITE_API_BASE_URL` on a remote `PUBLIC_BASE_URL`; a localhost `WEB_ORIGIN` on a remote deploy; an https/http scheme mismatch). Always exit 0 (advisory).
- **Modify** `scripts/selfhost/up.sh` — after the `.env` is ready, extract the three vars and call `check-origins.sh` so every boot surfaces the posture.
- **Create** `apps/api/test/selfhost/check-origins.unit.test.ts` — vitest execs the script with env permutations and asserts the LOCALHOST-MODE notice, the three WARNING cases, and the all-consistent-remote clean case.
- **Modify** `SELF_HOSTING.md` — new "Deploying beyond localhost" section (set the three URLs together; rebuild is automatic; TLS + `COOKIE_SECURE`; the cross-site cookie `sameSite=lax` caveat for split console/API domains).

## Verification plan (before code)
- **Hermetic:** the vitest exec test proves each branch (all-localhost notice; localhost-API-on-remote WARNING; localhost-WEB_ORIGIN WARNING; scheme-mismatch WARNING; clean remote = no WARNING).
- **Live:** run `check-origins.sh` against a real `.env` permutation in the running stack context; set `PUBLIC_BASE_URL=https://ops.example.com` + a localhost `VITE_API_BASE_URL` and confirm `make selfhost`'s output carries the loud WARNING; set all three consistent and confirm the clean line. (No full re-boot needed; the guard runs early.)

**Gates:** `/review` to zero; tests + typecheck + lint green. (`/cso` optional: config + docs, no auth surface.)
