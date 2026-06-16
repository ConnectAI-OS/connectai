#!/usr/bin/env bash
# One-command self-host boot — IMAGE-BASED / NO-SOURCE variant (bundled by the
# `@connectai/selfhost` npx CLI). This is the boot ENGINE the CLI delegates to. It
# drives BackendEngineer's canonical docker-compose.selfhost.images.yml (CON-130):
# prebuilt GHCR images, a first-class one-shot `model-pull` init service, and the
# console /config.js runtime seam. No `build:` context, no source clone.
#
# Ordering it automates:
#   1. ensure deploy/selfhost/.env exists (the CLI writes it first; this block is a
#      fallback for a direct invocation outside the CLI)
#   2. pull images, bring up Infisical, wait healthy
#   3. provision the Infisical machine identity (provision-infisical.sh)
#   4. bring up the full stack (compose's model-pull pulls the models + gates the
#      loop worker; api + console come up independently)
#   5. wait for the api /health + the console
#
# Honors these env knobs the CLI sets:
#   CONNECTAI_ENV_FILE   absolute path to the .env (the images compose reads it via
#                        ${CONNECTAI_ENV_FILE:-deploy/selfhost/.env})
#   CONNECTAI_IMAGE_TAG  the published GHCR tag (default v0.1.0, CON-130)
#   SELFHOST_NO_PULL=1   bring up db + api + console WITHOUT the model-pull/loop-svc
#                        init (no multi-GB download); ingest starts after a later pull
#   SELFHOST_INFERENCE   local | byo | host (default local, CON-195). Only `local`
#                        enables the compose `local` profile, so only `local` pulls
#                        and starts the bundled Ollama + the one-shot model-pull. In
#                        byo/host NEITHER Ollama image is pulled.
# Idempotent. No em dashes (CLAUDE.md).
set -euo pipefail

# ROOT is the materialized working dir (default ~/.connectai). This script lives at
# ${ROOT}/scripts/selfhost/up.sh, so ../.. resolves to ${ROOT}; the compose file,
# the .env, and the sibling scripts all hang off it.
ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/../.." && pwd)"
COMPOSE_FILE="${ROOT}/docker-compose.selfhost.images.yml"
ENV_FILE="${CONNECTAI_ENV_FILE:-${ROOT}/deploy/selfhost/.env}"
ENV_EXAMPLE="${ROOT}/deploy/selfhost/.env.example"

# The images compose reads ${CONNECTAI_ENV_FILE} for its env_file: and ${...}
# interpolation; export an ABSOLUTE path so it resolves regardless of cwd. Default
# the image tag for a direct invocation (the CLI normally sets it).
export CONNECTAI_ENV_FILE="${ENV_FILE}"
: "${CONNECTAI_IMAGE_TAG:=v0.1.0}"
export CONNECTAI_IMAGE_TAG

# --env-file feeds compose's own ${VAR} interpolation (the infisical ENCRYPTION_KEY
# / AUTH_SECRET). Keep it on every call.
COMPOSE=(docker compose --env-file "${ENV_FILE}" -f "${COMPOSE_FILE}")

# Inference mode (CON-195). Only `local` enables the compose `local` profile, which
# is what gates the bundled Ollama + the one-shot model-pull. byo/host enable no
# profile, so neither Ollama image is ever pulled.
SELFHOST_INFERENCE="${SELFHOST_INFERENCE:-local}"
PROFILE_ARGS=()
if [[ "${SELFHOST_INFERENCE}" == "local" ]]; then
  PROFILE_ARGS=(--profile local)
fi

# Force clean, line-based progress output so captured/piped streams do not get the
# TTY spinner's garbled "80.7ss" frames (CON-195 part 2). Applied to the noisy pull
# + up calls; kept OFF the COMPOSE base so the printed hint commands stay clean.
PROGRESS_ARGS=(--progress plain)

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

# --- 1. .env (fallback) ------------------------------------------------------
# The CLI writes a complete .env (ENCRYPTION_SECRET + a strong POSTGRES_PASSWORD)
# BEFORE calling this script, so the block below is normally a no-op. It is kept so
# a direct `up.sh` invocation (e.g. QA running the engine by hand) still boots.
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

# Force KEY=VALUE (replace any existing line, else append). Used for the inference
# provider/url, which the operator selects via SELFHOST_INFERENCE: the flag is the
# explicit intent, so it overrides the .env.example default (unlike _set_env, which
# only fills blanks). Never used for BYO_* secrets (those are left to the CLI/.env).
_force_env() {
  local k="$1" v="$2" esc_v
  if grep -qE "^${k}=" "${ENV_FILE}" 2>/dev/null; then
    esc_v=$(printf '%s' "${v}" | sed 's/[&#\\]/\\&/g')
    sed -i -E "s#^${k}=.*#${k}=${esc_v}#" "${ENV_FILE}"
  else
    printf '%s=%s\n' "${k}" "${v}" >>"${ENV_FILE}"
  fi
}

if [[ ! -f "${ENV_FILE}" ]]; then
  log "Creating ${ENV_FILE} from the example and generating random secrets."
  mkdir -p "$(dirname "${ENV_FILE}")"
  cp "${ENV_EXAMPLE}" "${ENV_FILE}"
  _set_env "INFISICAL_ENCRYPTION_KEY" "$(openssl rand -hex 16)"
  _set_env "INFISICAL_AUTH_SECRET" "$(openssl rand -base64 32 | tr -d '\n')"
  _set_env "OAUTH_STATE_SECRET" "$(openssl rand -hex 32)"
  _set_env "ENCRYPTION_SECRET" "$(openssl rand -hex 32)"
  _pg="$(openssl rand -hex 24)"
  _set_env "POSTGRES_PASSWORD" "${_pg}"
  _set_env "DATABASE_URL" "postgresql://connectai:${_pg}@db:5432/connectai"
  chmod 600 "${ENV_FILE}" || true
  echo "    Wrote ${ENV_FILE}."
else
  log "Using existing ${ENV_FILE} (leaving it as-is)."
fi

# --- 1a. inference provider (fallback for a direct up.sh invocation) ----------
# The CLI writes these BEFORE calling this script (env.js applyInferenceEnv), so this
# is normally a no-op rewrite of identical values. Kept so a hand-run
# `SELFHOST_INFERENCE=host bash up.sh` still configures the provider. BYO_* secrets
# are NOT written here; set them via the CLI flags or directly in the .env.
case "${SELFHOST_INFERENCE}" in
  host)
    _force_env COBRAIN_INFERENCE_PROVIDER ollama
    _force_env OLLAMA_BASE_URL "http://host.docker.internal:11434"
    ;;
  byo)
    _force_env COBRAIN_INFERENCE_PROVIDER byo
    ;;
  local | *)
    _force_env COBRAIN_INFERENCE_PROVIDER ollama
    _force_env OLLAMA_BASE_URL "http://ollama:11434"
    ;;
esac

# --- 1b. origins posture (advisory) ------------------------------------------
_env_val() { grep -E "^$1=" "${ENV_FILE}" 2>/dev/null | tail -1 | cut -d= -f2-; }
log "Checking the origin configuration."
PUBLIC_BASE_URL="$(_env_val PUBLIC_BASE_URL)" \
WEB_ORIGIN="$(_env_val WEB_ORIGIN)" \
VITE_API_BASE_URL="$(_env_val VITE_API_BASE_URL)" \
  bash "${ROOT}/scripts/selfhost/check-origins.sh" || true

# --- 2. pull images + Infisical ----------------------------------------------
# Pull up front so a bad/unreachable image tag fails LOUDLY here (with the tag in
# the error) instead of mid-boot. Idempotent: present layers are skipped.
log "Pulling images (prebuilt tag ${CONNECTAI_IMAGE_TAG}, inference=${SELFHOST_INFERENCE}; no local build)."
# PROFILE_ARGS scopes the pull to the active services: only `local` pulls the bundled
# Ollama (+ model-pull) image; byo/host pull NEITHER. --progress plain keeps captured
# output clean.
"${COMPOSE[@]}" "${PROGRESS_ARGS[@]}" "${PROFILE_ARGS[@]}" pull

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
if [[ "${SELFHOST_NO_PULL:-}" == "1" ]]; then
  # Skip the model-pull init (no multi-GB download) and the loop worker it gates.
  # db + api + console still come up healthy; ingest begins after a later model pull.
  # NOTE: ollama is intentionally NOT started here (CON-195) so --no-pull pulls and
  # starts nothing inference-related.
  log "Bringing up db + api + console only (--no-pull: skipping ollama + model-pull + loop worker)."
  "${COMPOSE[@]}" "${PROGRESS_ARGS[@]}" up -d db api console
elif [[ "${SELFHOST_INFERENCE}" == "local" ]]; then
  log "Bringing up the full stack (db, ollama, model-pull, api, loop-svc, console)."
  log "The one-shot model-pull downloads the chat + embed models; the loop worker waits on it."
  "${COMPOSE[@]}" "${PROGRESS_ARGS[@]}" "${PROFILE_ARGS[@]}" up -d
else
  # byo/host: no `local` profile, so the bundled ollama + model-pull are excluded.
  # The loop worker's model-pull gate is required:false in the compose, so it starts
  # immediately against the external (host/byo) inference endpoint.
  log "Bringing up the stack for inference=${SELFHOST_INFERENCE} (db, api, loop-svc, console; no bundled Ollama)."
  "${COMPOSE[@]}" "${PROGRESS_ARGS[@]}" up -d
fi

log "Waiting for the API /health (it runs migrations + catalog seed on boot; first boot can take several minutes)."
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
ConnectAI self-host stack is up.  (inference: ${SELFHOST_INFERENCE})

  Console:  ${CONSOLE_URL}
  API:      ${API_HEALTH_URL}

NEXT STEP: open the console and run the first-run setup wizard.

  1. Get the one-time setup token (printed by the api at boot):

       ${COMPOSE[*]} logs api | grep -i 'setup token'

  2. Open ${CONSOLE_URL}, paste the token, set the admin password, confirm
     inference, connect a source.
EOF

if [[ "${SELFHOST_INFERENCE}" == "local" ]]; then
  cat <<EOF

  Model-pull status (the loop worker waits on it):
       ${COMPOSE[*]} --profile local ps model-pull
EOF
fi

cat <<EOF

Full walkthrough + troubleshooting: SELF_HOSTING.md
============================================================================
EOF
