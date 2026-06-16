#!/usr/bin/env bash
set -euo pipefail

# ===========================================================================
# ConnectAI local dev stack (npm run dev:stack)
# ===========================================================================
# One command, always-on. Boots the full local environment:
#
#   1. Postgres + pgvector  (cobrain-postgres :5432)
#   2. Redis                (cobrain-redis    :6379)
#   3. Infisical            (cobrain-infisical:8082)  + machine-identity provisioning
#   4. Prisma generate + migrate deploy + seed  (@connectai/database)
#   5. apps/api              (Fastify :4000)
#   6. apps/web              (Vite    :5173)  the cloud SPA
#   7. apps/selfhost-console (Vite    :5273)  the self-host console, side by side
#
# Steps 6 and 7 run the two front ends against the SAME local api (:4000) so the
# cloud SPA and the self-host console can be compared visually from one command
# (CON-104 visual parity). The console SOFT-FAILS: if it does not come up it warns
# and the rest of the stack keeps running (the api/web are the hard dependency).
#
# IMPORTANT: the Postgres image MUST be `pgvector/pgvector:pg16`. The brain
# schema (@connectai/database) declares `Embedding.vector vector(1024)` and an
# HNSW index; vanilla `postgres:16` lacks the `vector` extension and the
# migration WILL fail with `type "vector" does not exist`. Do not swap it.
#
# Infisical provisioning is IDEMPOTENT (skipped when creds already live in
# .env.local) and SOFT-FAILS (warns + continues if the `latest` image's API
# shape differs). The api boots on the ENCRYPTION_SECRET dev fallback either
# way, so a missing Infisical identity never blocks the stack.
#
# There are no START_* opt-out flags: every component always starts. Press
# Ctrl+C (or SIGTERM) and the EXIT trap removes the three containers and kills
# the api/web dev servers.
#
# DEMO SEED (M8-4, opt-in, DEFAULT OFF): the lean seed (workspace + owner +
# connector catalog + emulator user) ALWAYS runs. The DEMO seed (a placeholder
# GMAIL connection + demo BrainFacts + a pending ProposedAction in
# wsp_seed_default) is OPT-IN behind COBRAIN_SEED_DEMO=1. It is off by default so
# a real in-browser connect on the default workspace starts PRISTINE: a real
# Gmail connect is not shadowed by a placeholder connection, and a real /query is
# not polluted by demo facts. Enable it only for the demo / the M5b founder-loop
# e2e:
#
#   COBRAIN_SEED_DEMO=1 npm run dev:stack
#
# (The founder-loop + functional e2e scripts run `db:seed:demo` explicitly, so
# they get their fixtures regardless of this toggle.)
# ===========================================================================

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
ROOT_DIR="$(cd "${SCRIPT_DIR}/../.." && pwd)"
cd "${ROOT_DIR}"

ENV_FILE="${ROOT_DIR}/.env.local"

# Container names + ports (the stack we own).
PG_CONTAINER="cobrain-postgres"
REDIS_CONTAINER="cobrain-redis"
INFISICAL_CONTAINER="cobrain-infisical"
PG_PORT=5432
REDIS_PORT=6379
INFISICAL_PORT=8082
API_PORT="${API_PORT:-4000}"
WEB_PORT="${WEB_PORT:-5173}"
# The self-host console (apps/selfhost-console) runs side by side with apps/web
# on its own port. CORS on the api already allows :5273 (see .env.local / the api
# CORS allowlist), so keep this in sync if you override it.
CONSOLE_PORT="${CONSOLE_PORT:-5273}"

# Local inference (F3 chokepoint). Defaults mirror .env.local.example so the
# brain runs against a local Ollama instance with no Anthropic key. The
# .env.local values (loaded below) override these if present.
COBRAIN_INFERENCE_PROVIDER="${COBRAIN_INFERENCE_PROVIDER:-ollama}"
# S3: arm the self-host inference guard in dev when the provider is a self-host
# signal (ollama/byo), so apps/api + loop-svc pass assertDeploymentInferenceCoherent()
# and dev:stack boots. A dev testing the hosted gateway sets a non-selfhost provider
# and can leave COBRAIN_DEPLOYMENT_MODE unset (defaults cloud).
if [[ "${COBRAIN_INFERENCE_PROVIDER}" == "ollama" || "${COBRAIN_INFERENCE_PROVIDER}" == "byo" ]]; then
  COBRAIN_DEPLOYMENT_MODE="${COBRAIN_DEPLOYMENT_MODE:-selfhost}"
fi
OLLAMA_BASE_URL="${OLLAMA_BASE_URL:-http://localhost:11434}"
OLLAMA_MODEL="${OLLAMA_MODEL:-qwen3.5:latest}"

# NODE_ENV MUST be an explicit dev value for the dev backdoors below to arm.
# The app code is FAIL-CLOSED (default-deny): isNonProdEnv() is true ONLY when
# NODE_ENV is exactly 'development' or 'test'. An unset/unknown NODE_ENV is
# treated as production, which (a) disarms the dev auth/act shims AND (b) makes
# buildServer THROW at boot because the backdoor env vars below are set. So we
# pin NODE_ENV=development for the whole local stack.
NODE_ENV="${NODE_ENV:-development}"

# stage/queryable-demo: local-dev connector-stub knob so the approve -> ledger
# e2e is reachable WITHOUT a real Google account. It is HARD-GATED (fail-closed)
# in the app code; it arms ONLY when NODE_ENV is exactly 'development'/'test'
# (set above):
#   - COBRAIN_DEV_STUB_ACT=1: the connector act is a dry-run stub returning
#     SUCCESS (no real send), so approve -> EXECUTED -> ledger completes.
# Auth has NO dev knob: identity is ALWAYS verified through Firebase, against
# the local Auth emulator started below.
COBRAIN_DEV_STUB_ACT="${COBRAIN_DEV_STUB_ACT:-1}"

# Firebase Auth emulator (the genuine verifyIdToken path in local dev). The API
# verifies emulator-signed tokens; there is no auth bypass. The emulator binary
# needs a JRE to RUN (firebase-tools installs without one); start_firebase_auth_emulator
# below degrades gracefully (warns, non-fatal) when java is absent.
FIREBASE_PROJECT_ID="${FIREBASE_PROJECT_ID:-demo-cobrain}"
FIREBASE_AUTH_EMULATOR_PORT="${FIREBASE_AUTH_EMULATOR_PORT:-9099}"
FIREBASE_AUTH_EMULATOR_HOST_VALUE="127.0.0.1:${FIREBASE_AUTH_EMULATOR_PORT}"
# Log file + PID for the background emulator (cleaned up by the trap).
FIREBASE_EMULATOR_LOG="${ROOT_DIR}/.firebase-emulator.log"
FIREBASE_EMULATOR_PID=""

DB_NAME=cobrain_dev
DB_PASSWORD=postgres
# Infisical gets its OWN database in the same Postgres instance. It runs its own
# migrations into `public`, so it must NOT share cobrain_dev or `prisma migrate
# deploy` fails with P3005 (schema not empty).
INFISICAL_DB_NAME=infisical

# Child dev-server PIDs (filled in as we start them, cleaned up by the trap).
API_PID=""
WEB_PID=""
CONSOLE_PID=""

# Local Stripe billing mock (scripts/test/stripe-mock-server.js). Defaults are
# safe dummies: any secret key works against the mock, and the webhook secret is
# the HMAC key the mock signs with AND the api verifies with (they MUST match).
# STRIPE_API_BASE is filled in by start_stripe_mock once it binds a port; the api
# (and loop-svc) point the Stripe SDK at the mock through it. .env.local overrides
# any of these (e.g. a real sandbox key + a `stripe listen` whsec_).
STRIPE_SECRET_KEY="${STRIPE_SECRET_KEY:-sk_test_local_dev_mock}"
STRIPE_WEBHOOK_SECRET="${STRIPE_WEBHOOK_SECRET:-whsec_local}"
STRIPE_PRICE_ID="${STRIPE_PRICE_ID:-price_local_dev}"
STRIPE_WEBHOOK_URL="${STRIPE_WEBHOOK_URL:-http://localhost:${API_PORT}/billing/webhook}"
STRIPE_MOCK_DIR=""
STRIPE_MOCK_PID=""

# ---------------------------------------------------------------------------
# load_env_if_present: minimal .env parser. Exports KEY=VALUE lines, ignoring
# blanks/comments, stripping surrounding quotes. Distilled from crew's
# load_env_if_present (lines 9-29).
# ---------------------------------------------------------------------------
load_env_if_present() {
  local file_path="$1"
  [[ -f "${file_path}" ]] || return 0
  while IFS= read -r line || [[ -n "${line}" ]]; do
    line="${line#"${line%%[![:space:]]*}"}"
    [[ -z "${line}" ]] && continue
    [[ "${line}" == \#* ]] && continue
    [[ "${line}" != *"="* ]] && continue
    local key="${line%%=*}"
    local value="${line#*=}"
    key="${key%"${key##*[![:space:]]}"}"
    # A line beginning with `=` yields an empty key; `export "=value"` aborts
    # under `set -e`. Skip such malformed lines.
    [[ -z "${key}" ]] && continue
    value="${value#"${value%%[![:space:]]*}"}"
    value="${value%"${value##*[![:space:]]}"}"
    if [[ "${value}" =~ ^\".*\"$ ]]; then value="${value:1:${#value}-2}"
    elif [[ "${value}" =~ ^\'.*\'$ ]]; then value="${value:1:${#value}-2}"; fi
    export "${key}=${value}"
  done <"${file_path}"
}

# ---------------------------------------------------------------------------
# kill_stale_stack: free every port the stack uses by killing listeners and
# removing any leftover connectai-* containers from a previous (crashed) run.
# ---------------------------------------------------------------------------
kill_stale_stack() {
  echo "==> Clearing stale processes + containers"
  if command -v lsof >/dev/null 2>&1; then
    for port in "${API_PORT}" "${WEB_PORT}" "${CONSOLE_PORT}" "${PG_PORT}" "${REDIS_PORT}" "${INFISICAL_PORT}"; do
      lsof -tiTCP:"${port}" -sTCP:LISTEN 2>/dev/null | xargs -r kill -9 >/dev/null 2>&1 || true
    done
  fi
  docker rm -f "${PG_CONTAINER}" "${REDIS_CONTAINER}" "${INFISICAL_CONTAINER}" >/dev/null 2>&1 || true
}

require_docker() {
  if ! command -v docker >/dev/null 2>&1; then
    echo "ERROR: docker is required for dev:stack but was not found on PATH." >&2
    exit 1
  fi
}

# ---------------------------------------------------------------------------
# start_postgres: pgvector/pgvector:pg16 (MANDATORY, see header). Waits on
# pg_isready before returning.
# ---------------------------------------------------------------------------
start_postgres() {
  echo "==> Starting Postgres (pgvector/pgvector:pg16) on :${PG_PORT}"
  docker run -d \
    --name "${PG_CONTAINER}" \
    -e POSTGRES_PASSWORD="${DB_PASSWORD}" \
    -e POSTGRES_DB="${DB_NAME}" \
    -p "${PG_PORT}:5432" \
    pgvector/pgvector:pg16 >/dev/null

  local attempt=0
  until docker exec "${PG_CONTAINER}" pg_isready -U postgres >/dev/null 2>&1; do
    attempt=$((attempt + 1))
    if [[ ${attempt} -ge 60 ]]; then
      echo "ERROR: Postgres did not become ready in time." >&2
      exit 1
    fi
    sleep 1
  done

  # Dedicated database for Infisical so it never pollutes cobrain_dev (P3005).
  docker exec "${PG_CONTAINER}" psql -U postgres -tc \
    "SELECT 1 FROM pg_database WHERE datname='${INFISICAL_DB_NAME}'" 2>/dev/null | grep -q 1 \
    || docker exec "${PG_CONTAINER}" createdb -U postgres "${INFISICAL_DB_NAME}" >/dev/null 2>&1 || true
  echo "    postgres: ready (databases ${DB_NAME}, ${INFISICAL_DB_NAME})"
}

# ---------------------------------------------------------------------------
# start_redis: plain redis:7-alpine.
# ---------------------------------------------------------------------------
start_redis() {
  echo "==> Starting Redis (redis:7-alpine) on :${REDIS_PORT}"
  docker run -d \
    --name "${REDIS_CONTAINER}" \
    -p "${REDIS_PORT}:6379" \
    redis:7-alpine >/dev/null

  local attempt=0
  until docker exec "${REDIS_CONTAINER}" redis-cli ping 2>/dev/null | grep -q PONG; do
    attempt=$((attempt + 1))
    if [[ ${attempt} -ge 15 ]]; then
      echo "ERROR: Redis did not become ready in time." >&2
      exit 1
    fi
    sleep 1
  done
  echo "    redis: ready"
}

# ---------------------------------------------------------------------------
# _jv: extract a dot-path value from a JSON string on stdin (crew's helper).
#   _jv "parent.child" <<< "${json}"
# ---------------------------------------------------------------------------
_jv() {
  python3 -c "
import json,sys
try:
    d=json.load(sys.stdin)
    for k in '$1'.split('.'):
        d=d[k] if isinstance(d,dict) and k in d else ''
    print(d or '')
except Exception:
    print('')
"
}

# ---------------------------------------------------------------------------
# _persist_env: upsert KEY=VALUE into .env.local so re-runs skip provisioning.
# ---------------------------------------------------------------------------
_persist_env() {
  local k="$1" v="$2"
  touch "${ENV_FILE}"
  if grep -q "^${k}=" "${ENV_FILE}" 2>/dev/null; then
    # Escape sed replacement metacharacters in the value so `&`, `#` (our
    # delimiter), and `\` are written literally instead of being interpreted.
    local esc_v
    esc_v=$(printf '%s' "${v}" | sed 's/[&#\\]/\\&/g')
    sed -i "s#^${k}=.*#${k}=${esc_v}#" "${ENV_FILE}"
  else
    printf '%s=%s\n' "${k}" "${v}" >>"${ENV_FILE}"
  fi
}

# ---------------------------------------------------------------------------
# provision_infisical_identity: admin signup -> project -> machine identity ->
# attach -> universal-auth -> client secret. Exports INFISICAL_* and persists
# them to .env.local. IDEMPOTENT (skips when creds exist) + SOFT-FAIL (warns
# and returns on any unexpected API shape). Distilled from crew lines 253-398.
# ---------------------------------------------------------------------------
provision_infisical_identity() {
  if [[ -n "${INFISICAL_CLIENT_ID:-}" && -n "${INFISICAL_CLIENT_SECRET:-}" && -n "${INFISICAL_PROJECT_ID:-}" ]]; then
    echo "    infisical: using existing credentials (${INFISICAL_CLIENT_ID:0:8}...)"
    return
  fi
  if ! command -v python3 >/dev/null 2>&1; then
    echo "    WARNING: python3 not found, skipping Infisical provisioning (api uses ENCRYPTION_SECRET fallback)"
    return
  fi

  local base_url="${INFISICAL_SITE_URL}"
  echo "==> Provisioning Infisical machine identity"

  local admin_password
  admin_password="$(openssl rand -base64 18 | tr -d '=/+')"

  # 1. admin signup (initial super-admin + org)
  local signup_resp token org_id
  signup_resp="$(curl -sf -X POST "${base_url}/api/v1/auth/admin/signup" \
    -H "Content-Type: application/json" \
    -d "{\"email\":\"admin@cobrain.local\",\"firstName\":\"ConnectAI\",\"lastName\":\"Admin\",\"password\":\"${admin_password}\",\"organizationName\":\"connectai-dev\"}" \
    2>/dev/null || true)"
  token="$(echo "${signup_resp}" | _jv "token")"
  org_id="$(echo "${signup_resp}" | _jv "organization.id")"
  if [[ -z "${token}" ]]; then
    echo "    WARNING: Infisical admin signup returned no token, soft-failing (api uses ENCRYPTION_SECRET fallback)"
    echo "    (response: ${signup_resp:0:200})"
    return
  fi

  # 2. create project
  local proj_resp workspace_id
  proj_resp="$(curl -sf -X POST "${base_url}/api/v2/workspace" \
    -H "Content-Type: application/json" -H "Authorization: Bearer ${token}" \
    -d "{\"workspaceName\":\"connectai-dev\",\"organizationId\":\"${org_id}\"}" \
    2>/dev/null || true)"
  workspace_id="$(echo "${proj_resp}" | _jv "workspace.id")"
  [[ -z "${workspace_id}" ]] && workspace_id="$(echo "${proj_resp}" | _jv "id")"
  if [[ -z "${workspace_id}" ]]; then
    echo "    WARNING: could not create Infisical project, soft-failing"
    return
  fi

  # 3. create machine identity
  local id_resp identity_id
  id_resp="$(curl -sf -X POST "${base_url}/api/v1/identities" \
    -H "Content-Type: application/json" -H "Authorization: Bearer ${token}" \
    -d "{\"name\":\"connectai-dev-app\",\"organizationId\":\"${org_id}\",\"role\":\"admin\"}" \
    2>/dev/null || true)"
  identity_id="$(echo "${id_resp}" | _jv "identity.id")"
  [[ -z "${identity_id}" ]] && identity_id="$(echo "${id_resp}" | _jv "id")"
  if [[ -z "${identity_id}" ]]; then
    echo "    WARNING: could not create machine identity, soft-failing"
    return
  fi

  # 4. attach identity to project
  curl -sf -X POST "${base_url}/api/v1/workspace/${workspace_id}/identity-memberships/${identity_id}" \
    -H "Content-Type: application/json" -H "Authorization: Bearer ${token}" \
    -d '{"role":"admin"}' >/dev/null 2>&1 || true

  # 5. enroll universal auth
  local ua_resp client_id
  ua_resp="$(curl -sf -X POST "${base_url}/api/v1/auth/universal-auth/identities/${identity_id}" \
    -H "Content-Type: application/json" -H "Authorization: Bearer ${token}" \
    -d '{"accessTokenTTL":2592000,"accessTokenMaxTTL":2592000,"clientSecretTrustedIps":[{"ipAddress":"0.0.0.0/0"},{"ipAddress":"::/0"}],"accessTokenTrustedIps":[{"ipAddress":"0.0.0.0/0"},{"ipAddress":"::/0"}]}' \
    2>/dev/null || true)"
  client_id="$(echo "${ua_resp}" | _jv "identityUniversalAuth.clientId")"
  [[ -z "${client_id}" ]] && client_id="${identity_id}"

  # 6. create client secret
  local cs_resp client_secret
  cs_resp="$(curl -sf -X POST "${base_url}/api/v1/auth/universal-auth/identities/${identity_id}/client-secrets" \
    -H "Content-Type: application/json" -H "Authorization: Bearer ${token}" \
    -d '{"description":"dev","numUsesLimit":0,"ttl":0}' \
    2>/dev/null || true)"
  client_secret="$(echo "${cs_resp}" | _jv "clientSecret")"
  [[ -z "${client_secret}" ]] && client_secret="$(echo "${cs_resp}" | _jv "data.clientSecret")"
  if [[ -z "${client_secret}" ]]; then
    echo "    WARNING: could not create client secret, soft-failing"
    return
  fi

  export INFISICAL_CLIENT_ID="${client_id}"
  export INFISICAL_CLIENT_SECRET="${client_secret}"
  export INFISICAL_PROJECT_ID="${workspace_id}"
  export INFISICAL_ENVIRONMENT="dev"

  _persist_env "INFISICAL_CLIENT_ID" "${client_id}"
  _persist_env "INFISICAL_CLIENT_SECRET" "${client_secret}"
  _persist_env "INFISICAL_PROJECT_ID" "${workspace_id}"
  _persist_env "INFISICAL_SITE_URL" "${base_url}"
  _persist_env "INFISICAL_ENVIRONMENT" "dev"

  echo "    infisical: provisioned machine identity ${client_id}"
}

# ---------------------------------------------------------------------------
# start_infisical: container reaches Postgres/Redis via host.docker.internal
# (--add-host maps it to the host gateway on Linux + macOS). Waits on
# /api/status, then provisions a machine identity.
# ---------------------------------------------------------------------------
start_infisical() {
  echo "==> Starting Infisical on :${INFISICAL_PORT}"
  local site_url="http://localhost:${INFISICAL_PORT}"
  local db_url="postgresql://postgres:${DB_PASSWORD}@host.docker.internal:${PG_PORT}/${INFISICAL_DB_NAME}"
  local redis_url="redis://host.docker.internal:${REDIS_PORT}"

  docker run -d \
    --name "${INFISICAL_CONTAINER}" \
    -p "${INFISICAL_PORT}:8080" \
    --add-host=host.docker.internal:host-gateway \
    -e ENCRYPTION_KEY="$(openssl rand -hex 16)" \
    -e AUTH_SECRET="$(openssl rand -base64 24)" \
    -e DB_CONNECTION_URI="${db_url}" \
    -e REDIS_URL="${redis_url}" \
    -e SITE_URL="${site_url}" \
    infisical/infisical:latest >/dev/null

  echo "==> Waiting for Infisical /api/status"
  local attempt=0
  until curl -sf "${site_url}/api/status" >/dev/null 2>&1; do
    attempt=$((attempt + 1))
    if [[ ${attempt} -ge 90 ]]; then
      echo "    WARNING: Infisical did not become ready, soft-failing (api uses ENCRYPTION_SECRET fallback)"
      return
    fi
    sleep 1
  done
  export INFISICAL_SITE_URL="${site_url}"
  echo "    infisical: ${INFISICAL_SITE_URL}"
  provision_infisical_identity
}

# ---------------------------------------------------------------------------
# start_firebase_auth_emulator: start the Firebase Auth emulator (the genuine
# verifyIdToken path) so authed routes work in local dev without a real Firebase
# project. DEGRADES GRACEFULLY: the emulator binary needs a JRE to run, which is
# not always present. If `java` is missing we WARN clearly and continue WITHOUT
# exporting FIREBASE_AUTH_EMULATOR_HOST, so the api does not try to verify tokens
# against a dead emulator (authed routes cleanly 401 until a JRE is installed).
# When java IS present: start the emulator in the background (logging to a file),
# wait for :PORT, export FIREBASE_AUTH_EMULATOR_HOST, then seed the emulator user.
# ---------------------------------------------------------------------------
start_firebase_auth_emulator() {
  echo "==> Starting Firebase Auth emulator (:${FIREBASE_AUTH_EMULATOR_PORT})"
  if ! command -v java >/dev/null 2>&1; then
    echo "    WARNING: the Firebase Auth emulator needs a JRE: run"
    echo "             \`sudo apt-get install -y default-jre\`, then re-run \`npm run dev:stack\`."
    echo "             Authed routes (/query, /workspaces, /proposals) will 401 until then."
    echo "             The rest of the stack will start normally."
    # Do NOT leave FIREBASE_AUTH_EMULATOR_HOST set: with no emulator the api must
    # not point its verifyIdToken at a dead host. .env.local may have exported it
    # (the load step runs first), so actively UNSET it here. Authed routes then
    # fail clearly (verifyIdToken cannot reach a missing prod cert either, so the
    # cleanest local state is "no emulator host" -> swallowed 401).
    unset FIREBASE_AUTH_EMULATOR_HOST
    return 0
  fi

  export FIREBASE_PROJECT_ID
  : >"${FIREBASE_EMULATOR_LOG}"
  npx --yes firebase-tools emulators:start --only auth --project "${FIREBASE_PROJECT_ID}" \
    >"${FIREBASE_EMULATOR_LOG}" 2>&1 &
  FIREBASE_EMULATOR_PID="$!"

  local attempt=0
  until curl -sf "http://${FIREBASE_AUTH_EMULATOR_HOST_VALUE}/" >/dev/null 2>&1; do
    if ! kill -0 "${FIREBASE_EMULATOR_PID}" >/dev/null 2>&1; then
      echo "    WARNING: the Firebase Auth emulator exited before becoming ready."
      echo "             (see ${FIREBASE_EMULATOR_LOG}); authed routes will 401."
      FIREBASE_EMULATOR_PID=""
      return 0
    fi
    attempt=$((attempt + 1))
    if [[ ${attempt} -ge 60 ]]; then
      echo "    WARNING: the Firebase Auth emulator did not become ready in time."
      echo "             (see ${FIREBASE_EMULATOR_LOG}); authed routes will 401."
      return 0
    fi
    sleep 1
  done

  export FIREBASE_AUTH_EMULATOR_HOST="${FIREBASE_AUTH_EMULATOR_HOST_VALUE}"
  # Client-side (Vite SPA) Firebase config. The web AuthContext reads these
  # VITE_FIREBASE_* vars and calls connectAuthEmulator ONLY when the emulator host
  # is set, so the SPA signs in against the emulator instead of real Firebase
  # (which rejects the placeholder apiKey with auth/api-key-not-valid). Vite
  # exposes VITE_-prefixed vars from process.env to import.meta.env, so exporting
  # them here (before start_web) is enough; no .env file needed. This mirrors the
  # api's FIREBASE_AUTH_EMULATOR_HOST export above and is gated on the emulator
  # being up, so the no-JRE path leaves them unset and the SPA degrades the same
  # way the api does (authed routes 401, no false emulator connection attempt).
  export VITE_FIREBASE_AUTH_EMULATOR_HOST="${FIREBASE_AUTH_EMULATOR_HOST_VALUE}"
  export VITE_FIREBASE_PROJECT_ID="${FIREBASE_PROJECT_ID}"
  export VITE_FIREBASE_API_KEY="${VITE_FIREBASE_API_KEY:-demo-emulator-key}"
  echo "    firebase-auth: http://${FIREBASE_AUTH_EMULATOR_HOST_VALUE} ready"

  # Bootstrap the emulator with the seeded owner (uid must match the seeded DB
  # User.authSubjectId) so verifyIdToken resolves to the seeded workspace owner.
  echo "==> Seeding Firebase Auth emulator user (uid=dev-owner-subject)"
  if FIREBASE_AUTH_EMULATOR_HOST="${FIREBASE_AUTH_EMULATOR_HOST_VALUE}" \
     FIREBASE_PROJECT_ID="${FIREBASE_PROJECT_ID}" \
     npx tsx "${SCRIPT_DIR}/seed-emulator-user.ts"; then
    echo "    firebase-auth: emulator user ready"
  else
    echo "    WARNING: seeding the emulator user failed; authed routes may 401."
  fi
}

# ---------------------------------------------------------------------------
# run_database: generate the (gitignored) Prisma client, then migrate + seed.
# Generate runs FIRST because apps/api imports @connectai/database, whose client
# lives in src/generated (not committed) and must exist locally.
# ---------------------------------------------------------------------------
run_database() {
  echo "==> Generating Prisma client (@connectai/database)"
  npm run db:generate -w @connectai/database
  echo "==> Applying migrations (prisma migrate deploy)"
  npm run db:migrate -w @connectai/database
  echo "==> Seeding database (lean seed)"
  npm run db:seed -w @connectai/database
  # M8-4: the demo seed is OPT-IN (default off) so the default workspace starts
  # pristine for a real connect. Enable with COBRAIN_SEED_DEMO=1.
  if [[ "${COBRAIN_SEED_DEMO:-0}" == "1" ]]; then
    echo "==> Seeding database (demo seed: brain facts + connected account + pending proposal) [COBRAIN_SEED_DEMO=1]"
    npm run db:seed:demo -w @connectai/database
  else
    echo "==> Skipping demo seed (default; set COBRAIN_SEED_DEMO=1 to enable). Default workspace starts pristine."
  fi
}

# ---------------------------------------------------------------------------
# start_api / start_web: launch the dev servers in the background, wait for the
# health endpoints.
# ---------------------------------------------------------------------------
# ---------------------------------------------------------------------------
# start_stripe_mock: launch the local Stripe API mock (no Docker, pure node) on
# an ephemeral port, then export STRIPE_API_BASE so the api's Stripe SDK talks to
# it instead of api.stripe.com. The mock signs checkout webhooks with
# STRIPE_WEBHOOK_SECRET and POSTs them to STRIPE_WEBHOOK_URL (the api's
# /billing/webhook), which verifies with the same secret. Must run BEFORE
# start_api so the api child inherits STRIPE_API_BASE.
# ---------------------------------------------------------------------------
start_stripe_mock() {
  echo "==> Starting Stripe mock (billing)"
  STRIPE_MOCK_DIR="$(mktemp -d)"
  local port_file="${STRIPE_MOCK_DIR}/.port"
  STRIPE_MOCK_DIR="${STRIPE_MOCK_DIR}" \
    STRIPE_WEBHOOK_URL="${STRIPE_WEBHOOK_URL}" \
    STRIPE_WEBHOOK_SECRET="${STRIPE_WEBHOOK_SECRET}" \
    STRIPE_PRICE_ID="${STRIPE_PRICE_ID}" \
    node "${ROOT_DIR}/scripts/test/stripe-mock-server.js" >"${port_file}" &
  STRIPE_MOCK_PID="$!"
  local attempt=0
  while [[ ${attempt} -lt 40 ]]; do
    if ! kill -0 "${STRIPE_MOCK_PID}" >/dev/null 2>&1; then
      echo "ERROR: Stripe mock exited before binding a port." >&2
      exit 1
    fi
    [[ -s "${port_file}" ]] && break
    sleep 0.1
    attempt=$((attempt + 1))
  done
  local mock_port
  mock_port="$(head -n1 "${port_file}" | tr -d '[:space:]')"
  if [[ -z "${mock_port}" ]]; then
    echo "ERROR: Stripe mock did not report a port in time." >&2
    exit 1
  fi
  export STRIPE_API_BASE="http://127.0.0.1:${mock_port}/v1"
  echo "    stripe mock: ${STRIPE_API_BASE} (webhook -> ${STRIPE_WEBHOOK_URL})"
}

start_api() {
  echo "==> Starting apps/api (Fastify :${API_PORT})"
  API_PORT="${API_PORT}" npm run dev -w @connectai/api &
  API_PID="$!"
  local attempt=0
  until curl -sf "http://localhost:${API_PORT}/health" >/dev/null 2>&1; do
    if ! kill -0 "${API_PID}" >/dev/null 2>&1; then
      echo "ERROR: apps/api exited before becoming healthy." >&2
      exit 1
    fi
    attempt=$((attempt + 1))
    if [[ ${attempt} -ge 60 ]]; then
      echo "ERROR: apps/api did not pass /health in time." >&2
      exit 1
    fi
    sleep 1
  done
  echo "    api: http://localhost:${API_PORT}/health ok"
}

start_web() {
  echo "==> Starting apps/web (Vite :${WEB_PORT})"
  npm run dev -w @connectai/web &
  WEB_PID="$!"
  local attempt=0
  until curl -sf "http://localhost:${WEB_PORT}" >/dev/null 2>&1; do
    if ! kill -0 "${WEB_PID}" >/dev/null 2>&1; then
      echo "ERROR: apps/web exited before serving." >&2
      exit 1
    fi
    attempt=$((attempt + 1))
    if [[ ${attempt} -ge 60 ]]; then
      echo "ERROR: apps/web did not serve in time." >&2
      exit 1
    fi
    sleep 1
  done
  echo "    web: http://localhost:${WEB_PORT} ok"
}

# ---------------------------------------------------------------------------
# start_console: launch the self-host console (apps/selfhost-console) Vite dev
# server alongside apps/web, pointed at the same local api. SOFT-FAIL by design:
# the console is a secondary front end for visual parity (CON-104), not a hard
# dependency, so if it fails to come up we WARN and RETURN (we do NOT exit and
# kill the rest of the stack), matching the soft-fail style of Infisical / the
# Firebase emulator / Ollama. VITE_API_BASE_URL is exported so the console talks
# to THIS stack's api even when API_PORT is overridden (it defaults to :4000).
# ---------------------------------------------------------------------------
start_console() {
  echo "==> Starting apps/selfhost-console (Vite :${CONSOLE_PORT})"
  VITE_API_BASE_URL="http://localhost:${API_PORT}" \
    npm run dev -w @connectai/selfhost-console -- --port "${CONSOLE_PORT}" &
  CONSOLE_PID="$!"
  local attempt=0
  until curl -sf "http://localhost:${CONSOLE_PORT}" >/dev/null 2>&1; do
    if ! kill -0 "${CONSOLE_PID}" >/dev/null 2>&1; then
      echo "    WARNING: the self-host console exited before serving; continuing without it."
      echo "             (the rest of the stack is unaffected; run \`npm run dev -w @connectai/selfhost-console\` to debug)"
      CONSOLE_PID=""
      return 0
    fi
    attempt=$((attempt + 1))
    if [[ ${attempt} -ge 60 ]]; then
      echo "    WARNING: the self-host console did not serve in time; continuing without it."
      return 0
    fi
    sleep 1
  done
  echo "    console: http://localhost:${CONSOLE_PORT} ok"
}

# ---------------------------------------------------------------------------
# cleanup: trapped on EXIT/INT/TERM. Kills the dev servers and removes the
# three containers so the next run starts clean.
# ---------------------------------------------------------------------------
# Recursively kill a process and all of its descendants. API_PID/WEB_PID are
# the `npm run dev` wrappers; their tsx/node/vite grandchildren (which hold the
# ports, and which tsx-watch would otherwise respawn) must be killed too.
_kill_tree() {
  local pid="$1"
  [[ -z "${pid}" ]] && return 0
  local child
  for child in $(pgrep -P "${pid}" 2>/dev/null); do
    _kill_tree "${child}"
  done
  kill -9 "${pid}" >/dev/null 2>&1 || true
}

cleanup() {
  # The trap fires on both INT and EXIT; the sentinel makes cleanup idempotent
  # so the banner prints only once.
  [[ -n "${_CLEANED:-}" ]] && return 0
  _CLEANED=1
  echo ""
  echo "==> Cleaning up dev stack"
  _kill_tree "${API_PID}"
  _kill_tree "${WEB_PID}"
  _kill_tree "${CONSOLE_PID}"
  _kill_tree "${FIREBASE_EMULATOR_PID}"
  _kill_tree "${STRIPE_MOCK_PID}"
  # Belt-and-suspenders: free the emulator port too (firebase-tools spawns a
  # Java child that can outlive the npx wrapper PID).
  lsof -tiTCP:"${FIREBASE_AUTH_EMULATOR_PORT}" -sTCP:LISTEN 2>/dev/null | xargs -r kill -9 >/dev/null 2>&1 || true
  # Belt-and-suspenders: free the dev-server ports directly in case anything
  # was reparented away from the captured PIDs (same sweep as kill_stale_stack).
  for port in "${API_PORT}" "${WEB_PORT:-5173}" "${CONSOLE_PORT:-5273}"; do
    lsof -tiTCP:"${port}" -sTCP:LISTEN 2>/dev/null | xargs -r kill -9 >/dev/null 2>&1 || true
  done
  docker rm -f "${PG_CONTAINER}" "${REDIS_CONTAINER}" "${INFISICAL_CONTAINER}" >/dev/null 2>&1 || true
  echo "    stopped containers + dev servers"
}

# ---------------------------------------------------------------------------
# check_ollama: NON-FATAL local-inference health probe. When the provider is
# `ollama`, curl the instance's /api/tags. If it is down, WARN loudly (local
# inference will fail until `ollama serve` is running) but DO NOT abort the
# stack: the rest of the dev environment is still useful, and the developer
# may start Ollama after the stack is up.
# ---------------------------------------------------------------------------
check_ollama() {
  if [[ "${COBRAIN_INFERENCE_PROVIDER}" != "ollama" ]]; then
    echo "==> Inference provider: ${COBRAIN_INFERENCE_PROVIDER} (skipping Ollama check)"
    return 0
  fi
  echo "==> Checking local Ollama (${OLLAMA_BASE_URL})"
  if curl -sf "${OLLAMA_BASE_URL}/api/tags" >/dev/null 2>&1; then
    echo "    ollama: reachable (model ${OLLAMA_MODEL})"
  else
    echo "    WARNING: Ollama is NOT reachable at ${OLLAMA_BASE_URL}."
    echo "             COBRAIN_INFERENCE_PROVIDER=ollama, so LOCAL INFERENCE WILL FAIL"
    echo "             until you start it (\`ollama serve\` and \`ollama pull ${OLLAMA_MODEL}\`)."
    echo "             The rest of the stack will start normally."
  fi
}

print_summary() {
  echo ""
  echo "  +---------------------------------------------------------------+"
  echo "  |  ConnectAI local dev stack is up                                |"
  echo "  +---------------------------------------------------------------+"
  echo "    api (Fastify):   http://localhost:${API_PORT}      (/health)"
  echo "    web (Vite):      http://localhost:${WEB_PORT}        (cloud SPA)"
  if [[ -n "${CONSOLE_PID:-}" ]]; then
    echo "    console (Vite):  http://localhost:${CONSOLE_PORT}        (self-host console)"
  else
    echo "    console (Vite):  (soft-failed; \`npm run dev -w @connectai/selfhost-console\` to debug)"
  fi
  echo "    postgres:        postgresql://postgres:****@127.0.0.1:${PG_PORT}/${DB_NAME}"
  echo "    redis:           redis://127.0.0.1:${REDIS_PORT}"
  echo "    stripe mock:     ${STRIPE_API_BASE:-(not started)}"
  echo "    infisical:       ${INFISICAL_SITE_URL:-(soft-failed; ENCRYPTION_SECRET fallback)}"
  if [[ -n "${FIREBASE_AUTH_EMULATOR_HOST:-}" ]]; then
    echo "    firebase-auth:   http://${FIREBASE_AUTH_EMULATOR_HOST}  (emulator; verifyIdToken)"
  else
    echo "    firebase-auth:   (not running; needs a JRE: \`sudo apt-get install -y default-jre\`. authed routes 401)"
  fi
  if [[ "${COBRAIN_INFERENCE_PROVIDER}" == "ollama" ]]; then
    echo "    inference:       ollama @ ${OLLAMA_BASE_URL} (${OLLAMA_MODEL})"
  else
    echo "    inference:       ${COBRAIN_INFERENCE_PROVIDER} (Anthropic-direct; needs ANTHROPIC_API_KEY)"
  fi
  echo ""
  echo "  Press Ctrl+C to stop (containers + dev servers are torn down)."
  echo ""
}

main() {
  require_docker
  load_env_if_present "${ENV_FILE}"
  kill_stale_stack
  trap cleanup EXIT INT TERM

  start_postgres
  start_redis
  start_infisical

  # Export the inference env so apps/api (and any child it spawns) inherit the
  # provider selection. The api's @connectai/inference chokepoint reads these.
  # Also export the hard-gated local-dev act knob + the Firebase project id (the
  # auth emulator branch in firebase-admin reads FIREBASE_PROJECT_ID).
  export COBRAIN_INFERENCE_PROVIDER COBRAIN_DEPLOYMENT_MODE OLLAMA_BASE_URL OLLAMA_MODEL
  export NODE_ENV COBRAIN_DEV_STUB_ACT FIREBASE_PROJECT_ID
  check_ollama

  export DATABASE_URL="postgresql://postgres:${DB_PASSWORD}@127.0.0.1:${PG_PORT}/${DB_NAME}"
  run_database

  # Start the auth emulator BEFORE the api so the api boots with FIREBASE_AUTH_EMULATOR_HOST
  # exported and the emulator reachable. Non-fatal when java is absent (warns + continues).
  start_firebase_auth_emulator

  # Billing: start the Stripe mock and export the Stripe env so the api child (and
  # any loop-svc) inherit the secret key, webhook secret, price id, and the mock
  # base URL (STRIPE_API_BASE, set by start_stripe_mock).
  start_stripe_mock
  export STRIPE_SECRET_KEY STRIPE_WEBHOOK_SECRET STRIPE_PRICE_ID STRIPE_API_BASE

  start_api
  start_web
  # Step 7: the self-host console, side by side with apps/web on :5273. Soft-fail
  # (warns + continues), so it never blocks the rest of the stack.
  start_console

  print_summary
  wait
}

main "$@"
