#!/usr/bin/env bash

set -euo pipefail

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
REPO_ROOT="$(git -C "$SCRIPT_DIR" rev-parse --show-toplevel)"
RESOLVER="$REPO_ROOT/scripts/paperclip/paperclip-resolve-api-url.sh"

PORT="$(node -e 'const s=require("net").createServer();s.listen(0,"127.0.0.1",()=>{console.log(s.address().port);s.close();});')"
SERVER_LOG="$(mktemp)"
FAIL=0

pass() { printf 'PASS  %s\n' "$1"; }
fail() { printf 'FAIL  %s\n' "$1"; FAIL=1; }

cleanup() {
  if [[ -n "${SERVER_PID:-}" ]]; then
    kill "$SERVER_PID" >/dev/null 2>&1 || true
    wait "$SERVER_PID" >/dev/null 2>&1 || true
  fi
  rm -f "$SERVER_LOG"
}
trap cleanup EXIT

node - <<'EOF' "$PORT" >"$SERVER_LOG" 2>&1 &
const http = require("http");
const port = Number(process.argv[2]);
const server = http.createServer((req, res) => {
  if (req.url === "/api/issues/test-issue/heartbeat-context" || req.url === "/api/health") {
    res.writeHead(200, { "Content-Type": "application/json" });
    res.end(JSON.stringify({ ok: true }));
    return;
  }
  res.writeHead(404, { "Content-Type": "application/json" });
  res.end(JSON.stringify({ ok: false }));
});
server.listen(port, "127.0.0.1");
EOF
SERVER_PID=$!
sleep 0.2

resolved="$(
  PAPERCLIP_API_URL="http://paperclip.invalid:${PORT}" \
  PAPERCLIP_RUNTIME_API_URL="http://127.0.0.1:${PORT}" \
  PAPERCLIP_LISTEN_HOST="127.0.0.1" \
  PAPERCLIP_LISTEN_PORT="${PORT}" \
  PAPERCLIP_TASK_ID="test-issue" \
  "$RESOLVER"
)"

if [[ "$resolved" == "http://127.0.0.1:${PORT}" ]]; then
  pass "falls back from an unreachable injected hostname to a reachable runtime origin"
else
  fail "resolved ${resolved}, expected http://127.0.0.1:${PORT}"
fi

resolved_from_json="$(
  PAPERCLIP_RUNTIME_API_CANDIDATES_JSON="[\"http://paperclip.invalid:${PORT}\",\"http://127.0.0.1:${PORT}\"]" \
  PAPERCLIP_TASK_ID="test-issue" \
  "$RESOLVER"
)"

if [[ "$resolved_from_json" == "http://127.0.0.1:${PORT}" ]]; then
  pass "accepts runtime candidate arrays when present"
else
  fail "resolved ${resolved_from_json}, expected http://127.0.0.1:${PORT}"
fi

printf '\n'
if [[ "$FAIL" -eq 0 ]]; then
  printf 'ALL CHECKS PASSED: Paperclip endpoint resolution prefers a reachable local heartbeat origin.\n'
else
  printf 'ENDPOINT RESOLUTION TEST FAILED.\n'
fi
exit "$FAIL"
