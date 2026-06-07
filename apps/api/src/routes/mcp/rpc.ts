// Shared JSON-RPC 2.0 error shaping for the MCP endpoint.
//
// The MCP endpoint answers in JSON-RPC, so its protocol-level failures (401, 403,
// 405, and the defensive 500) all carry a JSON-RPC error object rather than the
// app's {ok,data} envelope. This module is the single source of that shape, used
// both by the pre-hijack early returns (via Fastify reply) and by the post-hijack
// catch (which must write directly to the raw ServerResponse because Fastify no
// longer owns the response). Centralizing it keeps the wire shape consistent and
// makes the raw-write branch unit-testable. No em dashes (CLAUDE.md).

import type { ServerResponse } from "node:http";

/** A JSON-RPC 2.0 error object (id null: these are pre-dispatch protocol errors). */
export function rpcError(code: number, message: string): Record<string, unknown> {
  return { jsonrpc: "2.0", error: { code, message }, id: null };
}

/**
 * Write a JSON-RPC error directly to a raw ServerResponse (the post-hijack path).
 * If headers were already sent (the transport had begun writing), just end the
 * response, do not attempt a second writeHead (which would throw
 * ERR_HTTP_HEADERS_SENT). Returns nothing; the response is closed either way.
 */
export function writeRawRpcError(
  raw: ServerResponse,
  httpStatus: number,
  code: number,
  message: string,
): void {
  if (raw.headersSent) {
    raw.end();
    return;
  }
  raw.writeHead(httpStatus, { "content-type": "application/json" });
  raw.end(JSON.stringify(rpcError(code, message)));
}
