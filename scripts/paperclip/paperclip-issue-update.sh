#!/usr/bin/env bash

set -euo pipefail

usage() {
  cat <<'EOF'
Usage:
  paperclip-issue-update.sh [options] < comment.md

Updates the current Paperclip issue using a reachable local control-plane URL.
The markdown comment is read from stdin so multiline updates survive JSON encoding.

Options:
  --issue-id ID      Issue id to update (default: PAPERCLIP_TASK_ID)
  --status STATUS    Optional issue status patch
  --api-url URL      Override the resolved Paperclip API base URL
  --help, -h         Show this help
EOF
}

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
RESOLVER="$SCRIPT_DIR/paperclip-resolve-api-url.sh"

issue_id="${PAPERCLIP_TASK_ID:-}"
status=""
api_url=""

while [[ $# -gt 0 ]]; do
  case "$1" in
    --issue-id)
      issue_id="${2:-}"
      shift 2
      ;;
    --status)
      status="${2:-}"
      shift 2
      ;;
    --api-url)
      api_url="${2:-}"
      shift 2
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

[[ -n "$issue_id" ]] || { printf 'Missing issue id.\n' >&2; exit 1; }
[[ -n "${PAPERCLIP_API_KEY:-}" ]] || { printf 'Missing PAPERCLIP_API_KEY.\n' >&2; exit 1; }
[[ -n "${PAPERCLIP_RUN_ID:-}" ]] || { printf 'Missing PAPERCLIP_RUN_ID.\n' >&2; exit 1; }

comment="$(cat)"
[[ -n "$comment" ]] || { printf 'Comment body is empty.\n' >&2; exit 1; }

if [[ -z "$api_url" ]]; then
  api_url="$("$RESOLVER" --probe-path "/api/issues/${issue_id}/heartbeat-context")"
fi

payload="$(
  COMMENT_BODY="$comment" ISSUE_STATUS="$status" node -e '
    const body = { comment: process.env.COMMENT_BODY };
    if (process.env.ISSUE_STATUS) body.status = process.env.ISSUE_STATUS;
    process.stdout.write(JSON.stringify(body));
  '
)"

curl -fsS -X PATCH \
  "${api_url}/api/issues/${issue_id}" \
  -H "Authorization: Bearer ${PAPERCLIP_API_KEY}" \
  -H "X-Paperclip-Run-Id: ${PAPERCLIP_RUN_ID}" \
  -H 'Content-Type: application/json' \
  --data-binary "$payload"
printf '\n'
