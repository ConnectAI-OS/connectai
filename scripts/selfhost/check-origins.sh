#!/usr/bin/env bash
# Self-host origins guard (advisory). Reads PUBLIC_BASE_URL / WEB_ORIGIN /
# VITE_API_BASE_URL from the environment and surfaces the deployment posture so an
# operator does not silently ship a console whose BAKED VITE_API_BASE_URL points at
# localhost (the #1 self-host failure: the browser of every other machine then tries
# to reach the API at its OWN localhost and fails). This never blocks the boot: a
# localhost eval is the zero-config default. It only prints a notice (all-localhost)
# or specific WARNING lines (an inconsistent remote config). No em dashes (CLAUDE.md).
#
# Usage: PUBLIC_BASE_URL=... WEB_ORIGIN=... VITE_API_BASE_URL=... check-origins.sh

# Normalize a caller-supplied value: trim surrounding whitespace, then strip one
# layer of surrounding single/double quotes (a common .env style). Done here so the
# guard is robust no matter how up.sh (or a human) extracts the value.
_norm() {
  local v="$1"
  v="${v#"${v%%[![:space:]]*}"}"   # ltrim
  v="${v%"${v##*[![:space:]]}"}"   # rtrim
  v="${v%\"}"; v="${v#\"}"          # strip surrounding double quotes
  v="${v%\'}"; v="${v#\'}"          # strip surrounding single quotes
  printf '%s' "$v"
}

PUBLIC_BASE_URL="$(_norm "${PUBLIC_BASE_URL:-}")"
WEB_ORIGIN="$(_norm "${WEB_ORIGIN:-}")"
VITE_API_BASE_URL="$(_norm "${VITE_API_BASE_URL:-}")"

# Extract the authority host(s) from a possibly comma-separated origin list (scheme
# and path/port stripped), one per line.
_hosts_of() {
  local s="${1//,/ }" u h
  for u in $s; do
    h="${u#*://}"      # strip scheme
    h="${h%%/*}"       # strip path
    if [[ "$h" == \[*\]* ]]; then
      h="${h%%\]*}]"   # bracketed IPv6 literal: keep through the closing bracket ([::1])
    else
      h="${h%%:*}"     # strip :port for a normal host
    fi
    printf '%s\n' "$h"
  done
}

# Local if empty, or if ANY authority host is exactly a loopback name (not a mere
# substring, so a real host like `localhost.example.com` is correctly remote).
is_local() {
  local u="$1" h
  [[ -z "$u" ]] && return 0
  while IFS= read -r h; do
    case "$h" in
      localhost | 127.0.0.1 | 0.0.0.0 | ::1 | "[::1]" | *.localhost) return 0 ;;
    esac
  done < <(_hosts_of "$u")
  return 1
}
# Scheme predicates over a possibly comma-separated list (any entry).
_any_scheme() {
  local want="$1" s="${2//,/ }" u
  for u in $s; do [[ "$u" == "${want}://"* ]] && return 0; done
  return 1
}
has_https() { _any_scheme https "$1"; }
has_http() { _any_scheme http "$1"; }

printf 'Self-host origins:\n'
printf '  PUBLIC_BASE_URL   = %s\n' "${PUBLIC_BASE_URL:-<unset>}"
printf '  WEB_ORIGIN        = %s\n' "${WEB_ORIGIN:-<unset>}"
printf '  VITE_API_BASE_URL = %s  (baked into the console at build time)\n' "${VITE_API_BASE_URL:-<unset>}"

warned=0
warn() { printf 'WARNING: %s\n' "$*"; warned=1; }

if is_local "$PUBLIC_BASE_URL" && is_local "$WEB_ORIGIN" && is_local "$VITE_API_BASE_URL"; then
  printf 'LOCALHOST MODE: this instance is reachable only from this host. To expose it to\n'
  printf 'other machines, set PUBLIC_BASE_URL, WEB_ORIGIN, and VITE_API_BASE_URL to your\n'
  printf 'real origins (see SELF_HOSTING.md, "Deploying beyond localhost"), then re-run\n'
  printf 'make selfhost (the console is rebuilt each boot to match).\n'
else
  # The operator set at least one real origin, so they intend a remote deploy. Flag
  # the pieces that are still localhost (they will break for any non-local visitor).
  if is_local "$VITE_API_BASE_URL"; then
    warn "VITE_API_BASE_URL (${VITE_API_BASE_URL:-<unset>}) points at localhost while PUBLIC_BASE_URL is remote (${PUBLIC_BASE_URL}). It is BAKED into the console bundle, so every visitor's browser will call the API at its own localhost and fail. Set VITE_API_BASE_URL to your public API origin and re-run make selfhost."
  fi
  if is_local "$WEB_ORIGIN"; then
    warn "WEB_ORIGIN (${WEB_ORIGIN:-<unset>}) is localhost on a remote deployment. The API uses it for CORS and the post-connect redirect, so the console's requests will be rejected. Set WEB_ORIGIN to your console origin (scheme + host + port, no path)."
  fi
  # Scheme mismatch in EITHER direction: an https page cannot call an http API
  # (mixed content), and a Secure cookie set on https is not sent over http. Any
  # http<->https pairing across the three origins breaks one of these.
  if has_https "${PUBLIC_BASE_URL},${WEB_ORIGIN},${VITE_API_BASE_URL}" \
    && has_http "${PUBLIC_BASE_URL},${WEB_ORIGIN},${VITE_API_BASE_URL}"; then
    warn "scheme mismatch: the API and console origins mix http and https. An https page cannot call an http API (mixed content), and the Secure __session cookie set on https is not sent over http. Use https for all three (terminate TLS at your proxy), or http for all three for a trusted-network deploy."
  fi
fi

if [[ "$warned" == 1 ]]; then
  printf 'See SELF_HOSTING.md, "Deploying beyond localhost", for the full remote setup.\n'
fi
exit 0
