#!/usr/bin/env bash
# One-command self-host boot. From a clean checkout this is the single command
# (also `make selfhost`) that brings the ConnectAI self-host stack to a healthy,
# console-served, ready-for-the-wizard state. It automates the four manual steps
# documented in docker-compose.selfhost.yml and SELF_HOSTING.md:
#
#   1. create deploy/selfhost/.env from the example (+ generate random secrets)
#   2. bring up Infisical and wait for it to be healthy
#   3. provision an Infisical machine identity (scripts/selfhost/provision-infisical.sh)
#   4. bring up the full stack and wait for the api /health + the console
#
# Then it prints the next step: open the console and copy the one-time setup token
# from `docker compose logs api`.
#
# Idempotent: re-running picks up where it left off (an existing .env is reused,
# Infisical provisioning is a no-op if already done, `up -d` is a no-op for healthy
# services). No em dashes (CLAUDE.md).
set -euo pipefail

ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/../.." && pwd)"
COMPOSE_FILE="${ROOT}/docker-compose.selfhost.yml"
ENV_FILE="${ROOT}/deploy/selfhost/.env"
ENV_EXAMPLE="${ROOT}/deploy/selfhost/.env.example"

# --env-file points compose at deploy/selfhost/.env for ${...} INTERPOLATION (the
# infisical service's ENCRYPTION_KEY / AUTH_SECRET come from there). `env_file:` on
# a service only injects vars INTO that container; it does NOT feed compose's own
# ${VAR} substitution, so without --env-file the infisical container boots with a
# blank ENCRYPTION_KEY and crash-loops. Keep this flag on every compose call.
COMPOSE=(docker compose --env-file "${ENV_FILE}" -f "${COMPOSE_FILE}")

# Inference mode (CON-195). The bundled Ollama is now in the compose `local` profile,
# so it is pulled/started ONLY when that profile is enabled. Default is local (the
# `make selfhost` dev default is unchanged); a host/byo run enables no profile, so the
# bundled Ollama image is never pulled. Set SELFHOST_INFERENCE=host|byo to opt out.
SELFHOST_INFERENCE="${SELFHOST_INFERENCE:-local}"
PROFILE_ARGS=()
if [[ "${SELFHOST_INFERENCE}" == "local" ]]; then
  PROFILE_ARGS=(--profile local)
fi

CONSOLE_URL="http://localhost:5273"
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

# --- 1. .env -----------------------------------------------------------------
# Upsert KEY=VALUE into the .env (used to fill blank generated secrets).
_set_env() {
  local k="$1" v="$2"
  if grep -qE "^${k}=" "${ENV_FILE}" 2>/dev/null; then
    # Fill the value only when it is currently blank, whitespace, or a leftover
    # "# hint" placeholder (older .env.example carried the generation hint as an
    # inline comment AFTER the '=', which this must still treat as unset). Never
    # clobber a real value the operator set.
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
  # Fill the three secrets the operator would otherwise generate by hand, so the
  # stack boots unattended. Real deployments can rotate these later.
  _set_env "INFISICAL_ENCRYPTION_KEY" "$(openssl rand -hex 16)"
  _set_env "INFISICAL_AUTH_SECRET" "$(openssl rand -base64 32 | tr -d '\n')"
  _set_env "OAUTH_STATE_SECRET" "$(openssl rand -hex 32)"
  echo "    Wrote ${ENV_FILE}. The Postgres password is the example default;"
  echo "    change POSTGRES_PASSWORD + DATABASE_URL for anything but local eval."
else
  log "Using existing ${ENV_FILE} (leaving it as-is)."
fi

# --- 1b. origins posture (advisory) ------------------------------------------
# Surface the deploy posture EARLY (before the long build) so a remote deploy does
# not silently bake a localhost console URL, the #1 self-host cliff. Advisory only:
# a localhost eval is the zero-config default and is never blocked.
_env_val() { grep -E "^$1=" "${ENV_FILE}" 2>/dev/null | tail -1 | cut -d= -f2-; }
log "Checking the origin configuration."
PUBLIC_BASE_URL="$(_env_val PUBLIC_BASE_URL)" \
WEB_ORIGIN="$(_env_val WEB_ORIGIN)" \
VITE_API_BASE_URL="$(_env_val VITE_API_BASE_URL)" \
  bash "${ROOT}/scripts/selfhost/check-origins.sh" || true

# --- 2. Infisical ------------------------------------------------------------
log "Bringing up the Infisical vault and waiting for it to be healthy."
"${COMPOSE[@]}" up -d infisical

# Wait for the infisical service to report healthy (its healthcheck polls
# /api/status). Bounded so we fail loudly instead of hanging forever.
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
# PROFILE_ARGS adds the bundled Ollama only for local inference (the default); a
# host/byo run brings up db, api, loop-svc, console with no bundled Ollama.
log "Bringing up the full stack (db, api, loop-svc, console; ollama for inference=${SELFHOST_INFERENCE})."
"${COMPOSE[@]}" "${PROFILE_ARGS[@]}" up -d

# The console bakes VITE_API_BASE_URL at BUILD time (it is a Vite build arg, see
# docker-compose.selfhost.yml). A plain `up -d` reuses the existing console image,
# so if the operator changed VITE_API_BASE_URL in the .env (e.g. moving to a remote
# origin) the browser would keep calling the STALE baked API base. Rebuild the
# console every up so the baked base always matches the current .env. This is cheap
# when nothing changed (layer cache) and correct-by-default when it did.
log "Rebuilding the console so its baked VITE_API_BASE_URL matches the current .env."
"${COMPOSE[@]}" up -d --build console

log "Waiting for the API /health (it runs migrations + catalog seed on boot; first boot can take several minutes)."
# 120 x 5s = 600s. On a cold machine the API image build + npm ci + Prisma
# migrations + connector-catalog seed has been measured at ~240s, so the prior
# 300s cap was too close to the edge; 600s gives real headroom on slow disks.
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
  API:      ${API_HEALTH_URL}

NEXT STEP: open the console and run the first-run setup wizard.

  1. Get the one-time setup token (printed by the api at boot):

       ${COMPOSE[*]} logs api | grep -i 'setup token'

  2. Open ${CONSOLE_URL}, paste the token, set the admin password,
     pick inference (Ollama is bundled; pull a model in the wizard), connect.

Full walkthrough + troubleshooting: SELF_HOSTING.md
============================================================================
EOF
