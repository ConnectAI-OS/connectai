#!/usr/bin/env bash
# Fast pre-demo readiness gate (CON-25). ~5s: confirms the demo stack is up, the inference path the
# demo will use is configured, and the demo workspace is seeded, BEFORE the slow `npm run demo:prove`.
# Run at T-15 before a live design-partner founder demo. See DEMO_RUNBOOK.md. No em dashes (CLAUDE.md).
#
# Inference posture (CON-46): the BLESSED founder-demo path is the hosted gateway (Claude Sonnet-class
# text + gateway embeddings under one AI_GATEWAY_API_KEY). The OFFLINE fallback is local Ollama
# (COBRAIN_INFERENCE_PROVIDER=ollama). This preflight checks whichever path is selected.
#
# Env overrides (defaults match docker-compose.selfhost.yml + demo-seed/demo-env.ts):
#   API_URL                    (default http://127.0.0.1:4000)
#   OLLAMA_BASE_URL            (default http://127.0.0.1:11434)
#   COBRAIN_INFERENCE_PROVIDER (unset => gateway; "ollama" => offline fallback)
#   DB_CONTAINER               (default connectai-db-1)   PG user/db default connectai/connectai
set -uo pipefail

API_URL="${API_URL:-http://127.0.0.1:4000}"
OLLAMA_BASE_URL="${OLLAMA_BASE_URL:-http://127.0.0.1:11434}"
DB_CONTAINER="${DB_CONTAINER:-connectai-db-1}"
PG_USER="${POSTGRES_USER:-connectai}"
PG_DB="${POSTGRES_DB:-connectai}"
WORKSPACE_ID="${DEMO_WORKSPACE_ID:-wsp_demo_asterops}"
PROVIDER="${COBRAIN_INFERENCE_PROVIDER:-}"
CHAT_MODEL="${OLLAMA_MODEL:-qwen3.5:latest}"
EMBED_MODEL="${OLLAMA_EMBED_MODEL:-mxbai-embed-large}"

# .env.local is auto-loaded by the tsx demo scripts (load-env-local) but NOT by this bash preflight,
# so source it here (if present) to see AI_GATEWAY_API_KEY without printing it. Repo root is two
# levels up from scripts/dev/demo-seed/.
REPO_ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/../../.." && pwd)"
if [ -z "${AI_GATEWAY_API_KEY:-}" ] && [ -f "$REPO_ROOT/.env.local" ]; then
  AI_GATEWAY_API_KEY="$(grep -m1 '^AI_GATEWAY_API_KEY=' "$REPO_ROOT/.env.local" 2>/dev/null | cut -d= -f2- | tr -d '"'"'"'[:space:]')"
fi

fail=0
green() { printf '  \033[32mOK\033[0m   %s\n' "$1"; }
red()   { printf '  \033[31mFAIL\033[0m %s\n' "$1"; fail=1; }

echo "==== demo preflight (CON-25) ===="

# 1. API health
if curl -fsS --max-time 5 "$API_URL/health" 2>/dev/null | grep -q '"ok":true'; then
  green "API healthy at $API_URL"
else
  red "API not healthy at $API_URL (docker compose -f docker-compose.selfhost.yml up -d api)"
fi

# 2. Inference path the demo will use
if [ "$PROVIDER" = "ollama" ]; then
  echo "  inference: OFFLINE fallback (local Ollama, qwen3.5)"
  TAGS="$(curl -fsS --max-time 5 "$OLLAMA_BASE_URL/api/tags" 2>/dev/null)"
  if [ -n "$TAGS" ]; then
    green "Ollama reachable at $OLLAMA_BASE_URL"
    echo "$TAGS" | grep -q "${CHAT_MODEL%%:*}" && green "compose model present: $CHAT_MODEL" \
      || red "compose model missing: $CHAT_MODEL (ollama pull $CHAT_MODEL)"
    echo "$TAGS" | grep -q "$EMBED_MODEL" && green "embed model present: $EMBED_MODEL" \
      || red "embed model missing: $EMBED_MODEL (ollama pull $EMBED_MODEL)"
  else
    red "Ollama not reachable at $OLLAMA_BASE_URL"
  fi
elif [ "$PROVIDER" = "byo" ]; then
  echo "  inference: BYO hosted (operator endpoint)"
  [ -n "${BYO_INFERENCE_BASE_URL:-}" ] && green "BYO_INFERENCE_BASE_URL set" || red "BYO_INFERENCE_BASE_URL unset"
  [ -n "${BYO_INFERENCE_API_KEY:-}" ] && green "BYO_INFERENCE_API_KEY set" || red "BYO_INFERENCE_API_KEY unset"
else
  echo "  inference: BLESSED hosted gateway (Claude Sonnet-class via anthropic/claude-sonnet-4-6)"
  if [ -n "${AI_GATEWAY_API_KEY:-}" ]; then
    green "AI_GATEWAY_API_KEY present (gateway text + embeddings)"
  else
    red "AI_GATEWAY_API_KEY unset (demo env only; put it in .env.local, or run offline: COBRAIN_INFERENCE_PROVIDER=ollama)"
  fi
fi

# 3. Workspace seeded (episodes present)
EP="$(docker exec "$DB_CONTAINER" psql -U "$PG_USER" -d "$PG_DB" -tAc \
  "select count(*) from \"Episode\" e join \"Workspace\" w on w.id=e.\"workspaceId\" where w.id='$WORKSPACE_ID';" 2>/dev/null | tr -d '[:space:]')"
if [ -n "$EP" ] && [ "$EP" -gt 0 ] 2>/dev/null; then
  green "demo workspace $WORKSPACE_ID seeded ($EP episodes)"
else
  red "demo workspace $WORKSPACE_ID not seeded (npm run demo:seed)"
fi

# 4. MCP-critical self-host env drift (CON-114). PUBLIC_BASE_URL + WEB_ORIGIN MUST be set in the
# self-host env_file, or publicBase() fail-closes under NODE_ENV=production and EVERY POST /mcp
# returns 500 at the finale (the worst possible time). A drifted deploy/selfhost/.env passes /health
# but blows up the hero shot. We hit this in CON-69 and again in CON-112. See request-origin.ts
# (os-1 guard). Read the values straight from the env_file (compose reads them there, not the shell).
ENV_FILE="$REPO_ROOT/deploy/selfhost/.env"
envval() { grep -m1 "^$1=" "$ENV_FILE" 2>/dev/null | cut -d= -f2- | tr -d '"'"'"'[:space:]'; }
if [ -f "$ENV_FILE" ]; then
  if [ "$(envval COBRAIN_DEPLOYMENT_MODE)" = "selfhost" ] || [ "$(envval NODE_ENV)" = "production" ]; then
    PBU="$(envval PUBLIC_BASE_URL)"
    WO="$(envval WEB_ORIGIN)"
    [ -n "$PBU" ] && green "PUBLIC_BASE_URL set in deploy/selfhost/.env ($PBU)" \
      || red "PUBLIC_BASE_URL empty/unset in deploy/selfhost/.env (set PUBLIC_BASE_URL=http://localhost:4000; POST /mcp 500s without it)"
    [ -n "$WO" ] && green "WEB_ORIGIN set in deploy/selfhost/.env ($WO)" \
      || red "WEB_ORIGIN empty/unset in deploy/selfhost/.env (set WEB_ORIGIN=http://localhost:5273)"
  fi
else
  echo "  (no deploy/selfhost/.env: skipping self-host env-drift check; cloud/dev stack)"
fi

# 5. Live MCP guard (CON-114). The definitive check: probe the RUNNING api. publicBase() is called at
# the top of handleMcpPost (to bind the JWT issuer) BEFORE auth, so a missing PUBLIC_BASE_URL surfaces
# as HTTP 500 here even when /health is green. A correctly configured stack returns 401 (a NON-500).
# Send NO Origin header (the native-client path) so the DNS-rebind guard admits the request and we
# reach publicBase. Any non-500 (401 expected) proves publicBase resolved; no finale 500.
MCP_CODE="$(curl -s -o /dev/null -w '%{http_code}' --max-time 5 -X POST "$API_URL/mcp" \
  -H 'content-type: application/json' -d '{"jsonrpc":"2.0","id":1,"method":"tools/list"}' 2>/dev/null)"
if [ "$MCP_CODE" = "500" ]; then
  red "POST /mcp returned 500 (publicBase fail-closed: set PUBLIC_BASE_URL in deploy/selfhost/.env, then restart api)"
elif [ -n "$MCP_CODE" ] && [ "$MCP_CODE" != "000" ]; then
  green "POST /mcp non-500 ($MCP_CODE); publicBase resolves (no finale 500)"
else
  red "POST /mcp unreachable at $API_URL (is the api up?)"
fi

echo "================================="
if [ "$fail" -eq 0 ]; then
  echo "PREFLIGHT GREEN: stack ready. Next: npm run demo:prove"
  exit 0
else
  echo "PREFLIGHT RED: fix the FAIL lines above before the demo (DEMO_RUNBOOK.md section 5)."
  exit 1
fi
