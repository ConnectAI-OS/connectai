#!/usr/bin/env bash
# Provision an Infisical machine identity for a ConnectAI self-host stack, then
# write INFISICAL_CLIENT_ID / INFISICAL_CLIENT_SECRET / INFISICAL_PROJECT_ID into
# deploy/selfhost/.env so the api + loop-svc can read credentials from the vault.
#
# Run ONCE, after the infisical container is healthy:
#   docker compose -f docker-compose.selfhost.yml up -d infisical
#   ./scripts/selfhost/provision-infisical.sh
#   docker compose -f docker-compose.selfhost.yml up -d
#
# Idempotent: if the three INFISICAL_* values are already present in the .env it
# exits without doing anything. The sequence (admin signup -> project -> machine
# identity -> attach -> universal-auth -> client secret) mirrors the dev stack's
# proven provisioning in scripts/dev/start-local-stack.sh.
set -euo pipefail

ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/../.." && pwd)"
ENV_FILE="${ROOT}/deploy/selfhost/.env"

if [[ ! -f "${ENV_FILE}" ]]; then
  echo "ERROR: ${ENV_FILE} not found. Copy deploy/selfhost/.env.example to it first." >&2
  exit 1
fi
if ! command -v python3 >/dev/null 2>&1; then
  echo "ERROR: python3 is required (used to parse Infisical's JSON responses)." >&2
  exit 1
fi

# Load the .env (export every KEY=VALUE).
set -a
# shellcheck disable=SC1090
source "${ENV_FILE}"
set +a

BASE_URL="${INFISICAL_SITE_URL:-http://localhost:8082}"

if [[ -n "${INFISICAL_CLIENT_ID:-}" && -n "${INFISICAL_CLIENT_SECRET:-}" && -n "${INFISICAL_PROJECT_ID:-}" ]]; then
  # Idempotent ONLY if the existing creds actually authenticate to the CURRENT vault.
  # After a `down -v` reset, Infisical is FRESH but the .env still holds the OLD creds;
  # trusting their mere presence would skip re-provisioning and leave the API unable to
  # reach the vault (the boot setup token never resolves, so bootstrap is dead-locked).
  # So validate via a universal-auth login, and re-provision if the creds are stale.
  if curl -sf -X POST "${BASE_URL}/api/v1/auth/universal-auth/login" \
       -H "Content-Type: application/json" \
       -d "{\"clientId\":\"${INFISICAL_CLIENT_ID}\",\"clientSecret\":\"${INFISICAL_CLIENT_SECRET}\"}" \
       >/dev/null 2>&1; then
    echo "infisical: existing credentials in ${ENV_FILE} authenticate (${INFISICAL_CLIENT_ID:0:8}...). Nothing to do."
    exit 0
  fi
  echo "infisical: credentials in ${ENV_FILE} are STALE (they do not authenticate to the current vault, e.g. after a 'down -v' reset). Re-provisioning a fresh machine identity."
fi

# Extract a dotted path from a JSON blob on stdin.
_jv() {
  python3 -c "
import sys,json
try:
    d=json.load(sys.stdin)
    for k in '$1'.split('.'):
        d=d[k] if isinstance(d,dict) and k in d else ''
    print(d or '')
except Exception:
    print('')
"
}

# Upsert KEY=VALUE into the .env file.
_persist_env() {
  local k="$1" v="$2"
  python3 - "${ENV_FILE}" "${k}" "${v}" <<'PY'
from pathlib import Path
import sys

path = Path(sys.argv[1])
key = sys.argv[2]
value = sys.argv[3]
needle = f"{key}="

lines = path.read_text().splitlines()
replaced = False
for index, line in enumerate(lines):
    if line.startswith(needle):
        lines[index] = f"{needle}{value}"
        replaced = True
        break
if not replaced:
    lines.append(f"{needle}{value}")

path.write_text("\n".join(lines) + "\n")
PY
}

echo "==> Provisioning Infisical machine identity at ${BASE_URL}"

ADMIN_PASSWORD="$(openssl rand -base64 18 | tr -d '=/+')"

# 1. admin signup (initial super-admin + org)
SIGNUP_RESP="$(curl -sf -X POST "${BASE_URL}/api/v1/admin/signup" \
  -H "Content-Type: application/json" \
  -d "{\"email\":\"admin@connectai.local\",\"firstName\":\"ConnectAI\",\"lastName\":\"Admin\",\"password\":\"${ADMIN_PASSWORD}\",\"organizationName\":\"connectai\"}" \
  2>/dev/null || true)"
TOKEN="$(echo "${SIGNUP_RESP}" | _jv "token")"
ORG_ID="$(echo "${SIGNUP_RESP}" | _jv "organization.id")"
if [[ -z "${TOKEN}" ]]; then
  echo "ERROR: Infisical admin signup returned no token. Is the infisical container healthy?" >&2
  echo "       (response: ${SIGNUP_RESP:0:200})" >&2
  echo "       Note: admin signup only succeeds on a FRESH Infisical. If you have" >&2
  echo "       already created an admin, provision the identity in the Infisical UI" >&2
  echo "       (${BASE_URL}) and paste the values into ${ENV_FILE}." >&2
  exit 1
fi

# 1b. select-organization: v0.159 issues an org-UNSCOPED token at signup; project
# creation and identity management require an ORG-SCOPED token obtained here. (Older
# Infisical skipped this step, which is why the original flow broke on the bundled
# image. See SELF_HOSTING.md.)
TOKEN="$(curl -sf -X POST "${BASE_URL}/api/v3/auth/select-organization" \
  -H "Content-Type: application/json" -H "Authorization: Bearer ${TOKEN}" \
  -d "{\"organizationId\":\"${ORG_ID}\"}" \
  2>/dev/null | _jv "token")"
if [[ -z "${TOKEN}" ]]; then
  echo "ERROR: Infisical select-organization returned no token (org=${ORG_ID})." >&2
  exit 1
fi

# 2. create project
PROJ_RESP="$(curl -sf -X POST "${BASE_URL}/api/v2/workspace" \
  -H "Content-Type: application/json" -H "Authorization: Bearer ${TOKEN}" \
  -d "{\"projectName\":\"connectai\",\"organizationId\":\"${ORG_ID}\"}" \
  2>/dev/null || true)"
WORKSPACE_ID="$(echo "${PROJ_RESP}" | _jv "project.id")"
[[ -z "${WORKSPACE_ID}" ]] && WORKSPACE_ID="$(echo "${PROJ_RESP}" | _jv "workspace.id")"
[[ -z "${WORKSPACE_ID}" ]] && WORKSPACE_ID="$(echo "${PROJ_RESP}" | _jv "id")"
if [[ -z "${WORKSPACE_ID}" ]]; then
  echo "ERROR: could not create Infisical project. (response: ${PROJ_RESP:0:200})" >&2
  exit 1
fi

# 3. create machine identity
ID_RESP="$(curl -sf -X POST "${BASE_URL}/api/v1/identities" \
  -H "Content-Type: application/json" -H "Authorization: Bearer ${TOKEN}" \
  -d "{\"name\":\"connectai-app\",\"organizationId\":\"${ORG_ID}\",\"role\":\"admin\"}" \
  2>/dev/null || true)"
IDENTITY_ID="$(echo "${ID_RESP}" | _jv "identity.id")"
[[ -z "${IDENTITY_ID}" ]] && IDENTITY_ID="$(echo "${ID_RESP}" | _jv "id")"
if [[ -z "${IDENTITY_ID}" ]]; then
  echo "ERROR: could not create machine identity. (response: ${ID_RESP:0:200})" >&2
  exit 1
fi

# 4. attach identity to project
curl -sf -X POST "${BASE_URL}/api/v2/workspace/${WORKSPACE_ID}/identity-memberships/${IDENTITY_ID}" \
  -H "Content-Type: application/json" -H "Authorization: Bearer ${TOKEN}" \
  -d '{"roles":[{"role":"admin"}]}' >/dev/null 2>&1 || true

# 5. enroll universal auth
UA_RESP="$(curl -sf -X POST "${BASE_URL}/api/v1/auth/universal-auth/identities/${IDENTITY_ID}" \
  -H "Content-Type: application/json" -H "Authorization: Bearer ${TOKEN}" \
  -d '{"accessTokenTTL":2592000,"accessTokenMaxTTL":2592000,"clientSecretTrustedIps":[{"ipAddress":"0.0.0.0/0"},{"ipAddress":"::/0"}],"accessTokenTrustedIps":[{"ipAddress":"0.0.0.0/0"},{"ipAddress":"::/0"}]}' \
  2>/dev/null || true)"
CLIENT_ID="$(echo "${UA_RESP}" | _jv "identityUniversalAuth.clientId")"
[[ -z "${CLIENT_ID}" ]] && CLIENT_ID="${IDENTITY_ID}"

# 6. create client secret
CS_RESP="$(curl -sf -X POST "${BASE_URL}/api/v1/auth/universal-auth/identities/${IDENTITY_ID}/client-secrets" \
  -H "Content-Type: application/json" -H "Authorization: Bearer ${TOKEN}" \
  -d '{"description":"self-host","numUsesLimit":0,"ttl":0}' \
  2>/dev/null || true)"
CLIENT_SECRET="$(echo "${CS_RESP}" | _jv "clientSecret")"
[[ -z "${CLIENT_SECRET}" ]] && CLIENT_SECRET="$(echo "${CS_RESP}" | _jv "data.clientSecret")"
if [[ -z "${CLIENT_SECRET}" ]]; then
  echo "ERROR: could not create client secret. (response: ${CS_RESP:0:200})" >&2
  exit 1
fi

_persist_env "INFISICAL_CLIENT_ID" "${CLIENT_ID}"
_persist_env "INFISICAL_CLIENT_SECRET" "${CLIENT_SECRET}"
_persist_env "INFISICAL_PROJECT_ID" "${WORKSPACE_ID}"

echo "infisical: provisioned machine identity ${CLIENT_ID}"
echo "infisical: wrote INFISICAL_CLIENT_ID / INFISICAL_CLIENT_SECRET / INFISICAL_PROJECT_ID to ${ENV_FILE}"
echo
echo "Next: docker compose -f docker-compose.selfhost.yml up -d"
