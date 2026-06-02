// publicBase: derive the externally-reachable origin for a request, so the OAuth redirect_uri and
// the Location header are correct behind a proxy. Re-implements the Stafr `publicBase(req)` guard
// for Fastify.
//
// The redirect_uri MUST byte-match the value registered in the Google console. Precedence:
//   1. PUBLIC_BASE_URL env (explicit, the production-correct value).
//   2. x-forwarded-proto + x-forwarded-host (a fronting proxy / load balancer).
//   3. request.protocol + the Host header.
// Misconfigured PUBLIC_BASE_URL / forwarded headers is the most likely live-test failure (spec
// Risks), so PUBLIC_BASE_URL is the recommended production setting.

import type { FastifyRequest } from "fastify";

function firstHeader(value: string | string[] | undefined): string | undefined {
  if (Array.isArray(value)) return value[0];
  return value;
}

export function publicBase(request: FastifyRequest): string {
  const configured = process.env["PUBLIC_BASE_URL"];
  if (configured && configured.length > 0) {
    return configured.replace(/\/+$/, "");
  }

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
