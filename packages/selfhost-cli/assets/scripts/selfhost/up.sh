#!/usr/bin/env bash
# One-command self-host boot — IMAGE-BASED / NO-SOURCE variant (bundled by the
# `@connectai/selfhost` npx CLI). This is the boot ENGINE the CLI delegates to.
# It brings the ConnectAI self-host stack to a healthy, console-served,
# ready-for-the-wizard state by PULLING prebuilt images (no `build:` context, no
# source clone) and automating the first-run order:
#
#   1. ensure deploy/selfhost/.env exists (the CLI writes it first; this script's
#      block is a fallback for a direct invocation outside the CLI)
#   2. pull images, bring up Infisical, wait for it to be healthy
#   3. provision an Infisical machine identity (provision-infisical.sh)
#   4. bring up the full stack and wait for the api /health + the console
#
# Difference from the repo-root up.sh: there is NO `up -d --build console` rebuild
# step (a prebuilt image has no build context). The console's VITE_API_BASE_URL is
# baked at image-publish time to the localhost default, which is correct for the v1
# localhost eval target. A remote origin needs runtime API-base injection
# (BackendEngineer follow-up). Idempotent. No em dashes (CLAUDE.md).
set -euo pipefail

# ROOT is the materialized working dir (default ~/.connectai-selfhost for new
# packaged installs; older packaged installs may still live at ~/.connectai). This
# script lives at ${ROOT}/scripts/selfhost/up.sh, so ../.. resolves to ${ROOT}; the
# compose file, the .env, and the sibling scripts all hang off it. The CLI
# materializes the bundled assets into this exact layout, so the paths below are
# clone-free.
ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/../.." && pwd)"
COMPOSE_FILE="${ROOT}/docker-compose.selfhost.yml"
ENV_FILE="${ROOT}/deploy/selfhost/.env"
ENV_EXAMPLE="${ROOT}/deploy/selfhost/.env.example"

# --env-file points compose at deploy/selfhost/.env for ${...} INTERPOLATION (the
# infisical service's ENCRYPTION_KEY / AUTH_SECRET). Keep this flag on every call.
# COMPOSE_PROJECT_NAME may be injected by the CLI so `--dir /tmp/...` gets an
# isolated compose project instead of reusing the default `connectai` stack.
COMPOSE=(docker compose --env-file "${ENV_FILE}" -f "${COMPOSE_FILE}")

CONSOLE_URL="http://localhost:5273"
SETUP_URL="${CONSOLE_URL}/setup"
API_HEALTH_URL="http://localhost:4000/health"

log() { printf '\n==> %s\n' "$*"; }

require() {
  command -v "$1" >/dev/null 2>&1 || {
    echo "ERROR: '$1' is required on PATH." >&2
    exit 1
  }
}

require docker
require curl
require openssl
require python3

# --- 1. .env (fallback) ------------------------------------------------------
# The CLI writes a complete .env (including ENCRYPTION_SECRET + a strong
# POSTGRES_PASSWORD) BEFORE calling this script, so the block below is normally a
# no-op ("Using existing .env"). It is kept so a direct `up.sh` invocation (e.g.
# QA running the bundled engine by hand) still boots unattended.
_set_env() {
  local k="$1" v="$2"
  if grep -qE "^${k}=" "${ENV_FILE}" 2>/dev/null; then
    if grep -qE "^${k}=[[:space:]]*(#.*)?$" "${ENV_FILE}"; then
      local esc_v
      esc_v=$(printf '%s' "${v}" | sed 's/[&#\\]/\\&/g')
      sed -i -E "s#^${k}=.*#${k}=${esc_v}#" "${ENV_FILE}"
    fi
  else
    printf '%s=%s\n' "${k}" "${v}" >>"${ENV_FILE}"
  fi
}

if [[ ! -f "${ENV_FILE}" ]]; then
  log "Creating ${ENV_FILE} from the example and generating random secrets."
  cp "${ENV_EXAMPLE}" "${ENV_FILE}"
  _set_env "INFISICAL_ENCRYPTION_KEY" "$(openssl rand -hex 16)"
  _set_env "INFISICAL_AUTH_SECRET" "$(openssl rand -base64 32 | tr -d '\n')"
  _set_env "OAUTH_STATE_SECRET" "$(openssl rand -hex 32)"
  # The vault-fallback envelope key (32 bytes / 64 hex). Required by the api when
  # the Infisical client is not yet provisioned. The CLI generates this too.
  _set_env "ENCRYPTION_SECRET" "$(openssl rand -hex 32)"
  # A strong Postgres password (replaces the example placeholder) + the matching
  # DATABASE_URL. The CLI does this with a CSPRNG; this is the by-hand fallback.
  _pg="$(openssl rand -hex 24)"
  _set_env "POSTGRES_PASSWORD" "${_pg}"
  _set_env "DATABASE_URL" "postgresql://connectai:${_pg}@db:5432/connectai"
  chmod 600 "${ENV_FILE}" || true
  echo "    Wrote ${ENV_FILE}."
else
  log "Using existing ${ENV_FILE} (leaving it as-is)."
fi

# --- 1b. origins posture (advisory) ------------------------------------------
_env_val() { grep -E "^$1=" "${ENV_FILE}" 2>/dev/null | tail -1 | cut -d= -f2-; }
log "Checking the origin configuration."
PUBLIC_BASE_URL="$(_env_val PUBLIC_BASE_URL)" \
WEB_ORIGIN="$(_env_val WEB_ORIGIN)" \
VITE_API_BASE_URL="$(_env_val VITE_API_BASE_URL)" \
  bash "${ROOT}/scripts/selfhost/check-origins.sh" || true

# --- 2. pull images + Infisical ----------------------------------------------
# Pull up front so a bad/unreachable image tag fails LOUDLY here (with the tag in
# the error) instead of mid-boot. Idempotent: already-present layers are skipped.
log "Pulling images (prebuilt; no local build). First pull downloads several GB."
"${COMPOSE[@]}" pull

log "Bringing up the Infisical vault and waiting for it to be healthy."
"${COMPOSE[@]}" up -d infisical

log "Waiting for Infisical to become healthy (up to ~5 min)."
for _ in $(seq 1 60); do
  state="$("${COMPOSE[@]}" ps infisical --format '{{.Health}}' 2>/dev/null || true)"
  [[ "${state}" == "healthy" ]] && break
  sleep 5
done
if [[ "${state:-}" != "healthy" ]]; then
  echo "ERROR: Infisical did not become healthy. Check: ${COMPOSE[*]} logs infisical" >&2
  exit 1
fi

# --- 3. provision the machine identity ---------------------------------------
log "Provisioning the Infisical machine identity (idempotent)."
bash "${ROOT}/scripts/selfhost/provision-infisical.sh"

# --- 4. full stack -----------------------------------------------------------
log "Bringing up the full stack (db, api, loop-svc, console)."
"${COMPOSE[@]}" up -d

log "Waiting for the API /health (it runs migrations + catalog seed on boot; first boot can take several minutes)."
# 120 x 5s = 600s of headroom on slow disks.
for _ in $(seq 1 120); do
  if curl -fsS "${API_HEALTH_URL}" >/dev/null 2>&1; then
    api_up=1
    break
  fi
  sleep 5
done
if [[ -z "${api_up:-}" ]]; then
  echo "ERROR: the API never became healthy. Check: ${COMPOSE[*]} logs api" >&2
  exit 1
fi

log "Waiting for the console to serve."
for _ in $(seq 1 24); do
  if curl -fsS "${CONSOLE_URL}" >/dev/null 2>&1; then
    console_up=1
    break
  fi
  sleep 5
done
if [[ -z "${console_up:-}" ]]; then
  echo "WARNING: the console did not respond yet. Check: ${COMPOSE[*]} logs console" >&2
fi

# --- next step ---------------------------------------------------------------
cat <<EOF

============================================================================
ConnectAI self-host stack is up.

  Console:  ${CONSOLE_URL}
  Setup:    ${SETUP_URL}
  API:      ${API_HEALTH_URL}

NEXT STEP: copy the one-time setup token, then open the setup URL.

  1. Get the one-time setup token:

       npx @connectai/selfhost token --dir ${ROOT}

  2. Open ${SETUP_URL} and paste the token.
  3. Create the first administrator, confirm the configured inference endpoint, and connect a source.

Full walkthrough + troubleshooting: SELF_HOSTING.md
============================================================================
EOF
