#!/usr/bin/env bash
# One-command self-host stand-up for ConnectAI (the DB + MCP core).
#
#   make selfhost            # from the repo root
#   ./scripts/selfhost/up.sh # equivalent
#
# Takes a fresh checkout from clone to a queryable company-brain DB plus a live
# MCP connect surface. Runs the documented runbook in order and is safe to
# re-run (every step is idempotent):
#
#   1. cp deploy/selfhost/.env.example deploy/selfhost/.env (if missing) and
#      auto-generate the random infra secrets the stack cannot boot without.
#   2. docker compose up -d --wait infisical   (the credential vault)
#   3. scripts/selfhost/provision-infisical.sh (machine identity -> .env)
#   4. scripts/selfhost/provision-mcp-oauth.sh (ES256 signing key -> .env)
#   5. docker compose up -d --wait             (the whole stack)
#   6. optional: pull the bundled Ollama models (skip with --skip-models)
#   7. verify /health and the MCP /.well-known docs, then print the endpoints.
#
# Acceptance: after a filled .env, a single run leaves curl /health -> 200 and
# /.well-known/oauth-authorization-server -> 200. No em dashes (CLAUDE.md).
set -euo pipefail

ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/../.." && pwd)"
cd "${ROOT}"

COMPOSE_FILE="docker-compose.selfhost.yml"
ENV_EXAMPLE="deploy/selfhost/.env.example"
ENV_FILE="deploy/selfhost/.env"

SKIP_MODELS="${SELFHOST_SKIP_MODELS:-0}"
for arg in "$@"; do
  case "${arg}" in
    --skip-models) SKIP_MODELS=1 ;;
    --with-models) SKIP_MODELS=0 ;;
    -h|--help)
      sed -n '2,30p' "${BASH_SOURCE[0]}" | sed 's/^# \{0,1\}//'
      exit 0
      ;;
    *) echo "WARN: ignoring unknown argument '${arg}'" >&2 ;;
  esac
done

note()  { printf '\n\033[1;36m==> %s\033[0m\n' "$*"; }
ok()    { printf '\033[1;32m    ok:\033[0m %s\n' "$*"; }
warn()  { printf '\033[1;33m  warn:\033[0m %s\n' "$*" >&2; }
die()   { printf '\033[1;31m ERROR:\033[0m %s\n' "$*" >&2; exit 1; }

# --- compose v2 vs v1 detection ------------------------------------------------
if docker compose version >/dev/null 2>&1; then
  DC=(docker compose -f "${COMPOSE_FILE}")
elif command -v docker-compose >/dev/null 2>&1; then
  DC=(docker-compose -f "${COMPOSE_FILE}")
else
  die "Docker Compose not found. Install Docker + Compose, then re-run."
fi

# --- 0. preflight --------------------------------------------------------------
note "Preflight: checking host tooling"
command -v docker  >/dev/null 2>&1 || die "docker not found on PATH."
docker info >/dev/null 2>&1 || die "the Docker daemon is not reachable (is Docker running?)."
for t in openssl python3 curl; do
  command -v "${t}" >/dev/null 2>&1 || die "'${t}' is required (used by the provisioning scripts)."
done
[[ -f "${COMPOSE_FILE}" ]] || die "${COMPOSE_FILE} not found. Run from the repo root."
ok "docker, compose, openssl, python3, curl present"

# Upsert KEY=VALUE into the .env file (same contract as the provision scripts).
_persist_env() {
  local k="$1" v="$2"
  if grep -q "^${k}=" "${ENV_FILE}" 2>/dev/null; then
    local esc_v
    esc_v=$(printf '%s' "${v}" | sed 's/[&#\\]/\\&/g')
    sed -i.bak "s#^${k}=.*#${k}=${esc_v}#" "${ENV_FILE}" && rm -f "${ENV_FILE}.bak"
  else
    printf '%s=%s\n' "${k}" "${v}" >>"${ENV_FILE}"
  fi
}

# Read a KEY's current value from the .env (empty if unset/blank).
_env_val() {
  sed -n "s/^$1=//p" "${ENV_FILE}" 2>/dev/null | head -n1
}

# --- 1. env bootstrap ----------------------------------------------------------
note "Step 1/6: env file (${ENV_FILE})"
if [[ ! -f "${ENV_FILE}" ]]; then
  cp "${ENV_EXAMPLE}" "${ENV_FILE}"
  ok "created ${ENV_FILE} from the template"
else
  ok "${ENV_FILE} already present (reusing it)"
fi

# Auto-generate the random infra secrets the stack cannot boot without. These
# are not user-specific (unlike Firebase / connector OAuth apps), so generating
# them removes a manual step while staying idempotent: a non-empty value is left
# untouched.
gen_secret() { # name, generator-command
  local cur; cur="$(_env_val "$1")"
  if [[ -z "${cur}" ]]; then
    _persist_env "$1" "$(eval "$2")"
    ok "generated $1"
  fi
}
gen_secret INFISICAL_ENCRYPTION_KEY "openssl rand -hex 16"
gen_secret INFISICAL_AUTH_SECRET    "openssl rand -base64 32 | tr -d '\n'"
gen_secret OAUTH_STATE_SECRET       "openssl rand -hex 32"

# Warn (do not block) on user-specific values the SUBSTRATE does not need but a
# real login does. /health and the MCP /.well-known docs are NO_AUTH and come up
# without these; Firebase init is lazy (a missing cert becomes a 401 on an authed
# request, not a boot crash). Surface what is still unfilled so the operator knows.
missing=()
for k in FIREBASE_PROJECT_ID FIREBASE_SERVICE_ACCOUNT_JSON VITE_FIREBASE_PROJECT_ID VITE_FIREBASE_API_KEY; do
  [[ -z "$(_env_val "${k}")" ]] && missing+=("${k}")
done
if (( ${#missing[@]} > 0 )); then
  warn "these are unset in ${ENV_FILE}: ${missing[*]}"
  warn "the DB + MCP substrate will still come up; owner login (the SPA) needs Firebase filled in."
fi

# --- 2. infisical vault --------------------------------------------------------
note "Step 2/6: bringing up the Infisical vault"
"${DC[@]}" up -d --wait infisical
ok "infisical healthy"

# --- 3. provision the infisical machine identity -------------------------------
note "Step 3/6: provisioning the Infisical machine identity"
./scripts/selfhost/provision-infisical.sh

# --- 4. provision the MCP OAuth signing key ------------------------------------
note "Step 4/6: provisioning the MCP OAuth signing key"
./scripts/selfhost/provision-mcp-oauth.sh

# --- 5. bring up the whole stack -----------------------------------------------
note "Step 5/6: bringing up the full stack (api applies migrations on boot)"
"${DC[@]}" up -d --wait
ok "all services reported healthy/started"

# --- 6. optional: pull the bundled Ollama models -------------------------------
note "Step 6/6: Ollama models"
provider="$(_env_val COBRAIN_INFERENCE_PROVIDER)"
if [[ "${SKIP_MODELS}" == "1" ]]; then
  ok "skipped (--skip-models / SELFHOST_SKIP_MODELS=1)"
elif [[ "${provider}" != "ollama" && -n "${provider}" ]]; then
  ok "skipped (COBRAIN_INFERENCE_PROVIDER=${provider}, not ollama)"
else
  # Non-fatal: a slow or offline pull must not fail the stand-up. The substrate
  # is already verified below regardless.
  for model in qwen3.5:latest mxbai-embed-large; do
    if "${DC[@]}" exec -T ollama ollama pull "${model}"; then
      ok "pulled ${model}"
    else
      warn "could not pull ${model} now; run 'make selfhost' again or pull it later."
    fi
  done
fi

# --- verify the substrate ------------------------------------------------------
BASE_URL="$(_env_val PUBLIC_BASE_URL)"; BASE_URL="${BASE_URL:-http://localhost:4000}"
MCP_URL="${BASE_URL%/}/mcp"
WK_AS="${BASE_URL%/}/.well-known/oauth-authorization-server"
WK_PR="${BASE_URL%/}/.well-known/oauth-protected-resource"
WK_JWKS="${BASE_URL%/}/.well-known/jwks.json"

note "Verifying the DB + MCP substrate"
_wait_200() { # url, label, tries
  local url="$1" label="$2" tries="${3:-30}" i
  for ((i = 1; i <= tries; i++)); do
    if curl -fsS -o /dev/null "${url}"; then ok "${label} -> 200"; return 0; fi
    sleep 2
  done
  return 1
}
_wait_200 "${BASE_URL%/}/health" "GET /health" 45 \
  || die "api /health never returned 200. Inspect logs: ${DC[*]} logs api"
_wait_200 "${WK_AS}" "GET /.well-known/oauth-authorization-server" 30 \
  || die "MCP discovery doc not 200. Did provision-mcp-oauth.sh write MCP_OAUTH_*? Logs: ${DC[*]} logs api"

cat <<BANNER

$(printf '\033[1;32m')==============================================================$(printf '\033[0m')
$(printf '\033[1;32m') ConnectAI self-host is up. The company brain is queryable.$(printf '\033[0m')
$(printf '\033[1;32m')==============================================================$(printf '\033[0m')

  MCP connect surface (point your agent here):
    ${MCP_URL}

  OAuth discovery (.well-known):
    ${WK_AS}
    ${WK_PR}
    ${WK_JWKS}

  Owner SPA:        ${BASE_URL%:*}:5173
  Infisical vault:  $(_env_val INFISICAL_SITE_URL || echo http://localhost:8082)

  Point an MCP client (Claude, Cursor, a CLI) at the MCP URL above. It
  discovers the OAuth server via the .well-known docs, runs the PKCE flow,
  then issues tools/list and tools/call against your brain.

  Teardown:  ${DC[*]} down        (keep data)
             ${DC[*]} down -v     (also drop the brain DB)
BANNER
