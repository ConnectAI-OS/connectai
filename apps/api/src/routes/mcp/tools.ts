// M3 tool surface: the read-only primitives + list_sources.
//
// Each primitive maps 1:1 onto an existing tool-bus query tool via
// dispatchQueryTool, REUSING the bus zod input schemas (so they stay in sync and
// remain SR-1-clean, no workspaceId field). `list_sources` is a thin
// privacy-safe read of ProviderConnection (provider + status only, NEVER the
// accountLabel). Every handler binds the workspace from the principal (SR-1) and
// catches a thrown dispatch into a generic clean-decline (the M1 boundary
// guarantee). Dispatch / prisma are injectable for tests.
//
// The MCP server is deliberately INFERENCE-FREE: the read-only tools return the
// retrieved substrate (raw passages, facts, entities) with per-row citations and
// let the calling agent (Claude / Codex / Cursor) compose. The old `ask` tool
// (classify -> dispatch -> compose -> faithfulness gate) was the one tool that ran
// ConnectAI's own inference; it was removed so MCP clients never depend on our
// compose model. The router (routeAndAnswer) lives on for the non-MCP /query path.
// No em dashes (CLAUDE.md).

import { randomUUID } from "node:crypto";
import { z } from "zod";
import type { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import type { CallToolResult } from "@modelcontextprotocol/sdk/types.js";
import type { PrismaClient } from "@connectai/database";
import type { AppContext, AppLogger } from "../../application/context.js";
import { dispatchQueryTool } from "../../application/services/query/tool-bus-binding.js";
import { getQueryPrisma } from "../../application/services/query/tools/runtime-deps.js";
import {
  getEntitySchema,
  queryFactsSchema,
  whatsChangedSchema,
  structuredQuerySchema,
} from "../../application/services/query/tools/schemas.js";
import { toGenericToolResult, unavailableResult } from "./tool-result.js";
import { auditedToolHandler, type AuditWriter } from "./audit.js";
import { timeContextSchema, resolveTimeContext, stripTimeParams } from "./time-context.js";
import type { QueryDispatch } from "./search-tool.js";
import type { McpPrincipal } from "./dev-principal.js";

const READ_ONLY = { readOnlyHint: true, openWorldHint: false } as const;

export type PrismaGetter = () => PrismaClient;

export interface RegisterToolsOptions {
  dispatch?: QueryDispatch;
  prismaGetter?: PrismaGetter;
  logger?: AppLogger;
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

/**
 * A handler that dispatches one bus query tool and maps the result generically. When
 * `timeRelevant` is set, the handler reads the MCP-edge time params (timezone /
 * as_of_local), STRIPS them before the bus dispatch (so the SR-1 / drift-locked bus
 * schema never sees a clock field), localizes the result timestamps, and anchors the
 * `whats_changed` upper-bound default to the caller's local now. The clock stays
 * server-bound (ctx.now); the time params drive a separate display/anchor context only.
 */
export function makeQueryToolHandler(
  principal: McpPrincipal,
  busTool: string,
  label: string,
  dispatch: QueryDispatch = dispatchQueryTool,
  logger?: AppLogger,
  timeRelevant = false,
) {
  return async function handler(args: Record<string, unknown>): Promise<CallToolResult> {
    try {
      const ctx = makeCtx(principal, logger);
      if (!timeRelevant) {
        return toGenericToolResult(label, await dispatch(ctx, busTool, args));
      }
      const timeContext = resolveTimeContext(args, ctx.now);
      const busArgs = stripTimeParams(args);
      // Anchor the whats_changed upper bound to the caller's local now when they gave one
      // and left `until` open. This is a default the caller could equally have passed as
      // `until`, so it grants no new capability. With no as_of_local, fall through to the
      // tool body's server-now default (byte-identical to today).
      if (busTool === "whats_changed" && args["as_of_local"] !== undefined && busArgs["until"] === undefined) {
        busArgs["until"] = timeContext.effectiveNow.toISOString();
      }
      return toGenericToolResult(label, await dispatch(ctx, busTool, busArgs), timeContext);
    } catch (err) {
      logger?.error({ err }, `mcp ${busTool} dispatch threw`);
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
      // list_sources lists connections, not content, so it has no per-row breadcrumb to
      // cite: it is the one citation-less tool. It still emits `citations: []` so every
      // tool result carries the same uniform shape for a structured client.
      return {
        content: [{ type: "text", text: `Connected sources: ${sources.length}.` }],
        structuredContent: { sources, citations: [] },
      };
    } catch (err) {
      logger?.error({ err }, "mcp list_sources threw");
      return unavailableResult();
    }
  };
}

/** Register the M3 primitives + list_sources on an MCP server. */
export function registerExtraTools(
  server: McpServer,
  principal: McpPrincipal,
  opts: RegisterToolsOptions = {},
): void {
  const primitives: Array<{
    name: string;
    title: string;
    description: string;
    schema: Record<string, z.ZodTypeAny>;
    bus: string;
    timeRelevant?: boolean;
  }> = [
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
      description:
        "List facts that changed (new or superseded) since a given time. Pass timezone / as_of_local to localize the result and anchor the time window to your local now.",
      schema: { ...whatsChangedSchema, ...timeContextSchema },
      bus: "whats_changed",
      timeRelevant: true,
    },
    {
      name: "structured_query",
      title: "Structured query",
      description:
        "Run a structured count, aggregate, or ranking over the connected sources. Pass timezone / as_of_local to localize the result timestamps to your local time.",
      schema: { ...structuredQuerySchema, ...timeContextSchema },
      bus: "structured_query",
      timeRelevant: true,
    },
  ];

  // Apply the M4 audit wrapper when an audit writer is present (busTool drives the
  // redactor; null for list_sources, which has no free-text bus input).
  const audited = <A>(name: string, busTool: string | null, inner: (args: A) => Promise<CallToolResult>) =>
    opts.audit ? auditedToolHandler(name, busTool, principal, inner, opts.audit) : inner;

  for (const p of primitives) {
    server.registerTool(
      p.name,
      { title: p.title, description: p.description, inputSchema: p.schema, annotations: { title: p.title, ...READ_ONLY } },
      audited(
        p.name,
        p.bus,
        makeQueryToolHandler(principal, p.bus, p.title, opts.dispatch, opts.logger, p.timeRelevant ?? false),
      ),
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
}
