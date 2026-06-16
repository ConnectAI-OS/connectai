# Build context: repo root.
#
# Builds ONE merged image for BOTH self-host backend roles (CON-194):
#   - api    (the Fastify service, apps/api)
#   - worker (the pg-boss ingestion loop, apps/loop-svc)
# selected at runtime by app-entrypoint.sh (arg/$CONNECTAI_ROLE, default api).
# apps/web is excluded via .dockerignore (it ships as a static SPA).
#
# Why merge: api and loop-svc have nearly identical dependency closures (both pull
# connections, connectors-core, database, inference, license, result, tool-bus;
# loop-svc additionally compiles the api INGEST services that the api already
# ships). The old Dockerfile.loop-svc was a single-stage `COPY . .` +
# `npm ci --include=dev` that never pruned (3.59 GB on disk vs the api's 1.34 GB).
# One pruned ~1.3 GB image pulled once now serves both roles. See SELF_HOSTING.md.
#
# Three stages:
#   deps    -> `npm ci` at the repo root with every workspace package.json the two
#              apps transitively need, so the lockfile-deterministic symlink tree
#              (incl. @connectai/*) is built up front. (Manifests only: keeps this
#              npm ci layer cache-stable.)
#   builder -> copy ALL workspace package sources + apps/api + apps/loop-svc source,
#              `prisma generate` the @connectai/database client (its src/generated
#              dir is gitignored), then build BOTH `@connectai/api` and
#              `@connectai/loop-svc` (tsc -> their dist dirs).
#   runner  -> copy the built dists + ALL @connectai/* workspace packages (their TS
#              source is consumed at runtime via tsx) + an isolated prisma CLI +
#              the role-dispatch entrypoint.
#
# Both apps boot through tsx (the api's/loop-svc's own dependency), NOT plain node:
# apps/* import @connectai/database, which ships TypeScript source (package exports
# "./src/index.ts") that node cannot resolve/execute. tsx transpiles that TS on the
# fly. This is an MVP local-dev scaffold: tsx + typescript are intentionally in the
# runtime image. See the POST-MVP FOLLOW-UPS block near the bottom for how to drop
# them.
#
# A web image is intentionally NOT built here: apps/web is a Vite SPA, shipped as
# static assets behind a CDN/static host, not a long-running Node service.

FROM node:22-slim AS base
# openssl is required by the Prisma query engine; ca-certificates for TLS.
RUN apt-get update \
  && apt-get install -y --no-install-recommends openssl ca-certificates \
  && update-ca-certificates \
  && rm -rf /var/lib/apt/lists/*

# ---------------------------------------------------------------------------
# deps: root workspace install (manifests only, so this layer is cache-stable)
# ---------------------------------------------------------------------------
FROM base AS deps
WORKDIR /repo

COPY package.json package-lock.json turbo.json ./
# Every workspace package the two apps transitively depend on needs its
# package.json present so `npm ci` materialises the lockfile @connectai/* symlink
# tree (and installs each app's own deps, e.g. loop-svc's pg-boss).
COPY packages/connections/package.json packages/connections/
COPY packages/connectors-core/package.json packages/connectors-core/
COPY packages/database/package.json packages/database/
COPY packages/inference/package.json packages/inference/
COPY packages/license/package.json packages/license/
COPY packages/result/package.json packages/result/
COPY packages/tool-bus/package.json packages/tool-bus/
COPY packages/vault/package.json packages/vault/
COPY apps/api/package.json apps/api/
COPY apps/loop-svc/package.json apps/loop-svc/

RUN npm ci

# ---------------------------------------------------------------------------
# builder: source + prisma generate + tsc build (both apps)
# ---------------------------------------------------------------------------
FROM base AS builder
WORKDIR /repo

# Bring the whole installed tree forward. npm does NOT hoist everything to the
# root node_modules (zod and @asteasolutions/zod-to-openapi land in
# apps/api/node_modules), so the per-workspace node_modules must come along too.
COPY --from=deps /repo/node_modules ./node_modules
COPY --from=deps /repo/apps/api/node_modules ./apps/api/node_modules
COPY package.json package-lock.json turbo.json tsconfig.base.json ./

# All workspace package sources. Both apps import @connectai/{connections,
# connectors-core,database,inference,license,result,tool-bus}; the api also
# imports vault; tsc must resolve every one. (.dockerignore strips
# **/node_modules and **/dist from the context, so this brings source only.)
COPY packages packages
# apps/api: full source + tsconfig + openapi. apps/api/src is ALSO consumed by the
# loop-svc build (its tsconfig includes ../api/src/application/services/ingest/**).
COPY apps/api/package.json apps/api/package.json
COPY apps/api/tsconfig.json apps/api/tsconfig.json
COPY apps/api/src apps/api/src
COPY apps/api/openapi apps/api/openapi
# apps/loop-svc: the worker source + its tsconfig.
COPY apps/loop-svc apps/loop-svc

# Generate the Prisma client into packages/database/src/generated (gitignored).
RUN npm run db:generate -w @connectai/database

# Compile BOTH apps. api -> apps/api/dist; loop-svc -> apps/loop-svc/dist
# (dist/loop-svc/src + dist/api/src). Distinct output dirs, no conflict.
RUN npm run build -w @connectai/api \
  && npm run build -w @connectai/loop-svc

# ---------------------------------------------------------------------------
# runner: production image (one image, two roles)
# ---------------------------------------------------------------------------
FROM base AS runner
WORKDIR /app
ENV NODE_ENV=production
ENV API_PORT=4000
ENV LOOP_SVC_HEALTH_PORT=4100

# CON-52 / CON-34 key custody: the COMMERCIAL release bakes the pinned issuer
# PUBLIC-key trust bundle here, which arms license enforcement (isLicenseEnforcementArmed).
# This image is BOTH enforcement points (the api request path AND the loop-svc
# brain-mutating jobs), so a single baked bundle arms both roles. The build passes
# --build-arg COBRAIN_LICENSE_TRUST_BUNDLE='{"prod-2026":"<pubkey>"}' (public keys only;
# the signing private key never leaves the offline issuer). The OSS / eval build omits
# the arg, so the default empty value keeps the layer DORMANT (fail-closed: no trusted
# key -> behaves UNLICENSED, never silently ACTIVE; a runtime COBRAIN_LICENSE_TRUST_BUNDLE
# env still overrides this baked default for rotation).
ARG COBRAIN_LICENSE_TRUST_BUNDLE=""
ENV COBRAIN_LICENSE_TRUST_BUNDLE=$COBRAIN_LICENSE_TRUST_BUNDLE

RUN groupadd --system --gid 1001 nodejs && useradd --system --uid 1001 connectai

# Root manifest + node_modules (fastify, pg-boss, tsx, prisma CLI, @prisma/client,
# and the @connectai/database workspace symlink all live here). zod +
# @asteasolutions/zod-to-openapi are NOT hoisted, so apps/api/node_modules comes
# too (required by the api role; harmless for the worker role). Both apps' dist
# holds their own tsc output, but they boot through tsx (see header) because their
# @connectai/database import is TS source.
COPY --from=builder --chown=connectai:nodejs /repo/node_modules ./node_modules
COPY --from=builder --chown=connectai:nodejs /repo/apps/api/node_modules ./apps/api/node_modules
COPY --from=builder --chown=connectai:nodejs /repo/package.json ./package.json
COPY --from=builder --chown=connectai:nodejs /repo/apps/api/package.json ./apps/api/package.json
COPY --from=builder --chown=connectai:nodejs /repo/apps/api/dist ./apps/api/dist
COPY --from=builder --chown=connectai:nodejs /repo/apps/loop-svc/package.json ./apps/loop-svc/package.json
COPY --from=builder --chown=connectai:nodejs /repo/apps/loop-svc/dist ./apps/loop-svc/dist

# All @connectai/* workspace packages: each ships TypeScript source the apps import
# at runtime (booted via tsx). This carries @connectai/database's generated Prisma
# client (emitted into packages/database/src/generated by the builder) plus its
# prisma schema/migrations/config for the api role's boot-time `migrate deploy`.
# The root node_modules copied above holds the @connectai/* symlinks that resolve
# into this tree.
COPY --from=builder --chown=connectai:nodejs /repo/packages ./packages

# Role-dispatch entrypoint (api | worker). See the script header for the contract.
COPY --chown=connectai:nodejs deploy/selfhost/app-entrypoint.sh /app/app-entrypoint.sh
RUN chmod +x /app/app-entrypoint.sh

USER connectai
# api role listens on 4000; worker role exposes a /healthz on 4100.
EXPOSE 4000 4100

# ---------------------------------------------------------------------------
# POST-MVP FOLLOW-UPS (deferred hardening, NOT implemented here)
# ---------------------------------------------------------------------------
# This image is an MVP local-dev scaffold. The following are intentionally left
# for later; document-only, do not action in this PR:
#
#   dk-0 (full): give @connectai/database a real build step (emit JS + .d.ts to
#     packages/database/dist and point its package.json exports/main/types at
#     dist). Then the apps import compiled JS, can boot as
#     `node apps/<app>/dist/.../index.js`, and tsx + typescript can be dropped
#     from the runtime image entirely.
#   dk-1: ADDRESSED. The api role runs `db:migrate:locked`, which wraps the WHOLE
#     db:migrate sequence (migrate deploy + the three manual `prisma db execute`
#     SQL files) in ONE session-level Postgres advisory lock, so concurrent api
#     replicas serialise the entire migration step rather than racing the
#     unprotected manual CREATE INDEX / VIEW / RLS statements. The WORKER role
#     does NOT migrate (the api owns migrate-on-boot), so it never races.
#   dk-2: after dk-0, switch the deps stage to `npm ci --omit=dev` for a
#     production-only runtime tree. Today devDeps (tsx, typescript) are
#     intentionally present because boot goes through tsx.
# ---------------------------------------------------------------------------

# Default role: api. The api role (optionally) hard-resets the DB, applies
# migrations under an advisory lock, seeds the ConnectorType CATALOG (reference
# data the OAuth connect callback resolves the brain Connection by; without it a
# fresh prod DB silently creates no brain Connection and the source never syncs),
# then starts the api. db:reset:hard is a NO-OP unless COBRAIN_DB_HARD_RESET_TOKEN
# is set (and wipes EXACTLY ONCE per token value). The compose worker service
# overrides this with `command: ["/app/app-entrypoint.sh", "worker"]`.
CMD ["/app/app-entrypoint.sh", "api"]
