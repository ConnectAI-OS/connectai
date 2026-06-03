# Build context: repo ROOT. Build with:  docker build -f apps/loop-svc/Dockerfile .
# (On Railway, point the loop-svc service's Dockerfile path at apps/loop-svc/Dockerfile.)
#
# Builds @connectai/loop-svc, the pg-boss ingestion worker (per-connection sync
# tick, progressive cold-start, backfill, EpisodeRaw TTL sweep, insight pass).
# Mirrors the api image (deps -> builder -> runner) with three differences:
#
#   1. loop-svc's tsconfig has rootDir ".." and additionally compiles
#      apps/api/src/application/services/ingest/** (emitted to dist/api/src), so
#      the builder copies apps/api/src alongside apps/loop-svc.
#   2. It does NOT run `prisma migrate deploy` on boot. Migrations are owned by
#      the api/database service; the worker only connects to the migrated DB.
#   3. It boots via tsx (like the api): the @connectai/* workspace packages ship
#      TypeScript source (exports "./src/index.ts"), so plain `node` cannot run
#      them. The package.json `start` script (plain node) is a dev artifact and
#      is intentionally bypassed here.
#
# All @connectai/* packages loop-svc needs (connections, connectors-core,
# database, inference, result, tool-bus, and the transitive vault) are copied
# whole, at build time (tsc) and runtime (tsx).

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
COPY packages/connections/package.json packages/connections/
COPY packages/connectors-core/package.json packages/connectors-core/
COPY packages/database/package.json packages/database/
COPY packages/inference/package.json packages/inference/
COPY packages/result/package.json packages/result/
COPY packages/tool-bus/package.json packages/tool-bus/
COPY packages/vault/package.json packages/vault/
COPY apps/loop-svc/package.json apps/loop-svc/
# api manifest: loop-svc compiles api ingest source, and npm ci installs the
# full workspace from the root lockfile regardless.
COPY apps/api/package.json apps/api/

RUN npm ci

# ---------------------------------------------------------------------------
# builder: source + prisma generate + tsc build
# ---------------------------------------------------------------------------
FROM base AS builder
WORKDIR /repo

# loop-svc has no non-hoisted deps (pg-boss, zod, tsx all live in the root
# node_modules), so unlike the api image there is no apps/loop-svc/node_modules
# to carry forward.
COPY --from=deps /repo/node_modules ./node_modules
COPY package.json package-lock.json turbo.json tsconfig.base.json ./

# All workspace package sources (loop-svc imports @connectai/{connections,
# connectors-core,database,inference,result,tool-bus} + transitive vault).
COPY packages packages
# loop-svc itself, plus the api ingest source its tsconfig pulls in.
COPY apps/loop-svc apps/loop-svc
COPY apps/api/src apps/api/src

# Generate the Prisma client into packages/database/src/generated (gitignored).
RUN npm run db:generate -w @connectai/database

# Compile loop-svc (tsc -> apps/loop-svc/dist/loop-svc/src + dist/api/src).
RUN npm run build -w @connectai/loop-svc

# ---------------------------------------------------------------------------
# runner: production image
# ---------------------------------------------------------------------------
FROM base AS runner
WORKDIR /app
ENV NODE_ENV=production
ENV LOOP_SVC_HEALTH_PORT=4100

RUN groupadd --system --gid 1001 nodejs && useradd --system --uid 1001 connectai

# Root node_modules holds pg-boss, zod, tsx, @prisma/client, and the @connectai/*
# workspace symlinks that resolve into ./packages below.
COPY --from=builder --chown=connectai:nodejs /repo/node_modules ./node_modules
COPY --from=builder --chown=connectai:nodejs /repo/package.json ./package.json
COPY --from=builder --chown=connectai:nodejs /repo/apps/loop-svc/package.json ./apps/loop-svc/package.json
COPY --from=builder --chown=connectai:nodejs /repo/apps/loop-svc/dist ./apps/loop-svc/dist

# All @connectai/* workspace packages: their TypeScript source is consumed at
# runtime via tsx (includes @connectai/database's generated Prisma client).
COPY --from=builder --chown=connectai:nodejs /repo/packages ./packages

USER connectai
EXPOSE 4100

# Boot the worker through the LOCAL tsx binary (no registry resolution). tsx is
# required because the emitted dist entry imports @connectai/* TypeScript source.
# No `migrate deploy` here: the worker connects to the already-migrated DB.
CMD ["sh", "-c", "node_modules/.bin/tsx apps/loop-svc/dist/loop-svc/src/index.js"]
