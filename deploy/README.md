# ConnectAI Railway Deploy

ConnectAI production requires separate Railway services for the API, loop worker, and web app. The API can enqueue ingestion jobs without the worker, but nothing will consume `sync.connection` or emit `sync.tick` logs unless the loop worker service is deployed and healthy.

## Services

| Service | Railway config file | Dockerfile | Health check | Required notes |
| --- | --- | --- | --- | --- |
| `api` | `deploy/railway/api.railway.json` | `Dockerfile` | `/health` | Runs migrations on boot through the API Dockerfile CMD. |
| `loop-svc` | `deploy/railway/loop-svc.railway.json` | `Dockerfile.loop-svc` | `/healthz` | Long-running pg-boss worker. Must share the same `DATABASE_URL` as `api`. |
| `web` | `deploy/railway/web.railway.json` | `Dockerfile.web` | `/` | Vite static app. Build-time Firebase and API URL vars must be set before deploy. |
| `postgres` | Railway Postgres service | n/a | n/a | Must be pgvector-capable. pg-boss uses this same database in its own `pgboss` schema. |

Railway config-as-code is single-service config. In Railway service settings, point each service at the matching config file above. Keep the repository root as the build context so the Dockerfiles can copy shared workspace packages.

## Required Variables

Set the variables from `deploy/env.production.example` on both `api` and `loop-svc` unless marked web-build-only. The critical ingestion variables are:

- `DATABASE_URL`, identical on `api` and `loop-svc`.
- `NODE_ENV=production`.
- `INFISICAL_SITE_URL`, `INFISICAL_CLIENT_ID`, `INFISICAL_CLIENT_SECRET`, `INFISICAL_PROJECT_ID`, `INFISICAL_ENVIRONMENT`.
- `AI_GATEWAY_API_KEY` unless intentionally using another non-Ollama hosted inference configuration.
- Provider OAuth vars for the connected providers.
- Stripe vars if billing is enabled.

Do not set `COBRAIN_DEV_STUB_ACT`, `ENCRYPTION_SECRET`, `FIREBASE_AUTH_EMULATOR_HOST`, `STRIPE_API_BASE`, or `OLLAMA_*` in managed production.

## Deploy Checklist

1. Configure the `api` Railway service to use `deploy/railway/api.railway.json`.
2. Configure the `loop-svc` Railway service to use `deploy/railway/loop-svc.railway.json`.
3. Configure the `web` Railway service to use `deploy/railway/web.railway.json`.
4. Confirm `api` and `loop-svc` have the same `DATABASE_URL` value.
5. Deploy `api` first so migrations run.
6. Deploy `loop-svc` and verify `/healthz` is healthy.
7. Verify `loop-svc` logs include `booted ... pg-boss schedules active`.
8. Connect a tool and verify `loop-svc` logs include either `sync.tick due connections` or `cold-start phase 1`.

## Verification

Run this local config check before shipping deploy changes:

```bash
node scripts/deploy/check-railway-config.mjs
```

The check pins the loop worker to `Dockerfile.loop-svc` and `/healthz`, which prevents the production failure mode where the API connects a tool but no worker is running to ingest it.
