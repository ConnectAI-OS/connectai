# Build context: repo root.
#
# Builds ONLY apps/api (the Fastify service). apps/web is excluded via
# .dockerignore. Three stages:
#
#   deps    -> `npm ci` at the repo root with every workspace package.json,
#              so the lockfile-deterministic symlink tree (incl. @connectai/*)
#              is built up front.
#   builder -> copy ALL workspace package sources + apps/api source, `prisma
#              generate` the @connectai/database client (its src/generated dir is
#              gitignored), then `npm run build -w @connectai/api` (tsc -> dist).
#   runner  -> copy the built dist + ALL @connectai/* workspace packages (their
#              TS source is consumed at runtime via tsx) + an isolated prisma
#              CLI; on boot run `prisma migrate deploy` then start the api.
#
# apps/api transitively depends on every package under packages/ except the
# connector-factory / connector-sdk scaffolds: connections, connectors-core,
# database, inference, result, tool-bus, vault. Each ships TypeScript source via
# its "./src/index.ts" export, so all of them must be present at BUILD time (tsc
# resolution) AND at RUN time (the api boots through tsx, which transpiles that
# TS source on the fly). Copying the whole packages/ tree keeps this robust as
# the dependency graph grows.
#
# Note: apps/api IS tsc-built to apps/api/dist, but the entry is NOT executed by
# plain `node`. apps/api imports @connectai/database, which ships TypeScript
# source (package exports "./src/index.ts") rather than compiled JS. Node cannot
# resolve/execute that .ts dependency, so the api boots through tsx (the api's
# own dependency), which transpiles the @connectai/database TS on the fly. This is
# an MVP local-dev scaffold: tsx + typescript are intentionally in the runtime
# image. See the POST-MVP FOLLOW-UPS block above the CMD for how to drop them.
#
# A web image is intentionally NOT built here: apps/web is a Vite SPA, shipped
# as static assets behind a CDN/static host, not a long-running Node service.

FROM node:22-slim AS base
# openssl is required by the Prisma query engine; ca-certificates for TLS.
RUN apt-get update \
  && apt-get install -y --no-install-recommends openssl ca-certificates \
  && update-ca-certificates \
  && rm -rf /var/lib/apt/lists/*

# ---------------------------------------------------------------------------
# deps: root workspace install
# ---------------------------------------------------------------------------
FROM base AS deps
WORKDIR /repo

COPY package.json package-lock.json turbo.json ./
# Every workspace package the api transitively depends on needs its package.json
# present so `npm ci` materialises the lockfile @connectai/* symlink tree. (Copying
# only the manifests here, not the source, keeps this npm ci layer cache-stable.)
COPY packages/connections/package.json packages/connections/
COPY packages/connectors-core/package.json packages/connectors-core/
COPY packages/database/package.json packages/database/
COPY packages/inference/package.json packages/inference/
COPY packages/result/package.json packages/result/
COPY packages/tool-bus/package.json packages/tool-bus/
COPY packages/vault/package.json packages/vault/
COPY apps/api/package.json apps/api/

RUN npm ci

# ---------------------------------------------------------------------------
# builder: source + prisma generate + tsc build
# ---------------------------------------------------------------------------
FROM base AS builder
WORKDIR /repo

# Bring the whole installed tree forward. npm does NOT hoist everything to the
# root node_modules (zod and @asteasolutions/zod-to-openapi land in
# apps/api/node_modules), so the per-workspace node_modules must come along too.
COPY --from=deps /repo/node_modules ./node_modules
COPY --from=deps /repo/apps/api/node_modules ./apps/api/node_modules
COPY package.json package-lock.json turbo.json tsconfig.base.json ./

# All workspace package sources. The api imports @connectai/{connections,
# connectors-core,database,inference,result,tool-bus,vault}; tsc must resolve
# every one. (.dockerignore strips **/node_modules and **/dist from the context,
# so this brings source only.)
COPY packages packages
COPY apps/api/package.json apps/api/package.json
COPY apps/api/tsconfig.json apps/api/tsconfig.json
COPY apps/api/src apps/api/src
COPY apps/api/openapi apps/api/openapi

# Generate the Prisma client into packages/database/src/generated (gitignored).
RUN npm run db:generate -w @connectai/database

# Compile apps/api (tsc -> apps/api/dist).
RUN npm run build -w @connectai/api

# ---------------------------------------------------------------------------
# runner: production image
# ---------------------------------------------------------------------------
FROM base AS runner
WORKDIR /app
ENV NODE_ENV=production
ENV API_PORT=4000

# CON-52 / CON-34 key custody: the COMMERCIAL release bakes the pinned issuer
# PUBLIC-key trust bundle here, which arms license enforcement (isLicenseEnforcementArmed).
# The build passes --build-arg COBRAIN_LICENSE_TRUST_BUNDLE='{"prod-2026":"<pubkey>"}'
# (public keys only; the signing private key never leaves the offline issuer). The
# OSS / eval build omits the arg, so the default empty value keeps the layer DORMANT
# (fail-closed: no trusted key -> behaves UNLICENSED, never silently ACTIVE; a runtime
# COBRAIN_LICENSE_TRUST_BUNDLE env still overrides this baked default for rotation).
ARG COBRAIN_LICENSE_TRUST_BUNDLE=""
ENV COBRAIN_LICENSE_TRUST_BUNDLE=$COBRAIN_LICENSE_TRUST_BUNDLE

RUN groupadd --system --gid 1001 nodejs && useradd --system --uid 1001 connectai

# Root manifest + node_modules (fastify, tsx, prisma CLI, @prisma/client, and
# the @connectai/database workspace symlink all live here). zod +
# @asteasolutions/zod-to-openapi are NOT hoisted, so apps/api/node_modules
# comes too. apps/api/dist holds the api's own tsc output, but it is booted
# through tsx (see header) because its @connectai/database import is TS source.
COPY --from=builder --chown=connectai:nodejs /repo/node_modules ./node_modules
COPY --from=builder --chown=connectai:nodejs /repo/apps/api/node_modules ./apps/api/node_modules
COPY --from=builder --chown=connectai:nodejs /repo/package.json ./package.json
COPY --from=builder --chown=connectai:nodejs /repo/apps/api/package.json ./apps/api/package.json
COPY --from=builder --chown=connectai:nodejs /repo/apps/api/dist ./apps/api/dist

# All @connectai/* workspace packages: each ships TypeScript source the api
# imports at runtime (booted via tsx). This carries @connectai/database's
# generated Prisma client (emitted into packages/database/src/generated by the
# builder) plus its prisma schema/migrations/config for boot-time
# `migrate deploy`. The root node_modules copied above holds the @connectai/*
# symlinks that resolve into this tree.
COPY --from=builder --chown=connectai:nodejs /repo/packages ./packages

USER connectai
EXPOSE 4000

# ---------------------------------------------------------------------------
# POST-MVP FOLLOW-UPS (deferred hardening, NOT implemented here)
# ---------------------------------------------------------------------------
# This image is an MVP local-dev scaffold. The following are intentionally
# left for later; document-only, do not action in this PR:
#
#   dk-0 (full): give @connectai/database a real build step (emit JS + .d.ts to
#     packages/database/dist and point its package.json exports/main/types at
#     dist). Then apps/api imports compiled JS, the api can boot as
#     `node apps/api/dist/index.js`, and tsx + typescript can be dropped from
#     the runtime image entirely.
#   dk-1: ADDRESSED for the api by S2 TASK-17. The CMD now runs
#     `db:migrate:locked`, which wraps the WHOLE db:migrate sequence (migrate
#     deploy + the three manual `prisma db execute` SQL files) in ONE
#     session-level Postgres advisory lock, so concurrent api replicas serialize
#     the entire migration step (not just Prisma's own portion) rather than
#     racing on the unprotected manual CREATE INDEX / VIEW / RLS statements.
#     (loop-svc still does not migrate; the lock makes migrate-on-boot safe.)
#   dk-2: after dk-0, switch the deps stage to `npm ci --omit=dev` for a
#     production-only runtime tree. Today devDeps (tsx, typescript) are
#     intentionally present because boot goes through tsx.
# ---------------------------------------------------------------------------

# Boot: (optionally) hard-reset the DB, apply migrations under an advisory lock, seed the ConnectorType
# CATALOG (reference data the OAuth connect callback resolves the brain Connection by; without it a fresh
# prod DB silently creates no brain Connection and the source never syncs), then start the api.
# db:seed:catalog is idempotent (upserts) and pollution-free (no demo Workspace/User, unlike db:seed). We
# invoke the LOCAL tsx binary (node_modules/.bin/tsx), not `npx tsx`, so the boot step performs NO
# network/registry resolution. The api is booted via tsx (not plain node) because its @connectai/database
# import is TypeScript source (see header); apps/api/dist/index.js is the api's own tsc output.
#
# db:migrate:locked (the epic's single-runner) takes a Postgres advisory lock so concurrent api replicas
# do not race the migration. db:reset:hard is a NO-OP unless COBRAIN_DB_HARD_RESET_TOKEN is set to a
# non-empty value, and it wipes EXACTLY ONCE per token value (it records the token, so a stale env var
# never re-wipes). To intentionally wipe prod: set COBRAIN_DB_HARD_RESET_TOKEN to a new value and redeploy;
# the drop runs, then db:migrate:locked rebuilds and db:seed:catalog reseeds. Leave the var set afterward.
CMD ["sh", "-c", "npm run db:reset:hard -w @connectai/database && npm run db:migrate:locked -w @connectai/database && npm run db:seed:catalog -w @connectai/database && node_modules/.bin/tsx apps/api/dist/index.js"]
