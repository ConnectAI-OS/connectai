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

PUBLIC_BASE_URL="${PUBLIC_BASE_URL:-}"
WEB_ORIGIN="${WEB_ORIGIN:-}"
VITE_API_BASE_URL="${VITE_API_BASE_URL:-}"

# A URL is "local" if it is empty or targets this host (localhost / loopback / .local).
is_local() {
  local u="$1"
  [[ -z "$u" ]] && return 0
  [[ "$u" == *localhost* || "$u" == *127.0.0.1* || "$u" == *0.0.0.0* || "$u" == *::1* ]]
}
is_https() { [[ "$1" == https://* ]]; }
is_http() { [[ "$1" == http://* ]]; }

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
  # Scheme mismatch: a Secure cookie set on an https API is not sent from an http
  # console, and https pages cannot call an http API (mixed content).
  if is_https "$PUBLIC_BASE_URL" && { is_http "$WEB_ORIGIN" || is_http "$VITE_API_BASE_URL"; }; then
    warn "scheme mismatch: PUBLIC_BASE_URL is https but the console URL(s) are http. The __session cookie is marked Secure on https and will not ride an http request, and an https page cannot call an http API (mixed content). Use https for all three (terminate TLS at your proxy)."
  fi
fi

if [[ "$warned" == 1 ]]; then
  printf 'See SELF_HOSTING.md, "Deploying beyond localhost", for the full remote setup.\n'
fi
exit 0
