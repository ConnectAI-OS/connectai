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

// webBase: the configured WEB ORIGIN (the SPA's origin), used as the base the OAuth callback
// resolves the validated safe returnTo PATH against for the FINAL browser redirect. The api and the
// SPA live on different origins (api :4000, SPA :5173), so the post-round-trip Location MUST point
// at the web origin, NOT publicBase (the api origin), or the founder lands on a 404 at the api.
//
// This reuses the SAME WEB_ORIGIN env M5a's CORS config already scopes against (apps/api/src/index.ts),
// with the same localhost dev default, so CORS and the post-connect redirect agree on the SPA origin.
// safeReturnTo still validates the value is a same-origin PATH (no open redirect); only the base it
// resolves against changes from publicBase to this web origin.
export function webBase(): string {
  const configured = process.env["WEB_ORIGIN"];
  if (configured && configured.length > 0) {
    return configured.replace(/\/+$/, "");
  }
  // Mirror the CORS default. Outside dev/test, an unset WEB_ORIGIN means the deploy is
  // misconfigured; the localhost default is harmless (it is same-origin to nothing in prod) and
  // surfaces the misconfiguration as a visible wrong redirect rather than a forged-header trust.
  return "http://localhost:5173";
}
