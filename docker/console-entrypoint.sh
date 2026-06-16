#!/bin/sh
# Self-host console entrypoint (CON-130 §5: runtime API-base injection seam).
#
# A prebuilt console image bakes VITE_API_BASE_URL at BUILD time and cannot rebuild
# it per boot. This entrypoint rewrites dist/config.js from CONSOLE_API_BASE_URL at
# CONTAINER START, so one published image can target a remote API origin with NO
# rebuild. index.html loads /config.js before the app bundle, and the console's
# api.ts prefers window.__CONNECTAI_CONFIG__.apiBaseUrl over the baked value.
#
# Default (v1 localhost eval): CONSOLE_API_BASE_URL unset => an EMPTY config is
# written and the baked VITE_API_BASE_URL (http://localhost:4000) is used unchanged.
# Idempotent: rewritten from scratch every start. No em dashes (CLAUDE.md).
set -eu

CONFIG_PATH="dist/config.js"

if [ -n "${CONSOLE_API_BASE_URL:-}" ]; then
  # Strip a trailing slash for parity with the app-side normalizer. Emit the origin
  # as a JSON string so quotes/specials cannot break out of the assignment.
  BASE="$(printf '%s' "${CONSOLE_API_BASE_URL}" | sed 's:/*$::')"
  echo "==> console: injecting runtime API base ${BASE} into ${CONFIG_PATH}"
  # node is present in node:22-slim; use JSON.stringify so the value is safely quoted.
  BASE="${BASE}" node -e 'process.stdout.write("window.__CONNECTAI_CONFIG__ = { apiBaseUrl: " + JSON.stringify(process.env.BASE) + " };\n")' > "${CONFIG_PATH}"
else
  echo "==> console: no CONSOLE_API_BASE_URL set; using the baked VITE_API_BASE_URL (localhost default)"
  printf 'window.__CONNECTAI_CONFIG__ = window.__CONNECTAI_CONFIG__ || {};\n' > "${CONFIG_PATH}"
fi

exec serve -s dist -l "${PORT:-8080}"
