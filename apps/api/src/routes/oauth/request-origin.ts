// publicBase: derive the externally-reachable origin for a request, so the OAuth redirect_uri and
// the Location header are correct behind a proxy. Re-implements the Stafr `publicBase(req)` guard
// for Fastify.
//
// The redirect_uri MUST byte-match the value registered in the Google console.
//
// os-1 (security): outside dev/test, PUBLIC_BASE_URL is MANDATORY. The Host / X-Forwarded-* headers
// are attacker-controllable (a forged Host poisons the redirect_uri and the post-success redirect
// base), so we must NOT trust them in production. Precedence:
//   1. PUBLIC_BASE_URL env (explicit, the production-correct value). Required in non-dev.
//   2. DEV/TEST ONLY: x-forwarded-proto + x-forwarded-host, then request.protocol + Host header,
//      then a localhost default. These header-derived values are convenience for local dev and are
//      never reached when NODE_ENV is anything other than a dev/test value.
// In non-dev, an unset PUBLIC_BASE_URL fails fast (throws) rather than trusting forged headers.

import type { FastifyRequest } from "fastify";

function firstHeader(value: string | string[] | undefined): string | undefined {
  if (Array.isArray(value)) return value[0];
  return value;
}

// Treat only an explicit dev/test NODE_ENV as "dev". Anything else (production, staging, or unset)
// is non-dev and REQUIRES PUBLIC_BASE_URL (fail-closed: an unset/unknown NODE_ENV is NOT dev, so we
// never silently trust forged headers in an unconfigured deploy).
function isDevEnv(): boolean {
  const env = process.env["NODE_ENV"];
  return env === "development" || env === "test";
}

export function publicBase(request: FastifyRequest): string {
  const configured = process.env["PUBLIC_BASE_URL"];
  if (configured && configured.length > 0) {
    return configured.replace(/\/+$/, "");
  }

  // os-1: outside dev/test, refuse to derive the origin from attacker-controllable headers.
  if (!isDevEnv()) {
    throw new Error(
      "PUBLIC_BASE_URL is required outside dev/test: the OAuth redirect_uri and post-success " +
        "redirect base must not be derived from the (forgeable) Host / X-Forwarded-* headers.",
    );
  }

  // DEV/TEST ONLY below this line.
  const forwardedProto = firstHeader(request.headers["x-forwarded-proto"]);
  const forwardedHost = firstHeader(request.headers["x-forwarded-host"]);
  const proto = forwardedProto ?? request.protocol;
  const host = forwardedHost ?? firstHeader(request.headers["host"]);

  if (!host) {
    // Last resort: a localhost default for local dev where no Host header is present.
    return `${proto}://localhost`;
  }
  return `${proto}://${host}`;
}

// The localhost dev default for the SPA origin. Outside dev/test an unset WEB_ORIGIN means the
// deploy is misconfigured; this default is harmless (it is same-origin to nothing in prod) and
// surfaces the misconfiguration as a CORS block / visibly-wrong redirect rather than a forged-header
// trust.
const DEFAULT_WEB_ORIGIN = "http://localhost:5173";

// webOrigins: the configured SPA origin allowlist, parsed from WEB_ORIGIN as a COMMA-SEPARATED list.
// This is the single source of truth both the CORS registration (apps/api/src/index.ts) and webBase
// read, so they never disagree on what the SPA origin is.
//
// A list (not a single value) is required because the deployed SPA can be reachable at more than one
// origin (apex + www, a custom domain alongside the platform-generated URL). @fastify/cors reflects
// whichever request Origin matches an entry and blocks every other (the prod-only posture: localhost
// is NOT listed in prod, so a local dev SPA hitting the prod api stays blocked by design).
//
// Each entry is trimmed and stripped of trailing slashes (an Origin header never carries a path or
// trailing slash, so a configured "https://app/" would otherwise byte-mismatch and silently block).
// Empty entries (trailing/doubled commas) are dropped; an all-empty value falls back to the dev
// default.
//
// sec-1 (security): a literal "*" entry is a CORS misconfiguration. @fastify/cors reflecting "*"
// with credentials:true is rejected by browsers, and a wildcard origin defeats the same-origin CSRF
// posture the local-mode cookie-mutation gate relies on (the gate's exact-match `includes` would
// then admit a request whose Origin is the literal string "*"). So we DROP any "*" entry from the
// allowlist entirely; it never reaches CORS or the gate. assertWebOriginNotWildcard() (called at
// boot) additionally surfaces the misconfiguration loudly rather than silently dropping it.
export function webOrigins(): string[] {
  const configured = process.env["WEB_ORIGIN"];
  const parsed = (configured ?? "")
    .split(",")
    .map((entry) => entry.trim().replace(/\/+$/, ""))
    .filter((entry) => entry.length > 0 && entry !== "*");
  return parsed.length > 0 ? parsed : [DEFAULT_WEB_ORIGIN];
}

// sec-1 (security): a wildcard origin is fundamentally incompatible with the local-auth same-origin
// posture (the cookie-mutation CSRF gate is meaningless against "*"). webOrigins() already drops a
// "*" entry from the live allowlist; this surfaces the misconfiguration LOUDLY at boot so an operator
// notices rather than silently running with one fewer (or, if "*" was the only value, the dev
// default) origin. In AUTH_MODE=local it is an ERROR (the cookie path is the whole auth model); in
// other modes it is a WARNING. The boot caller decides whether to log warn vs error.
export function webOriginHasWildcard(): boolean {
  return (process.env["WEB_ORIGIN"] ?? "")
    .split(",")
    .map((entry) => entry.trim())
    .includes("*");
}

// webBase: the CANONICAL SPA origin (the FIRST webOrigins entry), used as the base the OAuth callback
// resolves the validated safe returnTo PATH against for the FINAL browser redirect. The api and the
// SPA live on different origins (api :4000, SPA :5173), so the post-round-trip Location MUST point
// at the web origin, NOT publicBase (the api origin), or the founder lands on a 404 at the api.
//
// A single value (not the full list) because a redirect can target only one origin; the first
// configured origin is the canonical one. safeReturnTo still validates the value is a same-origin
// PATH (no open redirect); only the base it resolves against changes from publicBase to this origin.
export function webBase(): string {
  return webOrigins()[0] ?? DEFAULT_WEB_ORIGIN;
}
