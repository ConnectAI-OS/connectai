// Build a per-request McpServer for an authenticated principal.
//
// The Streamable HTTP transport runs STATELESS (a fresh server + transport per
// POST), so this builder is called once per request with the resolved principal
// bound into the tool handlers. M1 registers exactly ONE tool, `search`
// (read-only). M3 adds the rest of the primitives + `ask`.
//
// The dispatch seam is threaded down to the search handler so an integration test
// can run the real tool bus while a unit test injects a fake. No em dashes
// (CLAUDE.md).

import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import {
  makeSearchHandler,
  searchInputSchema,
  searchAnnotations,
  searchDescription,
  type QueryDispatch,
} from "./search-tool.js";
import type { AppLogger } from "../../application/context.js";
import type { McpPrincipal } from "./dev-principal.js";

const MCP_SERVER_NAME = "connectai-bank";
const MCP_SERVER_VERSION = "0.1.0";

export interface BuildMcpServerOptions {
  /** Injectable query dispatch (defaults to the real tool-bus binding). */
  dispatch?: QueryDispatch;
  /** Optional logger threaded into the tool handlers (a thrown dispatch is logged). */
  logger?: AppLogger;
}

/** Construct the MCP server for one request, with tools bound to the principal. */
export function buildMcpServer(
  principal: McpPrincipal,
  opts: BuildMcpServerOptions = {},
): McpServer {
  const server = new McpServer(
    { name: MCP_SERVER_NAME, version: MCP_SERVER_VERSION },
    { capabilities: { tools: {} } },
  );

  server.registerTool(
    "search",
    {
      title: searchAnnotations.title,
      description: searchDescription,
      inputSchema: searchInputSchema,
      annotations: searchAnnotations,
    },
    makeSearchHandler(principal, opts.dispatch, opts.logger),
  );

  return server;
}
