# S10 cold-boot evidence

Captured 2026-06-10 on the dev host. Honest split: what really booted vs what was
config-validated only.

## What really booted (real containers, Docker network)

The console-served core path, using the PREBUILT images this stage produces
(`connectai-api:latest` from `Dockerfile`, console from `Dockerfile.console`):

- `db` (pgvector/pgvector:pg16), `api` (file-vault fallback: `NODE_ENV=development`
  + `ENCRYPTION_SECRET`, `AUTH_MODE=local`, `COBRAIN_DEPLOYMENT_MODE=selfhost`),
  `console` (built with `VITE_API_BASE_URL=http://localhost:4000`).

Results:

```
GET /health          -> {"ok":true,"data":{"service":"cobrain-api","status":"ok"}}
GET /config          -> {"ok":true,"data":{"authMode":"local","publicBaseUrl":"http://localhost:4000","inferenceMode":"local"}}
GET /bootstrap/status -> {"ok":true,"data":{"configured":false,"authMode":"local"}}
api logs             -> "Self-host setup token: <token> — use it at POST /bootstrap/setup, then it is consumed"

console GET /        -> HTTP 200, <title>ConnectAI Console</title>
console GET /setup   -> HTTP 200 (SPA deep-link rewrite)
console GET /login   -> HTTP 200
```

Playwright against `http://localhost:5273/`: the unconfigured instance routed into
the live first-run wizard (REQ-S1). See `s10-coldboot-console-wizard.png`: "First-run
setup", the 4-step indicator (Welcome / Administrator / Inference / Done), Welcome
content, Continue button. This is the AC-1 / AC-2 console-served proof.

## Config-validated only (not booted on this host)

- `docker compose --env-file deploy/selfhost/.env -f docker-compose.selfhost.yml config`
  exits 0; services = db, infisical(+db+redis), api, loop-svc, console, ollama
  (the cloud `web` service is GONE, replaced by `console`). `AUTH_MODE: local`
  rendered on both api and loop-svc.
- **Infisical + Ollama** were NOT booted into the api path. Infisical's container
  starts and reports healthy, but the bundled `infisical/infisical:latest`
  admin-signup route returns 404 on this host, so `provision-infisical.sh` cannot
  mint the machine identity here (a provisioning / upstream-image-version issue,
  outside S10 scope). The api was therefore booted against the dev file-vault
  fallback to prove the rest of the console-served path. Ollama (the multi-GB
  model pull) was left out to respect host memory; it is config-validated.

## Boot-path fix found during proof

Compose `${INFISICAL_ENCRYPTION_KEY}` / `${INFISICAL_AUTH_SECRET}` interpolation
reads from `--env-file` (or the shell), NOT from a service's `env_file:`. Without
`--env-file deploy/selfhost/.env`, Infisical boots with a blank key and
crash-loops. Fixed: `scripts/selfhost/up.sh`, the `Makefile`, and the compose +
SELF_HOSTING.md docs now all pass `--env-file deploy/selfhost/.env`.
