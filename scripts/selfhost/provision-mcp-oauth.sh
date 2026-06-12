#!/usr/bin/env bash
# Provision the MCP OAuth signing key for a ConnectAI self-host stack, then write
# MCP_OAUTH_ENABLED=true and MCP_OAUTH_SIGNING_JWK=<es256 private jwk> into
# deploy/selfhost/.env so the api exposes the remote MCP connect surface
# (the /.well-known discovery docs + the OAuth authorization server that lets a
# user point their own agent at the company brain).
#
# Why this exists: the MCP layer is core to ConnectAI (DB + MCP), but the MCP
# OAuth authorization server ships DARK (apps/api/src/routes/mcp/oauth: enabled
# only when MCP_OAUTH_ENABLED is exactly "true") and, in a production NODE_ENV,
# getSigningKey() fails closed unless MCP_OAUTH_SIGNING_JWK is set
# (apps/api/src/routes/mcp/oauth/keys.ts). A self-host stack runs NODE_ENV=production,
# so without this step the MCP surface is unreachable. This mirrors the managed
# cloud, where the same key is sourced from the vault and surfaced as that env.
#
# Run ONCE, before bringing the app up:
#   cp deploy/selfhost/.env.example deploy/selfhost/.env   # then edit
#   ./scripts/selfhost/provision-mcp-oauth.sh
#   docker compose -f docker-compose.selfhost.yml up -d
#
# Idempotent: if MCP_OAUTH_SIGNING_JWK is already present in the .env it exits
# without doing anything. Host tools required: openssl + python3 (the same set
# scripts/selfhost/provision-infisical.sh already needs).
set -euo pipefail

ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/../.." && pwd)"
ENV_FILE="${ROOT}/deploy/selfhost/.env"
KID="${MCP_OAUTH_KID:-mcp-oauth-selfhost-1}"

if [[ ! -f "${ENV_FILE}" ]]; then
  echo "ERROR: ${ENV_FILE} not found. Copy deploy/selfhost/.env.example to it first." >&2
  exit 1
fi
if ! command -v openssl >/dev/null 2>&1; then
  echo "ERROR: openssl is required (used to generate the ES256 keypair)." >&2
  exit 1
fi
if ! command -v python3 >/dev/null 2>&1; then
  echo "ERROR: python3 is required (used to encode the JWK)." >&2
  exit 1
fi

# Idempotency: a non-empty MCP_OAUTH_SIGNING_JWK already in the .env means done.
if grep -qE '^MCP_OAUTH_SIGNING_JWK=.+' "${ENV_FILE}" 2>/dev/null; then
  echo "mcp-oauth: MCP_OAUTH_SIGNING_JWK already present in ${ENV_FILE}. Nothing to do."
  exit 0
fi

# Upsert KEY=VALUE into the .env file (mirrors provision-infisical.sh).
_persist_env() {
  local k="$1" v="$2"
  if grep -q "^${k}=" "${ENV_FILE}" 2>/dev/null; then
    local esc_v
    esc_v=$(printf '%s' "${v}" | sed 's/[&#\\]/\\&/g')
    sed -i "s#^${k}=.*#${k}=${esc_v}#" "${ENV_FILE}"
  else
    printf '%s=%s\n' "${k}" "${v}" >>"${ENV_FILE}"
  fi
}

echo "==> Generating an ES256 (P-256) MCP OAuth signing key (kid=${KID})"

# Generate a P-256 private key and convert it to a private JWK with just the
# fields keys.ts:fromPrivateJwk consumes (kty, crv, x, y, d, alg, use, kid).
# openssl emits the scalar (priv -> d) and the uncompressed public point
# (pub -> 04 || X || Y); python base64url-encodes each component.
KEY_PEM="$(openssl ecparam -name prime256v1 -genkey -noout 2>/dev/null)"
JWK="$(printf '%s' "${KEY_PEM}" | openssl ec -text -noout 2>/dev/null | KID="${KID}" python3 -c '
import sys, re, os, json, base64
txt = sys.stdin.read()
def b64u(hexstr):
    return base64.urlsafe_b64encode(bytes.fromhex(hexstr)).rstrip(b"=").decode()
def grab(label):
    m = re.search(label + r":\s*\n((?:\s+[0-9a-f:]+\n)+)", txt)
    if not m:
        raise SystemExit("ERROR: could not parse the %s component from openssl output" % label)
    return re.sub(r"[\s:]", "", m.group(1))
d = grab("priv")
pub = grab("pub")  # 04 || X || Y (uncompressed point)
if not (pub.startswith("04") and len(pub) == 130):
    raise SystemExit("ERROR: unexpected EC public point shape from openssl")
x, y = pub[2:66], pub[66:130]
print(json.dumps({
    "kty": "EC", "crv": "P-256",
    "d": b64u(d), "x": b64u(x), "y": b64u(y),
    "alg": "ES256", "use": "sig", "kid": os.environ["KID"],
}))
')"

if [[ -z "${JWK}" ]]; then
  echo "ERROR: JWK generation produced no output." >&2
  exit 1
fi

_persist_env "MCP_OAUTH_ENABLED" "true"
_persist_env "MCP_OAUTH_SIGNING_JWK" "${JWK}"

echo "mcp-oauth: wrote MCP_OAUTH_ENABLED=true + MCP_OAUTH_SIGNING_JWK (kid=${KID}) to ${ENV_FILE}"
echo
echo "Next: docker compose -f docker-compose.selfhost.yml up -d"
echo "Verify (once api is healthy):"
echo "  curl -fsS \${PUBLIC_BASE_URL:-http://localhost:4000}/.well-known/oauth-authorization-server | head -c 400"
