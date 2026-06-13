#!/usr/bin/env bash
# Fast pre-demo readiness gate (CON-25). ~5s: confirms the self-host demo stack is up, the local
# models are pulled, and the demo workspace is seeded, BEFORE the slow `npm run demo:prove`. Run at
# T-15 before a live design-partner founder demo. See DEMO_RUNBOOK.md. No em dashes (CLAUDE.md).
#
# Env overrides (defaults match docker-compose.selfhost.yml + demo-seed/demo-env.ts):
#   API_URL          (default http://127.0.0.1:4000)
#   OLLAMA_BASE_URL  (default http://127.0.0.1:11434)
#   DB_CONTAINER     (default connectai-db-1)   PG user/db default connectai/connectai
set -uo pipefail

API_URL="${API_URL:-http://127.0.0.1:4000}"
OLLAMA_BASE_URL="${OLLAMA_BASE_URL:-http://127.0.0.1:11434}"
DB_CONTAINER="${DB_CONTAINER:-connectai-db-1}"
PG_USER="${POSTGRES_USER:-connectai}"
PG_DB="${POSTGRES_DB:-connectai}"
WORKSPACE_ID="${DEMO_WORKSPACE_ID:-wsp_demo_asterops}"
CHAT_MODEL="${OLLAMA_MODEL:-qwen3.5:latest}"
EMBED_MODEL="${OLLAMA_EMBED_MODEL:-mxbai-embed-large}"

fail=0
green() { printf '  \033[32mOK\033[0m   %s\n' "$1"; }
red()   { printf '  \033[31mFAIL\033[0m %s\n' "$1"; fail=1; }
warn()  { printf '  \033[33mWARN\033[0m %s\n' "$1"; }
INFERENCE_PROVIDER="${COBRAIN_INFERENCE_PROVIDER:-ollama}"

echo "==== demo preflight (CON-25) ===="

# 1. API health
if curl -fsS --max-time 5 "$API_URL/health" 2>/dev/null | grep -q '"ok":true'; then
  green "API healthy at $API_URL"
else
  red "API not healthy at $API_URL (docker compose -f docker-compose.selfhost.yml up -d api)"
fi

# 2. Ollama up + embedding model pulled (embeddings are always local: mxbai-embed-large @ 1024-dim)
TAGS="$(curl -fsS --max-time 5 "$OLLAMA_BASE_URL/api/tags" 2>/dev/null)"
if [ -n "$TAGS" ]; then
  green "Ollama reachable at $OLLAMA_BASE_URL"
  echo "$TAGS" | grep -q "$EMBED_MODEL" && green "embed model present: $EMBED_MODEL" \
    || red "embed model missing: $EMBED_MODEL (ollama pull $EMBED_MODEL)"
else
  red "Ollama not reachable at $OLLAMA_BASE_URL"
fi

# 2b. Mandated capable COMPOSE path for live `ask` (CON-40). The router always runs the agentic loop,
# so `ask` needs a capable, self-host-legal compose model: a larger local model OR a BYO own-endpoint.
# ConnectAI's hosted gateway is forbidden in self-host. Stock qwen3.5 is pipeline-proof only (search ok).
if [ "$INFERENCE_PROVIDER" = "byo" ]; then
  if [ -n "${BYO_INFERENCE_BASE_URL:-}" ] && [ -n "${BYO_CHAT_MODEL:-}" ]; then
    green "compose: BYO own-endpoint configured ($BYO_CHAT_MODEL @ $BYO_INFERENCE_BASE_URL)"
  else
    red "compose: COBRAIN_INFERENCE_PROVIDER=byo but BYO_INFERENCE_BASE_URL / BYO_CHAT_MODEL unset (see deploy/selfhost/.env.example)"
  fi
elif [ -n "$TAGS" ]; then
  if echo "$TAGS" | grep -q "${CHAT_MODEL%%:*}"; then
    case "$CHAT_MODEL" in
      qwen3.5*) warn "compose model is $CHAT_MODEL (PIPELINE-PROOF ONLY: search reliable, but live \`ask\` is not demo-grade). For a blessed demo pin a capable local model (OLLAMA_MODEL=qwen2.5:32b) or use the BYO path." ;;
      *) green "compose model present and capable: $CHAT_MODEL" ;;
    esac
  else
    red "compose model missing: $CHAT_MODEL (ollama pull $CHAT_MODEL)"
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

echo "================================="
if [ "$fail" -eq 0 ]; then
  echo "PREFLIGHT GREEN: stack ready. Next: npm run demo:prove"
  exit 0
else
  echo "PREFLIGHT RED: fix the FAIL lines above before the demo (DEMO_RUNBOOK.md section 5)."
  exit 1
fi
