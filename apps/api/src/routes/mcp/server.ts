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
import { registerExtraTools, type AskRouter, type PrismaGetter } from "./tools.js";
import { auditedToolHandler, type AuditWriter } from "./audit.js";

const MCP_SERVER_NAME = "connectai-bank";
const MCP_SERVER_VERSION = "0.1.0";

export interface BuildMcpServerOptions {
  /** Injectable query dispatch (defaults to the real tool-bus binding). */
  dispatch?: QueryDispatch;
  /** Optional logger threaded into the tool handlers (a thrown dispatch is logged). */
  logger?: AppLogger;
  /** Injectable ask router (defaults to routeAndAnswer). */
  router?: AskRouter;
  /** Injectable prisma getter for list_sources (defaults to the query singleton). */
  prismaGetter?: PrismaGetter;
  /** M4: effective raw-egress for this request (default true = raw). */
  rawEgress?: boolean;
  /** M4: when present, every tool call writes one McpAccessLog row. */
  audit?: AuditWriter;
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

  const rawEgress = opts.rawEgress ?? true;
  const searchInner = makeSearchHandler(principal, opts.dispatch, opts.logger, rawEgress);
  server.registerTool(
    "search",
    {
      title: searchAnnotations.title,
      description: searchDescription,
      inputSchema: searchInputSchema,
      annotations: searchAnnotations,
    },
    opts.audit
      ? auditedToolHandler("search", "semantic_search", principal, searchInner, opts.audit)
      : searchInner,
  );

  // M3: the rest of the read-only primitives + ask + list_sources.
  registerExtraTools(server, principal, {
    ...(opts.dispatch ? { dispatch: opts.dispatch } : {}),
    ...(opts.router ? { router: opts.router } : {}),
    ...(opts.prismaGetter ? { prismaGetter: opts.prismaGetter } : {}),
    ...(opts.logger ? { logger: opts.logger } : {}),
    rawEgress,
    ...(opts.audit ? { audit: opts.audit } : {}),
  });

  return server;
}
