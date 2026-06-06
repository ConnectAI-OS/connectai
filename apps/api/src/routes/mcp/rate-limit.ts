// M4 rate limiting for the MCP surface.
//
// @fastify/rate-limit is registered globally but allow-lists every non-MCP path,
// so only the MCP endpoint (/mcp) and the OAuth AS endpoints (/mcp/oauth/*,
// /.well-known/*) are limited; the rest of the app is untouched. Keyed by client
// IP for v1 (per-client/per-workspace keying off the JWT is an M5 refinement: the
// bearer is not parsed at the rate-limit hook stage). The budget is
// MCP_RATE_LIMIT_MAX requests/minute (default 120). No em dashes (CLAUDE.md).

import type { FastifyInstance } from "fastify";
import rateLimit from "@fastify/rate-limit";

const DEFAULT_MAX = 120;

/** Paths that ARE rate-limited (the MCP endpoint + the OAuth AS surface). */
export function isMcpRateLimitedPath(path: string): boolean {
  return path.startsWith("/mcp") || path.startsWith("/.well-known/");
}

export function registerMcpRateLimit(app: FastifyInstance): void {
  // Guard against a misconfigured env (e.g. "" -> 0 would deny the whole MCP
  // surface, a non-numeric value -> NaN): fall back to the default unless the
  // parsed value is a positive finite integer.
  const parsed = Number(process.env["MCP_RATE_LIMIT_MAX"]);
  const max = Number.isInteger(parsed) && parsed > 0 ? parsed : DEFAULT_MAX;
  // app.register is deferred until ready(); buildServer stays synchronous.
  void app.register(rateLimit, {
    global: true,
    max,
    timeWindow: "1 minute",
    allowList: (req) => !isMcpRateLimitedPath((req.url.split("?")[0] ?? req.url)),
    keyGenerator: (req) => req.ip,
  });
}
