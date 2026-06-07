// rpcError + writeRawRpcError: the shared JSON-RPC error shaping for the MCP
// endpoint. writeRawRpcError is the post-hijack raw-write used by the defensive
// 500 catch; both its branches (headers not yet sent / already sent) are covered
// here with a fake ServerResponse, since the live 500 path is an SDK-internal
// failure that is hard to trigger over HTTP.

import { describe, expect, it, vi } from "vitest";
import type { ServerResponse } from "node:http";
import { rpcError, writeRawRpcError } from "../../src/routes/mcp/rpc.js";

describe("rpcError", () => {
  it("builds a JSON-RPC 2.0 error object with a null id", () => {
    expect(rpcError(-32000, "Method Not Allowed")).toEqual({
      jsonrpc: "2.0",
      error: { code: -32000, message: "Method Not Allowed" },
      id: null,
    });
  });
});

describe("writeRawRpcError", () => {
  it("writes status + JSON-RPC body when headers have NOT been sent", () => {
    const writeHead = vi.fn();
    const end = vi.fn();
    const raw = { headersSent: false, writeHead, end } as unknown as ServerResponse;

    writeRawRpcError(raw, 500, -32603, "Internal error");

    expect(writeHead).toHaveBeenCalledWith(500, { "content-type": "application/json" });
    expect(end).toHaveBeenCalledTimes(1);
    const body = JSON.parse((end.mock.calls[0]![0] as string));
    expect(body).toEqual({ jsonrpc: "2.0", error: { code: -32603, message: "Internal error" }, id: null });
  });

  it("only ends the response (no second writeHead) when headers were already sent", () => {
    const writeHead = vi.fn();
    const end = vi.fn();
    const raw = { headersSent: true, writeHead, end } as unknown as ServerResponse;

    writeRawRpcError(raw, 500, -32603, "Internal error");

    expect(writeHead).not.toHaveBeenCalled();
    expect(end).toHaveBeenCalledWith();
  });
});
