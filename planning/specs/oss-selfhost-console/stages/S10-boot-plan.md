# S10 plan: one-command boot + prebuilt images + SELF_HOSTING.md

> Stage: S10 (FINAL). Branch: `stage/s10-boot`. Tasks: TASK-13 (console as default
> self-host frontend + one-command boot), TASK-19 (prebuilt images), TASK-15
> (`SELF_HOSTING.md`). Traces: AC-1, AC-2 (`product.md`); S10 proof in
> `VERIFICATION_PLAN.md`. No em dashes (CLAUDE.md).

## Goal

From a clean checkout, ONE documented command brings the self-host stack to a
healthy, console-served, ready-for-the-wizard state. The standalone console
(S6-S9), not the cloud SPA, is the self-host frontend.

## What exists (grounding)

- `docker-compose.selfhost.yml`: `db` (pgvector), `infisical` + its db/redis,
  `api` [build, Dockerfile], `loop-svc` [build], `web` [build, cloud SPA],
  `ollama`. `COBRAIN_DEPLOYMENT_MODE=selfhost` is pinned on api+loop-svc. The
  `web` service builds the cloud SPA (marketing + Firebase + paywall): wrong tool
  for self-host.
- `apps/selfhost-console`: standalone Vite+React app (port 5273 in dev). Reads
  `VITE_API_BASE_URL` (build-time, default `http://localhost:4000`) for the API
  base, then `GET /config` at runtime for auth/inference mode. Local-auth-first.
- `GET /bootstrap/status` and the bootstrap setup surface require
  `AUTH_MODE=local` (else 404). The compose does NOT currently set `AUTH_MODE`,
  so it defaults to `firebase`: the console's local-auth path is dead until we
  set `AUTH_MODE=local` on api + loop-svc.
- Setup token: emitted to `docker logs api` at boot when unconfigured + local
  (`emitSetupTokenAtBootIfUnconfigured`).
- Migrations: the api Dockerfile owns them (`db:migrate:locked`); loop-svc does
  not migrate. No change to ownership in S10.

## Scope

### 1. Console as the default self-host frontend (TASK-13)

- **`Dockerfile.console`**: multi-stage, mirroring `Dockerfile.web` but for
  `apps/selfhost-console`. `VITE_API_BASE_URL` is a build arg (the console reads
  `/config` at runtime, so the only build-time value it needs is the API base
  URL; no Firebase args). `serve -s dist` on `$PORT` (default 8080).
- **Remove `.dockerignore` of apps/web?** No: console is a separate app, not
  excluded. The console build needs its own source; whole-repo copy + `npm ci`
  like Dockerfile.web (the console has the `@connectai/ui` workspace dep, so a
  full install is required anyway).
- **Compose**: REPLACE the `web` service with a `console` service building via
  `Dockerfile.console`, `VITE_API_BASE_URL` build arg, served on `5273:8080`
  (host 5273 to match the console's known port; container 8080). Keep
  api/loop-svc/db/infisical/ollama. Add `AUTH_MODE=local` to api + loop-svc
  `environment:` (pinned alongside `COBRAIN_DEPLOYMENT_MODE=selfhost`, same
  override-the-env_file rationale). Add a healthcheck to api (`GET /health`),
  console (`GET /`), and `depends_on` so console waits on api healthy. The cloud
  `Dockerfile.web` stays in the repo untouched (cloud deploy unaffected).

### 2. One-command boot (TASK-13)

- **`scripts/selfhost/up.sh`** + a thin **`Makefile`** target `make selfhost`:
  1. `cp deploy/selfhost/.env.example deploy/selfhost/.env` if absent; generate
     the random secrets (INFISICAL_ENCRYPTION_KEY / AUTH_SECRET /
     OAUTH_STATE_SECRET) into the fresh `.env` so it is bootable unattended.
  2. `docker compose -f docker-compose.selfhost.yml up -d infisical` and wait
     healthy.
  3. `scripts/selfhost/provision-infisical.sh` (idempotent; fills INFISICAL_*).
  4. `docker compose -f docker-compose.selfhost.yml up -d` (full stack).
  5. Wait for api `/health` and the console to serve; PRINT next steps: open the
     console URL, copy the setup token from `docker compose logs api`, run the
     wizard.
- The existing 3-4 step path stays documented and working; the wrapper is the
  headline.

### 3. Prebuilt images (TASK-19)

- **`scripts/selfhost/build-images.sh`**: builds versioned `api`, `loop-svc`,
  `console` images tagged `${REGISTRY:-ghcr.io/connectai-os}/<image>:${TAG:-...}`
  and, if `PUSH=1`, pushes. Honest: pushing needs registry creds not present
  here, so the WORKING DEFAULT in compose stays `build:`; the script + commented
  `image:` refs + documented publish step are the deliverable.
- Add commented `image:` lines beside each `build:` in the compose so an operator
  can switch to prebuilt images by uncommenting.

### 4. `SELF_HOSTING.md` (TASK-15)

Root-level complete deploy guide: prerequisites (Docker + ~RAM for Ollama), the
ONE-command boot, env reference (WEB_ORIGIN/PUBLIC_BASE_URL, inference choice
ollama vs BYO, AUTH_MODE=local, the vault), the first-run wizard walkthrough
(setup token from logs -> /setup -> admin -> inference/model-pull -> connect),
per-connector OAuth setup (redirect URL pattern + provider registration), the
vault note (Infisical default; lite file-vault deferred per ADR-7), inference
(Ollama model pull time/size; BYO), upgrades/day-2 (Settings; migrations run
locked on boot), troubleshooting (setup token, OAuth redirect mismatch, Ollama
not pulled, ports/CORS). Linked from the README self-hosting section.

## Proof (VERIFICATION_PLAN S10)

- `docker compose -f docker-compose.selfhost.yml config` validates.
- `Dockerfile.console` builds.
- A REAL cold boot of the core path (db + api + console + ollama/infisical if the
  host can take it). Host has noted OOM pressure: if the FULL Infisical+Ollama
  stack OOMs, boot the essential subset (db + api + console, file-vault fallback,
  `AUTH_MODE=local`) and config-validate the heavy services. Capture: api
  `/health` green, console serves + renders login/wizard, `GET /bootstrap/status`
  -> `{ configured:false, authMode:"local" }`, `docker compose ps` healthy. Be
  HONEST about booted vs config-validated.

## Constraints

- Keep `apps/web` + cloud `Dockerfile.web` intact (web removed from the SELF-HOST
  compose only, not deleted).
- After: compose `config` valid, console builds, root typecheck/lint/build green,
  affected tests green. Commit logically. No em dashes.
