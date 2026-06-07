// M3 tool surface: the read-only primitives + the high-level ask + list_sources.
//
// Each primitive maps 1:1 onto an existing tool-bus query tool via
// dispatchQueryTool, REUSING the bus zod input schemas (so they stay in sync and
// remain SR-1-clean, no workspaceId field). `ask` wraps routeAndAnswer (classify
// -> dispatch -> compose -> faithfulness gate). `list_sources` is a thin
// privacy-safe read of ProviderConnection (provider + status only, NEVER the
// accountLabel). Every handler binds the workspace from the principal (SR-1) and
// catches a thrown dispatch into a generic clean-decline (the M1 boundary
// guarantee). Dispatch / router / prisma are injectable for tests. No em dashes
// (CLAUDE.md).

import { randomUUID } from "node:crypto";
import { z } from "zod";
import type { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import type { CallToolResult } from "@modelcontextprotocol/sdk/types.js";
import type { PrismaClient } from "@connectai/database";
import type { AppContext, AppLogger } from "../../application/context.js";
import type { AppResult } from "../../application/result.js";
import { dispatchQueryTool } from "../../application/services/query/tool-bus-binding.js";
import { routeAndAnswer } from "../../application/services/query/router.js";
import { getQueryPrisma } from "../../application/services/query/tools/runtime-deps.js";
import {
  getEntitySchema,
  queryFactsSchema,
  whatsChangedSchema,
  structuredQuerySchema,
} from "../../application/services/query/tools/schemas.js";
import { toGenericToolResult, toAskResult, unavailableResult } from "./tool-result.js";
import { auditedToolHandler, type AuditWriter } from "./audit.js";
import type { QueryDispatch } from "./search-tool.js";
import type { McpPrincipal } from "./dev-principal.js";

const READ_ONLY = { readOnlyHint: true, openWorldHint: false } as const;

export type AskRouter = (ctx: AppContext, question: string) => Promise<AppResult<unknown>>;
export type PrismaGetter = () => PrismaClient;

export interface RegisterToolsOptions {
  dispatch?: QueryDispatch;
  router?: AskRouter;
  prismaGetter?: PrismaGetter;
  logger?: AppLogger;
  /** M4: effective raw-egress (gates the raw bodies `ask` would otherwise quote). */
  rawEgress?: boolean;
  /** M4: when present, every tool call writes one McpAccessLog row. */
  audit?: AuditWriter;
}

function makeCtx(principal: McpPrincipal, logger?: AppLogger): AppContext {
  return {
    requestId: randomUUID(),
    actor: { userId: principal.userId, workspaceId: principal.workspaceId },
    now: new Date(),
    ...(logger ? { logger } : {}),
  };
}

/** A handler that dispatches one bus query tool and maps the result generically. */
export function makeQueryToolHandler(
  principal: McpPrincipal,
  busTool: string,
  label: string,
  dispatch: QueryDispatch = dispatchQueryTool,
  logger?: AppLogger,
) {
  return async function handler(args: Record<string, unknown>): Promise<CallToolResult> {
    try {
      return toGenericToolResult(label, await dispatch(makeCtx(principal, logger), busTool, args));
    } catch (err) {
      logger?.error({ err }, `mcp ${busTool} dispatch threw`);
      return unavailableResult();
    }
  };
}

/** The high-level `ask` handler (wraps routeAndAnswer). */
export function makeAskHandler(
  principal: McpPrincipal,
  router: AskRouter = routeAndAnswer,
  logger?: AppLogger,
  rawEgress = true,
) {
  return async function handler(args: { question: string }): Promise<CallToolResult> {
    try {
      return toAskResult(await router(makeCtx(principal, logger), args.question), rawEgress);
    } catch (err) {
      logger?.error({ err }, "mcp ask threw");
      return unavailableResult();
    }
  };
}

/** list_sources: provider + status only, workspace-scoped, NEVER the accountLabel. */
export function makeListSourcesHandler(
  principal: McpPrincipal,
  prismaGetter: PrismaGetter = getQueryPrisma,
  logger?: AppLogger,
) {
  return async function handler(): Promise<CallToolResult> {
    try {
      const prisma = prismaGetter();
      const sources = await prisma.providerConnection.findMany({
        where: { workspaceId: principal.workspaceId },
        select: { provider: true, status: true },
        orderBy: { provider: "asc" },
      });
      return {
        content: [{ type: "text", text: `Connected sources: ${sources.length}.` }],
        structuredContent: { sources },
      };
    } catch (err) {
      logger?.error({ err }, "mcp list_sources threw");
      return unavailableResult();
    }
  };
}

/** Register the M3 primitives + ask + list_sources on an MCP server. */
export function registerExtraTools(
  server: McpServer,
  principal: McpPrincipal,
  opts: RegisterToolsOptions = {},
): void {
  const primitives: Array<{ name: string; title: string; description: string; schema: Record<string, z.ZodTypeAny>; bus: string }> = [
    {
      name: "get_entity",
      title: "Get an entity",
      description:
        "Return the current consolidated view of one entity (person, company, deal, project): its current facts, one-hop links, and source breadcrumbs. One of entityId or name is required.",
      schema: { ...getEntitySchema },
      bus: "get_entity",
    },
    {
      name: "query_facts",
      title: "Query facts",
      description: "Look up current derived facts by key, entity type, or value across the company brain.",
      schema: { ...queryFactsSchema },
      bus: "query_facts",
    },
    {
      name: "whats_changed",
      title: "What changed",
      description: "List facts that changed (new or superseded) since a given time.",
      schema: { ...whatsChangedSchema },
      bus: "whats_changed",
    },
    {
      name: "structured_query",
      title: "Structured query",
      description: "Run a structured count, aggregate, or ranking over the connected sources.",
      schema: { ...structuredQuerySchema },
      bus: "structured_query",
    },
  ];

  // Apply the M4 audit wrapper when an audit writer is present (busTool drives the
  // redactor; null for ask / list_sources, which have no free-text bus input).
  const audited = <A>(name: string, busTool: string | null, inner: (args: A) => Promise<CallToolResult>) =>
    opts.audit ? auditedToolHandler(name, busTool, principal, inner, opts.audit) : inner;

  for (const p of primitives) {
    server.registerTool(
      p.name,
      { title: p.title, description: p.description, inputSchema: p.schema, annotations: { title: p.title, ...READ_ONLY } },
      audited(p.name, p.bus, makeQueryToolHandler(principal, p.bus, p.title, opts.dispatch, opts.logger)),
    );
  }

  server.registerTool(
    "list_sources",
    {
      title: "List connected sources",
      description: "List the connected sources (provider + status) for this workspace.",
      inputSchema: {},
      annotations: { title: "List connected sources", ...READ_ONLY },
    },
    audited("list_sources", null, makeListSourcesHandler(principal, opts.prismaGetter, opts.logger)),
  );

  server.registerTool(
    "ask",
    {
      title: "Ask the company brain",
      description:
        "Ask a natural-language question. ConnectAI retrieves across your connected sources, composes a grounded answer, and returns citations.",
      inputSchema: { question: z.string().min(1).describe("A natural-language question about the company.") },
      annotations: { title: "Ask the company brain", ...READ_ONLY },
    },
    audited("ask", null, makeAskHandler(principal, opts.router, opts.logger, opts.rawEgress ?? true)),
  );
}
