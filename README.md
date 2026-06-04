# ConnectAI

> The self-improving company OS for small business.

ConnectAI connects the tools a business already uses (Gmail, Slack, Granola, the CRM, the accounting tool), derives a durable **company brain** from them, and runs continuous agents that proactively propose actions. The owner approves each one with a single tap, and every edit they make teaches the system their voice. The company gets measurably better at running itself every week, with the owner always at the edge.

This is the commoditized version of the "recursive self-improving company" thesis: not a co-pilot bolted onto an existing tool, but a company that senses, decides, acts, and learns on its own, governed by one-tap approvals an owner already trusts.

## Status

Founding strategy and architecture. No product code yet. See `planning/` for the thinking:

- **`planning/SELF_IMPROVING_COMPANY_REFRAME.md`**: the why. Maps the five-layer self-improving-company loop and where the opportunity sits.
- **`planning/SELF_IMPROVING_COMPANY_PIVOT.md`**: the what and how. Greenfield build plan, system architecture, the hybrid API + browser-use connection model, and a two-slice MVP.
- **`planning/COMPETITIVE_LANDSCAPE.md`**: the field. Where ConnectAI sits against Stafr, Gooseworks, Motion, Ema, Paperclip, Goose, and the rest.
- **`planning/PRODUCT_ROADMAP.md`**: versioned releases (v0.1 foundation, v0.5 prove the loop on Gmail, v0.7 browser-use, v1.0 breadth), success criteria, and the north-star metrics.
- **`planning/PRODUCT_SPEC.md`**: the product details. Target user, principles, the key surfaces (onboarding/connect, the take-action feed, the insight card, the brain view), and the MVP feature list.
- **`planning/GO_TO_MARKET.md`**: segments and beachhead, positioning and wedge, launch sequence, channels.
- **`planning/BUSINESS_PLAN.md`**: business model (hosted subscription, specifics deferred), market, cost structure, risks.
- **`planning/ERD.md`**: the proposed (pre-code) core data model derived from the architecture.
- **`planning/ENGINEERING_ROADMAP.md`**: the granular engineering decision log, especially how heterogeneous data is diarized/synthesized into a brain with semantic and intent-based query patterns.

## Local development

The repo is a Turborepo + npm-workspaces monorepo: `apps/api` (Fastify REST API), `apps/web` (Vite + React SPA), and `packages/database` (Prisma + pgvector brain schema). One command boots the whole local stack in Docker.

**Local inference uses Ollama by default.** The F3 inference chokepoint (`@connectai/inference`) routes every model call. In local dev the env default `COBRAIN_INFERENCE_PROVIDER=ollama` points it at a local `ollama serve` (`OLLAMA_BASE_URL=http://localhost:11434`, `OLLAMA_MODEL=qwen3.5:latest`) so the brain runs with **no Anthropic key**. Start Ollama separately (`ollama serve` + `ollama pull qwen3.5:latest`); `dev:stack` runs a non-fatal reachability check and warns (without aborting) if it is down. The production path is `COBRAIN_INFERENCE_PROVIDER=anthropic`, which is Anthropic-direct and requires `ANTHROPIC_API_KEY`.

Smoke-test the chokepoint against the local model end to end:

```bash
COBRAIN_INFERENCE_PROVIDER=ollama OLLAMA_BASE_URL=http://localhost:11434 OLLAMA_MODEL=qwen3.5:latest \
  npm run dev:inference-smoke
```

### Prerequisites

- **Docker** (29+). The `dev:stack` runs Postgres, Redis, and Infisical as containers.
- **Node 22** (see `.nvmrc`; `engines.node >=20`). With nvm: `nvm use`.
- **Java/JRE** for the Firebase Auth emulator used by authenticated local flows.
- `python3`, `curl`, `openssl`, and `lsof` on PATH (used by the dev:stack script for Infisical provisioning and port management).

### Quick start

```bash
cp .env.local.example .env.local   # optional; dev:stack also fills in Infisical creds
npm install                        # installs + links the @connectai/* workspaces
npm run dev:stack                  # boots everything; Ctrl+C tears it all down
```

`npm run dev:stack` is always-on (no opt-out flags) and runs this sequence:

1. Start **Postgres** (`pgvector/pgvector:pg16`, container `cobrain-postgres`), wait for `pg_isready`.
2. Start **Redis** (`redis:7-alpine`, container `cobrain-redis`).
3. Start **Infisical** (`infisical/infisical:latest`, container `cobrain-infisical`), wait for `/api/status`, then provision a machine identity and persist `INFISICAL_CLIENT_ID/SECRET/PROJECT_ID` into `.env.local`. Provisioning is idempotent (skipped when creds already exist) and soft-fails (the api boots on the `ENCRYPTION_SECRET` dev fallback if it cannot provision).
4. `prisma generate` + `prisma migrate deploy` + seed for `@connectai/database`.
5. Start the **api** (Fastify, port 4000), wait for `/health`.
6. Start the **web** dev server (Vite, port 5173).

Press Ctrl+C and the trap removes the three containers and stops the api/web dev servers.

> The Postgres image **must** be `pgvector/pgvector:pg16`. The brain schema declares a `vector(1536)` column plus an HNSW index; vanilla `postgres` lacks the `vector` extension and the migration fails.

### Local query E2E

Run the browser query smoke against the seeded stack:

```bash
npm run e2e:query-local
```

The harness preflights Docker, Java/JRE, Ollama, and a usable Chromium executable before starting `COBRAIN_SEED_DEMO=1 npm run dev:stack`. It then signs in through the Firebase Auth emulator and submits the seeded `/ask` question in a visible Playwright Chrome window so a human can watch the flow. The harness defaults to headed mode with `PLAYWRIGHT_SLOW_MO_MS=300`; set `PLAYWRIGHT_HEADLESS=1` for a non-visual run. If Playwright's managed Chromium cannot be installed on your OS, set `PLAYWRIGHT_CHROMIUM_EXECUTABLE=/path/to/chrome`.

To run connector-PR-specific mock-data questions without editing the spec, pass a JSON array:

```bash
QUERY_E2E_QUESTIONS_JSON='["What does HubSpot show is the most urgent sales follow-up?"]' npm run e2e:query-local
```

### Ports

| Service | Port | URL |
|---------|------|-----|
| api (Fastify) | 4000 | http://localhost:4000 (`/health`) |
| web (Vite) | 5173 | http://localhost:5173 |
| postgres (pgvector) | 5432 | postgresql://postgres:postgres@127.0.0.1:5432/cobrain_dev |
| redis | 6379 | redis://127.0.0.1:6379 |
| infisical | 8082 | http://localhost:8082 |

### OpenAPI client

`apps/api` emits `apps/api/openapi/openapi.json` and `apps/web` consumes a generated client from it (both artifacts are committed for offline builds). Regenerate after changing a route:

```bash
npm run openapi        # regenerate openapi.json + the web client
npm run openapi:check  # verify the committed artifacts are up to date (CI-friendly, no writes)
```

### Docker (api only)

```bash
docker build -f Dockerfile -t cobrain-api .
```

builds the `apps/api` service image (3-stage: deps / builder / runner; runs `prisma migrate deploy` then boots the api). `apps/web` is a static SPA and is intentionally not containerized here.

## Pitch

`pitch/` holds the pre-seed VC deck (HTML, open `pitch/index.html`), with four framings: `main`, `platform`, `roi`, `visionary`. The deck currently uses the name "Stafr"; the product name is being reconciled to ConnectAI (see the naming note in the founding-strategy PR).

## Lifting from Stafr

ConnectAI lifts hardened pieces (credential vault, the Gmail connector) from the existing Stafr codebase (`crew-workforce`) and rebuilds the agent loop from scratch, because the old loop's core abstraction is the wrong shape. See the pivot doc for the keep-vs-rebuild line.
