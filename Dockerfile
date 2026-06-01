# Build context: repo root.
#
# Builds ONLY apps/api (the Fastify service). apps/web is excluded via
# .dockerignore. Three stages:
#
#   deps    -> `npm ci` at the repo root with every workspace package.json,
#              so the lockfile-deterministic symlink tree (incl. @cobrain/*)
#              is built up front.
#   builder -> copy packages/database + apps/api source, `prisma generate`
#              the @cobrain/database client (its src/generated dir is
#              gitignored), then `npm run build -w @cobrain/api` (tsc -> dist).
#   runner  -> copy the built dist + the @cobrain/database package (its source
#              re-exports the generated client) + an isolated prisma CLI; on
#              boot run `prisma migrate deploy` then start the api.
#
# Note: apps/api IS tsc-built to apps/api/dist, but the entry is NOT executed by
# plain `node`. apps/api imports @cobrain/database, which ships TypeScript
# source (package exports "./src/index.ts") rather than compiled JS. Node cannot
# resolve/execute that .ts dependency, so the api boots through tsx (the api's
# own dependency), which transpiles the @cobrain/database TS on the fly. This is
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
COPY packages/database/package.json packages/database/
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

COPY packages/database packages/database
COPY apps/api/package.json apps/api/package.json
COPY apps/api/tsconfig.json apps/api/tsconfig.json
COPY apps/api/src apps/api/src
COPY apps/api/openapi apps/api/openapi

# Generate the Prisma client into packages/database/src/generated (gitignored).
RUN npm run db:generate -w @cobrain/database

# Compile apps/api (tsc -> apps/api/dist).
RUN npm run build -w @cobrain/api

# ---------------------------------------------------------------------------
# runner: production image
# ---------------------------------------------------------------------------
FROM base AS runner
WORKDIR /app
ENV NODE_ENV=production
ENV API_PORT=4000

RUN groupadd --system --gid 1001 nodejs && useradd --system --uid 1001 cobrain

# Root manifest + node_modules (fastify, tsx, prisma CLI, @prisma/client, and
# the @cobrain/database workspace symlink all live here). zod +
# @asteasolutions/zod-to-openapi are NOT hoisted, so apps/api/node_modules
# comes too. apps/api/dist holds the api's own tsc output, but it is booted
# through tsx (see header) because its @cobrain/database import is TS source.
COPY --from=builder --chown=cobrain:nodejs /repo/node_modules ./node_modules
COPY --from=builder --chown=cobrain:nodejs /repo/apps/api/node_modules ./apps/api/node_modules
COPY --from=builder --chown=cobrain:nodejs /repo/package.json ./package.json
COPY --from=builder --chown=cobrain:nodejs /repo/apps/api/package.json ./apps/api/package.json
COPY --from=builder --chown=cobrain:nodejs /repo/apps/api/dist ./apps/api/dist

# @cobrain/database: the package source (re-exports the generated client) +
# the prisma schema/migrations/config for boot-time `migrate deploy`.
COPY --from=builder --chown=cobrain:nodejs /repo/packages/database/package.json ./packages/database/package.json
COPY --from=builder --chown=cobrain:nodejs /repo/packages/database/src ./packages/database/src
COPY --from=builder --chown=cobrain:nodejs /repo/packages/database/prisma ./packages/database/prisma
COPY --from=builder --chown=cobrain:nodejs /repo/packages/database/prisma.config.ts ./packages/database/prisma.config.ts

USER cobrain
EXPOSE 4000

# ---------------------------------------------------------------------------
# POST-MVP FOLLOW-UPS (deferred hardening, NOT implemented here)
# ---------------------------------------------------------------------------
# This image is an MVP local-dev scaffold. The following are intentionally
# left for later; document-only, do not action in this PR:
#
#   dk-0 (full): give @cobrain/database a real build step (emit JS + .d.ts to
#     packages/database/dist and point its package.json exports/main/types at
#     dist). Then apps/api imports compiled JS, the api can boot as
#     `node apps/api/dist/index.js`, and tsx + typescript can be dropped from
#     the runtime image entirely.
#   dk-1: move `prisma migrate deploy` OUT of the per-container CMD into a
#     one-shot migrate job / init step that runs once before the app scales.
#     Migrate-on-boot races when N replicas start concurrently.
#   dk-2: after dk-0, switch the deps stage to `npm ci --omit=dev` for a
#     production-only runtime tree. Today devDeps (tsx, typescript) are
#     intentionally present because boot goes through tsx.
# ---------------------------------------------------------------------------

# Boot: apply migrations from the @cobrain/database workspace, then start the
# api. We invoke the LOCAL tsx binary (node_modules/.bin/tsx), not `npx tsx`, so
# the boot step performs NO network/registry resolution. The api is booted via
# tsx (not plain node) because its @cobrain/database import is TypeScript source
# (see header); apps/api/dist/index.js is the api's own tsc output.
CMD ["sh", "-c", "npm run db:migrate -w @cobrain/database && node_modules/.bin/tsx apps/api/dist/index.js"]
