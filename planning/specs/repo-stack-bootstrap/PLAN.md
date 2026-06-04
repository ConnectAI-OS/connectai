# ConnectAI Monorepo Bootstrap: Delegation-Ready Implementation Plan

> Single source of truth for the orchestrator. Each Work Package (WP) section is self-contained and copy-pasteable into a subagent prompt. No em dashes in prose (CLAUDE.md convention). All paths are absolute from the repo root `/home/thor/repos/cobrain-os`.
>
> _Generated 2026-06-01 via `/withInterview` + a Plan subagent. Locked decisions captured from the requirements interview._

## Locked decisions (do not relitigate)

- **Monorepo:** Turborepo + npm workspaces, `packageManager: npm@11`, Node 22 LTS, `engines.node >=20`.
- **apps/api:** Fastify hosting FairShareEstate's typed-router/handler pattern (`defineRoute`, `RouteEntry`/`ControllerDefinition`, `ApiRequest`/`ApiResponse`, controllers, `result.ts`). zod schemas drive validation AND an emitted `openapi.json`. Scope = pattern + health route + ONE sample resource. NOT lifting the real Gmail connector/vault client (TASK-3, separate).
- **apps/web:** Vite + React SPA + React Router. Substrate matched to crew: MUI + Tailwind v4 + lifted `@/theme` palette + `@/` aliases. Consumes a generated OpenAPI client. Conventions + app shell only, no feature components copied yet.
- **packages/database:** Prisma + pgvector, the real MVP-0 brain schema (TASK-4, ERD §4.1-4.17).
- **dev:stack:** clean minimal rewrite, always-boot Postgres+pgvector / Redis / Infisical(+provisioning), then Prisma migrate+seed, then api + web dev servers.
- **Docker:** minimal multi-stage Dockerfile for apps/api + root `.dockerignore`.
- **Ports:** api :4000, web :5173, postgres :5432, redis :6379, infisical :8082.
- **Extras:** `.env.local.example`, README "Local development" section, root tsconfig/eslint/prettier/.gitignore. No GitHub Actions CI.

---

## 0. Git workflow (epic branch + worktrees)

All build work happens off an integration **epic branch**, never directly on `main`. Each stage is built in its own git **worktree** under `.worktrees/` and opened as a **PR against the epic branch**, so the integrated result can be verified on the epic branch before a single final merge to `main`.

- **Base:** latest `origin/main` (fetch first). Unrelated uncommitted planning edits on the local `main` checkout stay there and are NOT carried into the epic.
- **Epic branch:** `epic/repo-stack-bootstrap`, created from `origin/main` and pushed. It is the PR base for every stage and the verification surface.
- **Stage branches / worktrees:** each stage gets a branch and a dedicated worktree:

  | Stage | Branch | Worktree |
  |-------|--------|----------|
  | WP0 root scaffold | `stage/0-root-scaffold` | `.worktrees/stage-0-root-scaffold` |
  | WP2 database | `stage/2-database` | `.worktrees/stage-2-database` |
  | WP1 dev:stack + Docker | `stage/1-devstack-docker` | `.worktrees/stage-1-devstack-docker` |
  | WP3 apps/api | `stage/3-api` | `.worktrees/stage-3-api` |
  | WP4 apps/web | `stage/4-web` | `.worktrees/stage-4-web` |
  | WP5 openapi client | `stage/5-openapi-client` | `.worktrees/stage-5-openapi-client` |
  | WP6 review | (review on epic) | n/a |

- **Branch-from rule:** each stage branches from the **current epic tip**, so it inherits everything already merged (e.g. WP3 branches off epic after WP0 + WP2 have landed there). Parallel Stage 2 (`apps/api` ∥ `apps/web`) means two worktrees branched from the same epic tip, two PRs.
- **Merge policy:** a completed stage is pushed and opened as a PR into `epic/repo-stack-bootstrap`. Stage PRs are merged into the epic to unblock dependent stages and accumulate the integrated build.
- **Per-stage orchestrator loop (mandatory):** for each stage the orchestrator runs:
  1. **Implement:** dispatch an implementer subagent against the WP spec in that stage's worktree; open the PR into the epic.
  2. **Review + address:** run `/review <pr>` then `/addressReview <pr>`, looping until findings of ALL severities (critical, high, medium, low) are resolved or explicitly waived.
  3. **Merge:** merge the PR into `epic/repo-stack-bootstrap`.
  4. **Advance:** branch the next stage off the updated epic tip and repeat.
- **Final gate (human):** after the epic branch passes the §6 whole-repo acceptance, a single PR `epic/repo-stack-bootstrap → main` is opened and left for the user to verify and merge. The orchestrator does NOT merge to `main`.
- **`.gitignore`:** `.worktrees/` is ignored (WP0).
- **Cleanup:** `git worktree remove .worktrees/<stage>` after its PR merges into the epic.

---

## 1. Overview and target tree

We bootstrap a Turborepo + npm-workspaces monorepo (`packageManager: npm@11`, Node 22 LTS, `engines.node >=20`) with two apps and one shared database package, plus an always-on local-dev stack. The brain schema (`packages/database`) is the real MVP-0 schema from ERD §4.1-4.17. `apps/api` ports FairShareEstate's typed-router authoring pattern onto Fastify and emits `openapi.json`. `apps/web` is a Vite+React SPA consuming a generated client from that spec.

```
/home/thor/repos/cobrain-os
├── package.json                        # WP0 root: workspaces, turbo scripts, dev:stack
├── package-lock.json                   # WP0 (generated by npm install)
├── turbo.json                          # WP0: dev/build/test/typecheck/lint pipelines
├── tsconfig.base.json                  # WP0: shared compiler base (extended by every workspace)
├── eslint.config.mjs                   # WP0: flat config, typescript-eslint
├── .prettierrc.json                    # WP0
├── .gitignore                          # WP0: node_modules, dist, .env.local, .turbo
├── .dockerignore                       # WP1
├── .env.local.example                  # WP1: DATABASE_URL, Infisical vars, ENCRYPTION_SECRET, ports
├── Dockerfile                          # WP1: multi-stage for apps/api (Node)
├── README.md                           # WP0 edit: add "Local development" section
├── CLAUDE.md                           # exists (do not modify)
├── planning/                           # exists (read-only reference)
├── scripts/
│   ├── dev/
│   │   └── start-local-stack.sh        # WP1: clean minimal dev:stack rewrite
│   └── openapi/
│       └── generate-web-client.mjs     # WP5: spec -> web client generator
├── packages/
│   └── database/                       # WP2 (TASK-4: the brain schema)
│       ├── package.json                # name @connectai/database; db:migrate/seed/generate scripts
│       ├── prisma.config.ts            # schema + migrations path + datasource url
│       ├── tsconfig.json               # extends ../../tsconfig.base.json
│       ├── prisma/
│       │   ├── schema.prisma           # full MVP-0 brain schema (workspace-scoped)
│       │   ├── migrations/
│       │   │   └── 00000000000000_init/
│       │   │       └── migration.sql   # generated, then hand-edited for vector ext + HNSW
│       │   └── seed.ts                 # minimal workspace + user + connector-type seed
│       └── src/
│           └── index.ts                # re-exports PrismaClient + generated types
├── apps/
│   ├── api/                            # WP3 (Fastify typed router)
│   │   ├── package.json                # name @connectai/api; dev/build/openapi:generate
│   │   ├── tsconfig.json
│   │   ├── src/
│   │   │   ├── index.ts                # Fastify bootstrap, register controllers, listen :4000
│   │   │   ├── constants.ts            # STATUS, ERROR_CODE, ERROR_MESSAGE, HTTP_METHOD (ported)
│   │   │   ├── transport/
│   │   │   │   ├── types.ts            # RouteSchema, RouteEntry, ApiRequest, ApiResponse, defineRoute (ported)
│   │   │   │   ├── result.ts           # appErr mapper (ported)
│   │   │   │   ├── context.ts          # toAppContext (ported, trimmed)
│   │   │   │   └── fastify-adapter.ts  # NEW: registerControllers(fastify, defs) RouteEntry->fastify.route
│   │   │   ├── application/
│   │   │   │   └── result.ts           # AppResult/ok/err/AppError (ported)
│   │   │   ├── controllers/
│   │   │   │   ├── health-controller.ts        # GET /health
│   │   │   │   └── workspace-controller.ts      # ONE sample resource route (full path demo)
│   │   │   ├── routes/
│   │   │   │   ├── health.ts            # ControllerDefinition basePath "/health"
│   │   │   │   └── workspaces.ts        # ControllerDefinition basePath "/workspaces"
│   │   │   └── openapi/
│   │   │       ├── registry.ts         # OpenAPIRegistry + zod schemas + registerPath per route
│   │   │       └── generate.ts         # writes openapi/openapi.json
│   │   └── openapi/
│   │       └── openapi.json            # emitted artifact (WP3 produces, WP5 consumes)
│   └── web/                            # WP4 (Vite + React SPA)
│       ├── package.json                # name @connectai/web; dev (vite :5173)/build/preview
│       ├── tsconfig.json
│       ├── tsconfig.node.json          # for vite.config typecheck
│       ├── vite.config.ts              # @vitejs/plugin-react, @tailwindcss/vite, @/ alias
│       ├── index.html
│       ├── src/
│       │   ├── main.tsx                # ReactDOM root, ThemeProvider, RouterProvider
│       │   ├── App.tsx                 # router + app shell
│       │   ├── index.css               # Tailwind v4 @import + @theme palette block
│       │   ├── theme/
│       │   │   ├── tokens.ts           # lifted palette (hex/rgba)
│       │   │   └── index.ts            # MUI createTheme from tokens
│       │   ├── components/
│       │   │   └── ui/
│       │   │       └── .gitkeep        # conventions only, no feature components yet
│       │   ├── pages/
│       │   │   └── HomePage.tsx        # placeholder page (MUI + Tailwind substrate proof)
│       │   └── services/
│       │       ├── api.ts              # typed fetch wrapper apiRequest<T>()
│       │       └── generated/          # WP5 output
│       │           ├── api-types.ts    # generated
│       │           └── api-client.ts   # generated
```

## 2. Shared interfaces and contracts

These are frozen up front so WP3 (api) and WP4 (web) can build in parallel without live coordination. WP5 mechanically bridges them.

### 2.1 The `ApiResponse` envelope (the wire contract)

Every JSON response from `apps/api` is exactly one of (ported from FairShareEstate `functions/src/transport/rest/types.ts`):

```ts
type ApiResponse<T> =
  | { ok: true; data: <resolved data> }
  | { ok: false; error: { code: string; message: string; details?: unknown; statusHint?: number } };
```

- Success status: 200 for GET/PUT/DELETE, 201 for POST.
- `statusHint` is consumed by the adapter to set the HTTP status and is NOT serialized into the error body (matches FairShareEstate `router.ts` lines 202-217).
- Zod validation failure returns `{ ok:false, error:{ code: "validation_failed", message, details:[{path,message}] } }` at HTTP 400.

### 2.2 Error codes (shared vocabulary)

`apps/api/src/constants.ts` ports FairShareEstate's `STATUS`, `HTTP_METHOD`, `ERROR_CODE`, `ERROR_MESSAGE` trimmed to the connectai MVP surface. Minimum keys:
- `ERROR_CODE`: `unauthorized`, `forbidden`, `bad_request`, `validation_failed`, `not_found`, `conflict`, `internal_error`, `rate_limited`.
- `STATUS`: `ok:200, created:201, noContent:204, badRequest:400, unauthorized:401, forbidden:403, notFound:404, conflict:409, tooManyRequests:429, internal:500`.

### 2.3 The OpenAPI -> client boundary (the WP3 / WP5 / WP4 contract)

- WP3 emits `apps/api/openapi/openapi.json` (OpenAPI 3.1) via `@asteasolutions/zod-to-openapi` (`OpenApiGeneratorV31`). Every `registerPath` MUST carry a stable `operationId` (this becomes the generated client function name) and wrap its 200/201 body in an `okEnvelope(schema)` helper so `data` is a named sub-schema (mirrors FairShareEstate `spec.ts` `okEnvelope`).
- WP5 reads that JSON and emits `apps/web/src/services/generated/api-types.ts` (named types per component schema) and `api-client.ts` (one async function per `operationId`, returning the unwrapped `data` type). The generator is a port of FairShareEstate `scripts/openapi/generate-web-client.mjs`, re-pathed.
- The generated client imports `apiRequest` from `@/services/api` (WP4 owns `apps/web/src/services/api.ts`). Contract for that wrapper:

```ts
export async function apiRequest<T>(path: string, opts: {
  method: "GET"|"POST"|"PUT"|"DELETE"; body?: unknown;
  authRequired?: boolean; signal?: AbortSignal;
}): Promise<T>;   // throws on { ok:false }, returns data on { ok:true }
```

- Base URL: the wrapper prefixes `import.meta.env.VITE_API_BASE_URL ?? "http://localhost:4000"`.

This means WP4 can author `apps/web/src/services/api.ts` against this signature immediately, and WP5 only ever generates files into `services/generated/`.

### 2.4 The sample resource (so api and web agree on the demo route)

The one sample resource is `Workspace` (the brain's tenant root, ERD §4.1). Contract:
- `GET /workspaces/:id` -> `operationId: getWorkspace` -> `data: { id: string; name: string; createdAt: string }`.
- `GET /health` -> `operationId: getHealth` -> `data: { service: "cobrain-api"; status: "ok" }`.

The web placeholder page imports `getHealth()` to prove the generated client compiles and imports cleanly (a typecheck-clean import is the bar for WP4).

## 3. Work packages

---

### WP0: Root scaffold

- **Owner:** Orchestrator (foundational, everything depends on it).
- **Dependencies:** none.
- **Files to create:**
  - `package.json`, `turbo.json`, `tsconfig.base.json`, `eslint.config.mjs`, `.prettierrc.json`, `.gitignore`
  - Edit `README.md` (add "Local development" placeholder; WP1 fills it).
- **Reference files to mirror:**
  - `/home/thor/repos/crew-workforce/package.json` (workspaces array, turbo scripts, `packageManager`, `engines`, devDependencies: eslint, prettier, turbo, typescript, typescript-eslint).
  - `/home/thor/repos/crew-workforce/turbo.json` (tasks: `dev` persistent+no-cache, `build` dependsOn `^build`, `test`, `typecheck` dependsOn `^build`, `lint`).
- **Key notes:**
  - `workspaces`: `["apps/*", "packages/*"]`. `packageManager: "npm@11.11.0"`, `engines.node: ">=20"`.
  - Root scripts: `"dev": "turbo run dev"`, `"build": "turbo run build"`, `"typecheck": "turbo run typecheck"`, `"lint": "turbo run lint"`, `"dev:stack": "bash scripts/dev/start-local-stack.sh"`.
  - `tsconfig.base.json`: target ES2022, module ESNext, moduleResolution bundler, strict, esModuleInterop, skipLibCheck, resolveJsonModule.
  - eslint flat config using `@eslint/js` + `typescript-eslint` + `eslint-config-prettier`, ignoring `**/dist`, `**/generated`, `**/node_modules`, `.turbo`.
  - `.gitignore`: `node_modules`, `dist`, `.turbo`, `.env`, `.env.local`, `.env.*.local`, `.worktrees/`. Do NOT use a bare `.env*` glob: `.env.local.example` is committed (WP1) and must stay tracked. Also commit `apps/api/openapi/openapi.json` and `apps/web/src/services/generated/` so a clean clone builds offline; WP5 documents the regen command.
- **Acceptance:** `npm install` clean + lockfile; `npx turbo run lint`/`typecheck` succeed (no-op pre-children); valid JSON.
- **Parallelizability:** Must complete first. Not parallelizable.

---

### WP1: dev:stack + Docker

- **Owner:** Orchestrator (or a single dedicated subagent; do not split the shell work).
- **Dependencies:** WP0. Functional end-to-end run requires WP2+WP3+WP4 present, but the script/Dockerfile can be authored against known paths first.
- **Files to create:**
  - `scripts/dev/start-local-stack.sh`, `.env.local.example`, `Dockerfile`, `.dockerignore`
  - Edit `README.md` "Local development" section.
- **Reference (techniques only, do NOT port the 1256-line script):**
  - `/home/thor/repos/crew-workforce/agent-configuration-service/scripts/dev/start-local-stack.sh`. Distill:
    - `load_env_if_present()` (lines 9-29): the `.env.local` line-parser/exporter.
    - `kill_stale_stack()` (lines 200-209): `lsof -tiTCP:<port> -sTCP:LISTEN | xargs kill -9` for ports 4000, 5173, 5432, 6379, 8082.
    - `start_local_db()` (lines 211-251): `docker rm -f` + `docker run -d` + `pg_isready` wait. ADAPT image to `pgvector/pgvector:pg16`.
    - Redis block (lines 405-411): `docker run -d --rm redis:7-alpine -p 6379:6379`.
    - `start_infisical()` (lines 400-448) + `provision_infisical_identity()` (lines 253-398): the machine-identity flow (admin signup -> create project -> create identity -> attach -> enroll universal-auth -> create client-secret -> export + persist to `.env.local`), `--add-host=host.docker.internal:host-gateway`, `/api/status` wait loop, `_jv` python json-extract helper.
    - Tail `wait`/cleanup: ADD a `trap cleanup EXIT INT TERM` that `docker rm -f` the three containers and `kill` the api/web PIDs.
  - `/home/thor/repos/crew-workforce/agent-configuration-service/Dockerfile` (the 3-stage `deps`/`builder`/`runner` shape, openssl/ca-certs, isolated prisma CLI, boot-time migrate). SIMPLIFY for a plain Node Fastify service.
- **Key notes:**
  - Clean minimal rewrite, ~250-350 lines, always-on (no `START_*=false` gates). Sequence:
    1. `load_env_if_present .env.local`
    2. `kill_stale_stack` on the five ports
    3. `start_postgres` (`pgvector/pgvector:pg16`, container `cobrain-postgres`, `-p 5432:5432`, `POSTGRES_PASSWORD=postgres`, `POSTGRES_DB=cobrain_dev`), wait `pg_isready`
    4. `start_redis` (`cobrain-redis`, `-p 6379:6379`)
    5. `start_infisical` (`cobrain-infisical`, `-p 8082:8080`, `--add-host`), wait `/api/status`, then `provision_infisical_identity` writing `INFISICAL_*` back to `.env.local`
    6. `export DATABASE_URL=postgresql://postgres:postgres@127.0.0.1:5432/cobrain_dev`
    7. `npm run db:migrate -w @connectai/database && npm run db:seed -w @connectai/database`
    8. `npm run dev -w @connectai/api &` (PORT 4000), wait on `curl :4000/health`
    9. `npm run dev -w @connectai/web &` (Vite :5173), wait on `curl :5173`
    10. print summary; trap cleanup; `wait`
  - `pgvector/pgvector:pg16` is mandatory (vanilla postgres lacks `vector`; WP2 migration will fail). State loudly in the script header.
  - `.env.local.example` keys: `DATABASE_URL`, `REDIS_URL=redis://127.0.0.1:6379`, `INFISICAL_SITE_URL=http://localhost:8082`, `INFISICAL_CLIENT_ID=`, `INFISICAL_CLIENT_SECRET=`, `INFISICAL_PROJECT_ID=`, `INFISICAL_ENVIRONMENT=dev`, `ENCRYPTION_SECRET=0000...0001` (64-hex AES-256-GCM dev fallback, mirroring crew line 43), `API_PORT=4000`, `WEB_PORT=5173`, `VITE_API_BASE_URL=http://localhost:4000`.
  - Dockerfile builds ONLY `apps/api`. 3 stages: `deps` (`npm ci` at root with workspace package.jsons), `builder` (copy `packages/database` + `apps/api`, `npx prisma generate`, `npm run build -w @connectai/api`), `runner` (copy dist + prisma schema/migrations + isolated prisma CLI, CMD runs `prisma migrate deploy` then `node dist/index.js`). Web Dockerfile optional (note only).
  - `.dockerignore`: `node_modules`, `**/node_modules`, `**/dist`, `.git`, `.env.local`, `apps/web`, `planning`, `pitch`, `.turbo`.
- **Acceptance:** `npm run dev:stack` boots all three containers healthy; `pg_isready` ok; Infisical provisioning writes creds + is idempotent on re-run; after WP2-4, migrates + serves `:4000/health` + `:5173`; Ctrl+C trap cleans up; `docker build -f Dockerfile -t cobrain-api .` succeeds.
- **Parallelizability:** Authoring parallel with WP2-4; end-to-end smoke after.

---

### WP2: packages/database brain schema (TASK-4)

- **Owner:** Delegable subagent (self-contained; the data model is fully specified).
- **Dependencies:** WP0. Must finish BEFORE WP3 and the dev:stack migrate step.
- **Files to create:**
  - `packages/database/{package.json,prisma.config.ts,tsconfig.json}`
  - `packages/database/prisma/{schema.prisma,seed.ts}`
  - `packages/database/prisma/migrations/00000000000000_init/migration.sql`
  - `packages/database/src/index.ts`
- **Reference:**
  - `/home/thor/repos/crew-workforce/packages/database/package.json` (schema-only package shape, `db:*` scripts).
  - `/home/thor/repos/crew-workforce/packages/database/prisma.config.ts` (`defineConfig` with `schema`, `migrations.path`, `datasource.url`).
  - `/home/thor/repos/crew-workforce/packages/database/prisma/schema.prisma` lines 1-9 (generator+datasource block). connectai pins generated client output to `../src/generated/prisma` and re-exports from `src/index.ts`.
  - **Authoritative model:** `/home/thor/repos/cobrain-os/planning/ERD.md` §4.1-4.17 + §2 (privacy posture). `/home/thor/repos/cobrain-os/planning/specs/company-brain-queryable-mvp/engineering.md` ADR-1..ADR-8, TR-1..TR-9, SR-9.
- **Key notes:**
  - **Tables (all carry `workspaceId`):** `Workspace`(4.1), `User`(4.2), `ConnectorType`(4.3), `Connection`(4.4), `ConnectionSession`(4.5), `Episode`(4.6), `EpisodeRaw`(4.7, TTL `ttlExpiresAt`/`synthesizedAt`), `Chunk`(4.8), `Embedding`(4.9, the vector), `DerivedEntity`(4.10), `BrainFact`(4.11), `ProceduralRecord`(4.12), `Summary`(4.13), `Insight`(4.14), `ProposedAction`(4.15), `ActionLedgerEntry`(4.16, `prevHash`/`integrityHash`), `LearningSignal`(4.17), plus a minimal `EntityEdge` (workspaceId, fromEntityId, toEntityId, kind, createdAt) for multi-hop traversal (ADR-2).
  - **Bi-temporal facts (ADR-3, TR-3):** `BrainFact` carries `validFrom`, `validTo?`, `ingestedAt`, `expiredAt?`, `supersedesId?` (self-FK), `episodeId?`, and `status` enum `{PROPOSED,APPROVED,REJECTED}` `@default(APPROVED)`. Same defaulted `status` on `DerivedEntity` and `ProceduralRecord`. `ProceduralRecord` adds `isCurrent Boolean` (TR-7). Self-FK named relations (e.g. `@relation("FactSupersession")`).
  - **pgvector + HNSW (load-bearing):** declare `Embedding.vector` as `Unsupported("vector(1536)")`; generator `previewFeatures = ["postgresqlExtensions"]` + datasource `extensions = [vector]` so migrate emits `CREATE EXTENSION vector` + the `vector(1536)` column. Prisma will NOT emit HNSW: generate via `prisma migrate dev --create-only`, then HAND-EDIT `migration.sql` to append `CREATE INDEX embedding_vector_hnsw ON "Embedding" USING hnsw ("vector" vector_cosine_ops);` + a btree `("workspaceId")` index + a GIN full-text index `chunk_derivedtext_fts ON "Chunk" USING gin (to_tsvector('english', "derivedText"))` (ADR-6). Commit the edited SQL; `migrate deploy` replays it verbatim. Comment the manual lines loudly.
  - **Action ledger (SR-9):** append-only at app layer (no `updatedAt`), `prevHash String?`, `integrityHash String`. No DB trigger at MVP.
  - **Privacy (§2):** do NOT model raw provider bodies as durable columns; `EpisodeRaw` is TTL-bounded ephemeral.
  - `prisma.config.ts`: schema `prisma/schema.prisma`, migrations `prisma/migrations`, datasource url `process.env['DATABASE_URL']`, seed via tsx.
  - `package.json` name `@connectai/database`; scripts `db:generate`/`db:migrate` (`prisma migrate deploy`)/`db:migrate:dev`/`db:seed` (`tsx prisma/seed.ts`). Deps: `prisma`, `@prisma/client`, `tsx`, `typescript`, `@types/node`.
  - `seed.ts`: one `Workspace`, one `User`(OWNER), launch `ConnectorType` rows (`gmail` API, `google_calendar` API). Idempotent upserts.
  - `src/index.ts`: `export * from './generated/prisma'` + a singleton `prisma`.
- **Acceptance:** `prisma migrate deploy` clean on `pgvector/pgvector:pg16`; `vector` extension present; `Embedding.vector` is `vector(1536)` + hnsw index; `prisma validate` passes; `db:generate` + `db:seed` succeed; all ERD §4.1-4.17 tables present with bi-temporal columns.
- **Parallelizability:** Runs first after WP0; independent of WP3/WP4 source.

---

### WP3: apps/api Fastify typed router

- **Owner:** Delegable subagent.
- **Dependencies:** WP0; WP2 (imports `@connectai/database` for the `getWorkspace` route). §2 contract frozen.
- **Files to create:** all under `apps/api/` per the tree.
- **Reference (port the pattern, swap the runtime):**
  - `/home/thor/repos/FairShareEstate/functions/src/transport/rest/types.ts` -> port VERBATIM to `apps/api/src/transport/types.ts`. Trim `RouteOptions` (drop `termsRequired/requirePro/mfaRequired`; keep `authRequired`, `streaming`, `rateLimit`).
  - `.../rest/result.ts` -> `apps/api/src/transport/result.ts` (`appErr`).
  - `.../rest/context.ts` -> `apps/api/src/transport/context.ts` (trim to `requestId`, `actor`, `now`).
  - `/home/thor/repos/FairShareEstate/functions/src/application/result.ts` -> `apps/api/src/application/result.ts` (`AppResult/ok/err/AppError`).
  - `/home/thor/repos/FairShareEstate/functions/src/constants.ts` lines 1-100 -> `apps/api/src/constants.ts` (trimmed).
  - `/home/thor/repos/FairShareEstate/functions/src/routes/me.ts` + `.../rest/me-controller.ts` -> the `createXRoutes(service): ControllerDefinition` + `createXController(service)` shape; connectai's `routes/workspaces.ts` + `controllers/workspace-controller.ts` mirror this for one GET resource.
  - `.../rest/router.ts` -> REPLACED by `apps/api/src/transport/fastify-adapter.ts`.
  - `/home/thor/repos/FairShareEstate/functions/src/openapi/spec.ts` (registry setup + `okEnvelope` + `registerPath`) + `functions/src/openapi/generate.ts` -> `apps/api/src/openapi/{registry,generate}.ts`.
- **Key decisions:**
  - **Fastify+zod: thin adapter, NOT `fastify-type-provider-zod`.** `registerControllers(fastify, definitions)` maps each `RouteEntry` to `fastify.route({ method, url: basePath+path, handler })`. In a handler wrapper: parse `params`/`query`/`body` with the route's zod schemas (per `router.ts` lines 156-176), build the typed `ApiRequest`, call the handler, map `ApiResponse` -> `reply.code(statusHint ?? 200|201).send(body)`. Catch `ZodError` -> 400 `validation_failed`. Single source of typing truth = the `defineRoute` schemas. Add `@fastify/cors`.
  - **OpenAPI emit: `@asteasolutions/zod-to-openapi` `OpenApiGeneratorV31`** (same zod objects drive validation + spec; stable `operationId`s; `okEnvelope` wrapper). NOT `@fastify/swagger`.
  - Author each route's zod schemas ONCE (shared module imported by both routes and registry) to avoid spec drift.
  - `src/index.ts`: build Fastify, register `@fastify/cors`, `registerControllers(app, [createHealthRoutes(), createWorkspaceRoutes(db)])`, listen `process.env.API_PORT ?? 4000` host `0.0.0.0`.
  - `package.json` name `@connectai/api`, `type: module`; deps `fastify`, `@fastify/cors`, `zod`, `@asteasolutions/zod-to-openapi`, `@connectai/database: "*"`; devDeps `tsx`, `typescript`, `@types/node`; scripts `dev` (`tsx watch src/index.ts`), `build` (`tsc`), `openapi:generate` (`tsx src/openapi/generate.ts`), `typecheck`.
- **Acceptance:** `/health` -> `{ok:true,data:{service:"cobrain-api",status:"ok"}}`; `/workspaces/<seeded-id>` returns the workspace; unknown id -> 404 `not_found`; malformed -> 400 `validation_failed`+details; `openapi:generate` writes valid 3.1 spec with `getHealth`/`getWorkspace` + `okEnvelope`; typecheck passes.
- **Parallelizability:** Parallel with WP4 once WP2 done. Hand-off = `openapi.json`.

---

### WP4: apps/web Vite + React substrate

- **Owner:** Delegable subagent.
- **Dependencies:** WP0. Independent of WP3 source (`services/api.ts` authored against §2.3; `services/generated/` filled by WP5). Finish before WP5 wiring.
- **Files to create:** all under `apps/web/` per the tree.
- **Reference:**
  - `/home/thor/repos/crew-workforce/agent-configuration-service/src/theme/tokens.ts` -> port the `palette` object to `apps/web/src/theme/tokens.ts` (inline concrete hex/rgba; drop the raw JSON import).
  - `.../src/theme/index.ts` -> MUI `createTheme` derivation -> `apps/web/src/theme/index.ts`.
  - `.../postcss.config.mjs` -> Tailwind v4 wiring; for Vite prefer `@tailwindcss/vite`. Mirror the `@theme {}` palette block in `src/index.css`.
  - `/home/thor/repos/FairShareEstate/scripts/openapi/generate-web-client.mjs` lines 197-208 (the `import { apiRequest } from "@/services/api"` contract) -> shape `apps/web/src/services/api.ts`.
- **Key notes:**
  - Stack: Vite 6 + `@vitejs/plugin-react`, React 19, `react-router-dom` v7, `@mui/material` + `@emotion/react` + `@emotion/styled`, `tailwindcss@4` + `@tailwindcss/vite`.
  - `vite.config.ts`: `react()`, `tailwindcss()`, alias `@` -> `/src`, `server.port: 5173`.
  - `src/index.css`: `@import "tailwindcss";` then an `@theme { --color-... }` block mirroring the palette.
  - `main.tsx`: `<ThemeProvider><CssBaseline/><RouterProvider/></ThemeProvider>`. Import `index.css` (Tailwind) FIRST, then ThemeProvider (cascade order).
  - `App.tsx`/router: route `/` -> `HomePage`, which renders MUI `<Container>`/`<Typography>` + a Tailwind utility class, and imports from `@/services/generated/api-client`.
  - To keep WP4 buildable BEFORE WP5: ship stub `services/generated/{api-client,api-types}.ts` (export `{}` / empty types, commented "regenerated by WP5"). WP5 overwrites.
  - `components/ui/` holds only `.gitkeep`.
  - `services/api.ts`: implements `apiRequest<T>` per §2.3 (fetch `${VITE_API_BASE_URL}${path}`, parse envelope, throw `ApiError` on `ok:false`, return `data`).
  - `package.json` name `@connectai/web`; scripts `dev` (`vite --port 5173`), `build` (`tsc -b && vite build`), `preview`, `typecheck`.
- **Acceptance:** `build` produces `dist` with no type errors; dev `:5173` renders placeholder with lifted MUI palette + a Tailwind utility; `@/` alias + `@/services/generated/api-client` import typecheck; typecheck passes.
- **Parallelizability:** Parallel with WP3. Hand-off TO WP5 = `services/api.ts` + `generated/` target.

---

### WP5: OpenAPI client generation + wiring

- **Owner:** Delegable subagent (small, mechanical).
- **Dependencies:** WP3 (`openapi.json`) AND WP4 (`services/api.ts` + `generated/` target). After both.
- **Files to create:**
  - `scripts/openapi/generate-web-client.mjs`
  - Root scripts: `"openapi:client": "node scripts/openapi/generate-web-client.mjs"` and `"openapi": "npm run openapi:generate -w @connectai/api && npm run openapi:client"`.
  - Overwrites: `apps/web/src/services/generated/{api-types,api-client}.ts`.
- **Reference:** `/home/thor/repos/FairShareEstate/scripts/openapi/generate-web-client.mjs` -> port nearly verbatim. Re-path: spec `apps/api/openapi/openapi.json`, types `apps/web/src/services/generated/api-types.ts`, client `apps/web/src/services/generated/api-client.ts`. Keep `schemaToTs`, the `okEnvelope` `data` unwrap, `operationId`-named functions, the `import { apiRequest } from "@/services/api"` header.
- **Key decision:** port FairShareEstate's bespoke `.mjs` generator (emits the typed-fetch-wrapper shape pairing with the envelope + `apiRequest`; unwraps `data`; names by `operationId`), NOT `openapi-typescript`. Boundary is the committed `openapi.json` so a later swap is isolated.
- **Acceptance:** `npm run openapi` regenerates both files; `api-client.ts` exports `getHealth()`/`getWorkspace(params)`; `api-types.ts` exports component schemas; web typecheck passes with the real client; `getHealth` returns the unwrapped `data` shape.
- **Parallelizability:** Sequential after WP3+WP4.

---

### WP6: TypeScript / convention review

- **Owner:** Orchestrator (or a review subagent).
- **Dependencies:** WP0-WP5 complete.
- **Notes:** run the whole-repo acceptance suite (§6); verify `@connectai/*` naming, ERD §2 privacy compliance in `schema.prisma` (no durable raw bodies), `defineRoute` vs `registerPath` schema agreement, and no em dashes in prose.
- **Acceptance:** §6 checks pass; lint/typecheck green across all workspaces.

## 4. Orchestration sequence

```
Stage 0 (orchestrator, serial):      WP0 root scaffold -> npm install (lockfile)

Stage 1 (parallel-capable authoring): WP1 dev:stack + Docker  (authoring; smoke deferred)
                                       WP2 packages/database   (must COMPLETE before Stage 2)

Stage 2 (parallel):                  WP3 apps/api   ||   WP4 apps/web
   WP3 depends on WP2. Hand-offs: WP3 -> openapi.json ; WP4 -> api.ts + generated/ stub

Stage 3 (serial):                    WP5 openapi client generation

Stage 4 (serial, integration):       dev:stack end-to-end smoke (WP1 finalized) + WP6 review
```

Hand-off artifacts:
- WP0 -> all: root `package.json`, `tsconfig.base.json`, `package-lock.json`.
- WP2 -> WP3 + dev:stack: `@connectai/database` client + applied migration (vector ext + 1536 + HNSW).
- WP3 -> WP5: `apps/api/openapi/openapi.json`.
- WP4 -> WP5: `apps/web/src/services/api.ts` + the `generated/` target dir.
- WP5 -> WP4 build: real `generated/{api-client,api-types}.ts`.

## 5. Decisions and open risks

**Decisions (baked into the WPs):**
- Fastify+zod: thin `fastify-adapter.ts` (NOT `fastify-type-provider-zod`). Single typing truth = `defineRoute` schemas.
- OpenAPI emit: `@asteasolutions/zod-to-openapi` `OpenApiGeneratorV31` (NOT `@fastify/swagger`).
- pgvector: `previewFeatures = ["postgresqlExtensions"]` + datasource `extensions = [vector]`; `Embedding.vector` is `Unsupported("vector(1536)")`. HNSW + GIN indexes hand-appended to the generated `migration.sql`; `migrate deploy` replays verbatim.
- Postgres image: `pgvector/pgvector:pg16`.
- Web client generator: port FairShareEstate's bespoke `.mjs` (NOT `openapi-typescript`).
- Generated artifacts committed (`openapi.json` + `services/generated/*`); regen via `npm run openapi`.

**Risks / parallel-builder tripwires:**
- Schema drift between `defineRoute` and `registerPath`: author each route's zod schemas ONCE, imported into both.
- HNSW surviving regeneration: a full `prisma migrate dev` may drop the hand-edited index. Comment loudly; document the `--create-only`-then-hand-edit workflow.
- `Unsupported("vector")` columns are not readable/writable via the typed client; embedding I/O needs `$queryRaw`. Fine for the scaffold (no embedding writes yet); WP2 must NOT expose `vector` as a typed field.
- Infisical provisioning flakiness (depends on the `latest` image API shape): keep crew's soft-fail (warn, continue); the `ENCRYPTION_SECRET` dev fallback means the app still boots without Infisical for the smoke.
- Tailwind v4 + MUI cascade order: import `index.css` (Tailwind) before `ThemeProvider`.
- `apps/web` build before WP5: WP4 ships stub `generated/` files or its build breaks (sequencing handled in §4).
- npm workspace protocol: use `"*"` for intra-repo deps (`@connectai/database: "*"`).

## 6. Acceptance criteria (whole repo)

Run from `/home/thor/repos/cobrain-os` after all WPs:
1. `rm -rf node_modules **/node_modules && npm install` clean, regenerates lockfile, links `@connectai/*`.
2. `npm run dev:stack` boots Postgres(`:5432`, pgvector) + Redis(`:6379`) + Infisical(`:8082`), provisions Infisical creds into `.env.local`, runs `prisma migrate deploy` + `db:seed`, serves api `:4000` + web `:5173`; prints all endpoints; Ctrl+C cleans up.
3. Migration: `SELECT extname FROM pg_extension WHERE extname='vector';` -> `vector`; `\d "Embedding"` shows `vector(1536)` + hnsw index; all ERD §4.1-4.17 tables present; `BrainFact` has the bi-temporal columns + defaulted `status`.
4. API: `curl :4000/health` -> `{"ok":true,"data":{"service":"cobrain-api","status":"ok"}}`; `openapi:generate` writes valid 3.1 `openapi.json` with `getHealth`/`getWorkspace`.
5. Client: `npm run openapi` regenerates `api-types.ts` + `api-client.ts`; web imports them; types are unwrapped `data` shapes.
6. Web: `npm run build -w @connectai/web` succeeds; dev renders placeholder with lifted MUI palette + a Tailwind utility; generated client import resolves.
7. `npx turbo run typecheck` and `npx turbo run lint` pass across all workspaces.
8. `docker build -f Dockerfile -t cobrain-api .` builds the api image.
9. Convention: no em dashes in README/comments; no raw provider bodies modeled durably in `schema.prisma`.

## Critical files for implementation

- `/home/thor/repos/FairShareEstate/functions/src/transport/rest/types.ts` (typed-router pattern to port verbatim into `apps/api/src/transport/types.ts`)
- `/home/thor/repos/FairShareEstate/functions/src/transport/rest/router.ts` (validation/response-mapping logic to re-home into the Fastify adapter)
- `/home/thor/repos/FairShareEstate/functions/src/openapi/spec.ts` (`@asteasolutions/zod-to-openapi` registry + `okEnvelope` + `registerPath`) and `/home/thor/repos/FairShareEstate/scripts/openapi/generate-web-client.mjs` (web client generator to re-path)
- `/home/thor/repos/cobrain-os/planning/ERD.md` (§4.1-4.17, authoritative brain schema for WP2) and `/home/thor/repos/cobrain-os/planning/specs/company-brain-queryable-mvp/engineering.md` (ADR-2/3/6, TR-3, SR-9)
- `/home/thor/repos/crew-workforce/agent-configuration-service/scripts/dev/start-local-stack.sh` (dev:stack techniques) and `/home/thor/repos/crew-workforce/packages/database/prisma.config.ts` (Prisma workspace packaging)
