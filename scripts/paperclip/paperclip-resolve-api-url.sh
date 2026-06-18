#!/usr/bin/env bash

set -euo pipefail

usage() {
  cat <<'EOF'
Usage:
  paperclip-resolve-api-url.sh [options]

Resolves the best Paperclip control-plane API base URL for a local heartbeat.
It prefers the injected PAPERCLIP_* runtime hints, probes candidates, and prints
the first reachable origin.

Options:
  --probe-path PATH   Probe path to append while checking reachability
  --timeout SEC       Per-candidate curl timeout in seconds (default: 2)
  --debug             Print candidate probe failures to stderr
  --help, -h          Show this help

Environment inputs:
  PAPERCLIP_API_URL
  PAPERCLIP_RUNTIME_API_URL
  PAPERCLIP_RUNTIME_API_CANDIDATES_JSON
  PAPERCLIP_LISTEN_HOST
  PAPERCLIP_LISTEN_PORT
  PAPERCLIP_API_KEY
  PAPERCLIP_TASK_ID

Examples:
  scripts/paperclip/paperclip-resolve-api-url.sh
  scripts/paperclip/paperclip-resolve-api-url.sh --probe-path "/api/issues/$PAPERCLIP_TASK_ID/heartbeat-context"
EOF
}

probe_path=""
timeout_seconds="2"
debug="0"

while [[ $# -gt 0 ]]; do
  case "$1" in
    --probe-path)
      probe_path="${2:-}"
      shift 2
      ;;
    --timeout)
      timeout_seconds="${2:-}"
      shift 2
      ;;
    --debug)
      debug="1"
      shift
      ;;
    --help|-h)
      usage
      exit 0
      ;;
    *)
      printf 'Unknown argument: %s\n' "$1" >&2
      usage >&2
      exit 1
      ;;
  esac
done

if [[ -z "$probe_path" ]]; then
  if [[ -n "${PAPERCLIP_TASK_ID:-}" ]]; then
    probe_path="/api/issues/${PAPERCLIP_TASK_ID}/heartbeat-context"
  else
    probe_path="/api/health"
  fi
fi

trim_trailing_slash() {
  local value="$1"
  while [[ "$value" == */ ]]; do
    value="${value%/}"
  done
  printf '%s' "$value"
}

normalize_candidate() {
  local value="$1"
  [[ -n "$value" ]] || return 1
  if ! node -e '
    const raw = process.argv[1];
    try {
      const url = new URL(raw);
      if (url.protocol !== "http:" && url.protocol !== "https:") process.exit(2);
      url.pathname = "";
      url.search = "";
      url.hash = "";
      console.log(url.toString().replace(/\/$/, ""));
    } catch {
      process.exit(1);
    }
  ' "$value"; then
    return 1
  fi
}

json_candidates() {
  [[ -n "${PAPERCLIP_RUNTIME_API_CANDIDATES_JSON:-}" ]] || return 0
  node -e '
    const raw = process.env.PAPERCLIP_RUNTIME_API_CANDIDATES_JSON;
    if (!raw) process.exit(0);
    let parsed;
    try {
      parsed = JSON.parse(raw);
    } catch {
      process.exit(0);
    }
    if (!Array.isArray(parsed)) process.exit(0);
    for (const item of parsed) {
      if (typeof item === "string" && item.trim()) console.log(item.trim());
    }
  '
}

candidate_stream() {
  [[ -n "${PAPERCLIP_API_URL:-}" ]] && printf '%s\n' "${PAPERCLIP_API_URL}"
  [[ -n "${PAPERCLIP_RUNTIME_API_URL:-}" ]] && printf '%s\n' "${PAPERCLIP_RUNTIME_API_URL}"
  json_candidates
  if [[ -n "${PAPERCLIP_LISTEN_HOST:-}" && -n "${PAPERCLIP_LISTEN_PORT:-}" ]]; then
    printf 'http://%s:%s\n' "$PAPERCLIP_LISTEN_HOST" "$PAPERCLIP_LISTEN_PORT"
    printf 'http://127.0.0.1:%s\n' "$PAPERCLIP_LISTEN_PORT"
  fi
}

request_headers=()
if [[ -n "${PAPERCLIP_API_KEY:-}" ]]; then
  request_headers+=(-H "Authorization: Bearer ${PAPERCLIP_API_KEY}")
fi

seen=$'\n'
resolved=""
while IFS= read -r raw_candidate; do
  [[ -n "$raw_candidate" ]] || continue
  candidate="$(normalize_candidate "$(trim_trailing_slash "$raw_candidate")" 2>/dev/null || true)"
  [[ -n "$candidate" ]] || continue
  if [[ "$seen" == *$'\n'"$candidate"$'\n'* ]]; then
    continue
  fi
  seen+="${candidate}"$'\n'
  if curl -fsS --max-time "$timeout_seconds" -o /dev/null "${request_headers[@]}" "${candidate}${probe_path}" 2>/tmp/paperclip-resolve-api-url.err; then
    resolved="$candidate"
    break
  fi
  if [[ "$debug" == "1" ]]; then
    err="$(tr '\n' ' ' </tmp/paperclip-resolve-api-url.err | sed 's/[[:space:]]\\+/ /g')"
    printf 'probe failed: %s%s (%s)\n' "$candidate" "$probe_path" "$err" >&2
  fi
done < <(candidate_stream)

rm -f /tmp/paperclip-resolve-api-url.err

if [[ -z "$resolved" ]]; then
  printf 'No reachable Paperclip API URL found for probe path %s.\n' "$probe_path" >&2
  exit 1
fi

printf '%s\n' "$resolved"
