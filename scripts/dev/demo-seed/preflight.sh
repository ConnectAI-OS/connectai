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

echo "==== demo preflight (CON-25) ===="

# 1. API health
if curl -fsS --max-time 5 "$API_URL/health" 2>/dev/null | grep -q '"ok":true'; then
  green "API healthy at $API_URL"
else
  red "API not healthy at $API_URL (docker compose -f docker-compose.selfhost.yml up -d api)"
fi

# 2. Ollama up + both models pulled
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

# 3. Workspace seeded (episodes present)
EP="$(docker exec "$DB_CONTAINER" psql -U "$PG_USER" -d "$PG_DB" -tAc \
  "select count(*) from \"Episode\" e join \"Workspace\" w on w.id=e.\"workspaceId\" where w.id='$WORKSPACE_ID';" 2>/dev/null | tr -d '[:space:]')"
if [ -n "$EP" ] && [ "$EP" -gt 0 ] 2>/dev/null; then
  green "demo workspace $WORKSPACE_ID seeded ($EP episodes)"
else
  red "demo workspace $WORKSPACE_ID not seeded (npm run demo:seed)"
fi

# 4. oneshot pinned for the live ask path
LOOP="$(docker exec connectai-api-1 printenv QUERY_LOOP_MODE 2>/dev/null | tr -d '[:space:]')"
if [ "$LOOP" = "oneshot" ]; then
  green "api QUERY_LOOP_MODE=oneshot (demo-blessed compose mode)"
else
  red "api QUERY_LOOP_MODE not oneshot (got '${LOOP:-unset}'); recreate api after pulling the compose change"
fi

echo "================================="
if [ "$fail" -eq 0 ]; then
  echo "PREFLIGHT GREEN: stack ready. Next: npm run demo:prove"
  exit 0
else
  echo "PREFLIGHT RED: fix the FAIL lines above before the demo (DEMO_RUNBOOK.md section 5)."
  exit 1
fi
