#!/bin/sh
# Merged api+worker image entrypoint (CON-194). One image, two roles, selected by
# the first argument or $CONNECTAI_ROLE (default: api). This is how a single
# ~1.3 GB image replaces the old separate api (1.34 GB) + loop-svc (3.59 GB).
#
#   api    -> the Fastify brain API. OWNS migrate-on-boot: hard-reset (no-op unless
#             COBRAIN_DB_HARD_RESET_TOKEN is set), db:migrate:locked (single
#             advisory lock so concurrent api replicas serialise), seed the
#             ConnectorType CATALOG, then boot the api via the LOCAL tsx binary.
#   worker -> the pg-boss ingestion loop. Does NOT migrate: the api owns
#             migrate-on-boot, and running it here too would race the api
#             (Dockerfile dk-1). The worker only connects to the migrated DB.
#
# Boot goes through tsx (not plain node) because the @connectai/* workspace
# packages ship TypeScript source (exports "./src/index.ts"); the local
# node_modules/.bin/tsx binary is used so the boot step does NO registry
# resolution. No em dashes (CLAUDE.md).
set -e

ROLE="${1:-${CONNECTAI_ROLE:-api}}"

case "$ROLE" in
  api)
    npm run db:reset:hard -w @connectai/database
    npm run db:migrate:locked -w @connectai/database
    npm run db:seed:catalog -w @connectai/database
    exec node_modules/.bin/tsx apps/api/dist/index.js
    ;;
  worker)
    exec node_modules/.bin/tsx apps/loop-svc/dist/loop-svc/src/index.js
    ;;
  *)
    echo "app-entrypoint.sh: unknown role '$ROLE' (expected: api | worker)" >&2
    exit 1
    ;;
esac
