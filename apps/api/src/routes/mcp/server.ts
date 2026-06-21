// Build a per-request McpServer for an authenticated principal.
//
// The Streamable HTTP transport runs STATELESS (a fresh server + transport per
// POST), so this builder is called once per request with the resolved principal
// bound into the tool handlers. M1 registers exactly ONE tool, `search`
// (read-only). M3 adds the rest of the read-only primitives + list_sources. The
// server runs no ConnectAI inference (the old `ask` compose tool was removed); the
// calling agent composes over the returned substrate.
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
import { registerExtraTools, type PrismaGetter } from "./tools.js";
import { auditedToolHandler, type AuditWriter } from "./audit.js";

const MCP_SERVER_NAME = "connectai-bank";
const MCP_SERVER_VERSION = "0.1.0";

// Server-wide guidance surfaced to the calling agent (Codex reads this from the
// initialize response; other clients may add it to the system prompt). Teaches the
// inference-free contract and the timezone convention so the agent fills the optional
// time params instead of getting UTC-skewed dates. No em dashes (CLAUDE.md).
const MCP_INSTRUCTIONS =
  "This is ConnectAI's read-only company-brain MCP server. It runs no inference: the " +
  "tools return the retrieved substrate (raw passages, facts, entities) with per-source " +
  "citations, and YOU compose the answer and cite the sources.\n\n" +
  "Timestamps are stored in UTC. For the time-relevant tools (search, whats_changed, " +
  "structured_query): pass your IANA `timezone` (e.g. America/New_York) and your current " +
  "local time as `as_of_local` (an offset-bearing ISO-8601 string) so results are " +
  "localized and relative windows anchor to your local now. Resolve any relative dates " +
  "the user gives (this week, last month) into absolute ISO bounds yourself and pass them " +
  "as dateFrom/dateTo or since/until. If you do not know the user's timezone, omit both " +
  "params and the server uses UTC.";

export interface BuildMcpServerOptions {
  /** Injectable query dispatch (defaults to the real tool-bus binding). */
  dispatch?: QueryDispatch;
  /** Optional logger threaded into the tool handlers (a thrown dispatch is logged). */
  logger?: AppLogger;
  /** Injectable prisma getter for list_sources (defaults to the query singleton). */
  prismaGetter?: PrismaGetter;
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
    { capabilities: { tools: {} }, instructions: MCP_INSTRUCTIONS },
  );

  const searchInner = makeSearchHandler(principal, opts.dispatch, opts.logger);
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

  // M3: the rest of the read-only primitives + list_sources.
  registerExtraTools(server, principal, {
    ...(opts.dispatch ? { dispatch: opts.dispatch } : {}),
    ...(opts.prismaGetter ? { prismaGetter: opts.prismaGetter } : {}),
    ...(opts.logger ? { logger: opts.logger } : {}),
    ...(opts.audit ? { audit: opts.audit } : {}),
  });

  return server;
}
