// The MCP `search` tool: the M1 read-only retrieval primitive.
//
// `search` is the owner's agent's window onto the governed-raw substrate. It maps
// 1:1 onto the existing semantic_search tool body via the tool-bus binding
// (dispatchQueryTool), so the agent's call runs through the SAME audited,
// workspace-scoped pipeline the in-app /query path uses: raw-only hybrid retrieval
// (dense pgvector + lexical FTS, RRF-fused), ACT-R re-rank, parent retrieval.
//
// SR-1: the workspace is bound from the authenticated principal (server-side) into
// the AppContext, NEVER a tool argument. The input schema deliberately has NO
// workspaceId field; the tool bus additionally forbids/strips such a field. The
// dispatch is injected so the handler is unit-testable without the bus/DB. No em
// dashes (CLAUDE.md).

import { randomUUID } from "node:crypto";
import { z } from "zod";
import type { CallToolResult } from "@modelcontextprotocol/sdk/types.js";
import type { AppContext, AppLogger } from "../../application/context.js";
import type { AppResult } from "../../application/result.js";
import { dispatchQueryTool } from "../../application/services/query/tool-bus-binding.js";
import { toSearchToolResult, searchUnavailableResult } from "./search-result.js";
import { timeContextSchema, resolveTimeContext } from "./time-context.js";
import type { McpPrincipal } from "./dev-principal.js";

/** Provider source types the substrate can be filtered to (mirrors the bus). */
const SOURCE_TYPE = z.enum(["GMAIL", "CALENDAR", "SLACK", "GRANOLA"]);

/**
 * The model-facing input schema (a zod raw shape, as registerTool expects).
 * Mirrors the semantic_search bus schema constraints; NO workspace field (SR-1).
 */
export const searchInputSchema = {
  query: z.string().min(1).describe("Natural-language search over all connected sources."),
  topK: z
    .number()
    .int()
    .min(1)
    .max(25)
    .optional()
    .describe("Max passages to return (1-25, default 8)."),
  sourceTypes: z
    .array(SOURCE_TYPE)
    .optional()
    .describe("Restrict to these provider source types."),
  dateFrom: z.string().optional().describe("ISO lower bound on occurredAt."),
  dateTo: z.string().optional().describe("ISO upper bound on occurredAt."),
  // MCP-edge time context: localizes the result timestamps to the caller's tz. Stripped
  // before the tool-bus dispatch (never reaches the SR-1 / drift-locked bus schema).
  ...timeContextSchema,
} as const;

/** Read-only, closed-world annotations (hints; enforcement is server-side). */
export const searchAnnotations = {
  title: "Search the information bank",
  readOnlyHint: true,
  openWorldHint: false,
} as const;

export const searchDescription =
  "Search the owner's connected sources (email, calendar, chat, meeting notes) " +
  "for passages relevant to a natural-language query. Returns ranked raw excerpts " +
  "with source links you can cite.";

type SearchArgs = {
  query: string;
  topK?: number;
  sourceTypes?: ("GMAIL" | "CALENDAR" | "SLACK" | "GRANOLA")[];
  dateFrom?: string;
  dateTo?: string;
  timezone?: string;
  as_of_local?: string;
};

/** The dispatch seam (defaults to the real tool-bus binding; injectable for tests). */
export type QueryDispatch = (
  ctx: AppContext,
  toolName: string,
  modelArgs: unknown,
) => Promise<AppResult<unknown>>;

/**
 * Build the `search` tool callback bound to a principal. The workspace + user are
 * taken from the principal (SR-1); the clock is server-bound (ctx.now). The
 * dispatch defaults to dispatchQueryTool and is injectable for unit tests. An
 * optional logger surfaces a thrown dispatch server-side.
 */
export function makeSearchHandler(
  principal: McpPrincipal,
  dispatch: QueryDispatch = dispatchQueryTool,
  logger?: AppLogger,
) {
  return async function searchHandler(args: SearchArgs): Promise<CallToolResult> {
    // EVERYTHING the handler does is inside the try, so the no-internal-leak
    // guarantee is structural, not just behavioral: the MCP SDK serializes any
    // thrown error.message verbatim into the tool result, so a throw anywhere here
    // (ctx construction, dispatch, mapping) must be caught and clean-declined. Any
    // future MCP tool MUST follow this same catch-and-clean-decline pattern.
    try {
      const ctx: AppContext = {
        requestId: randomUUID(),
        actor: { userId: principal.userId, workspaceId: principal.workspaceId },
        // The clock stays server-bound. The MCP-edge time params drive a SEPARATE
        // display/anchor TimeContext only, never ctx.now (time-context.ts invariant).
        now: new Date(),
        ...(logger ? { logger } : {}),
      };
      const timeContext = resolveTimeContext(args, ctx.now);
      // The time params are stripped here: the bus dispatch below never receives them, so
      // the SR-1 forbidden-field / closed-schema / drift guards remain valid.
      const result = await dispatch(ctx, "semantic_search", {
        query: args.query,
        ...(args.topK !== undefined ? { topK: args.topK } : {}),
        ...(args.sourceTypes !== undefined ? { sourceTypes: args.sourceTypes } : {}),
        ...(args.dateFrom !== undefined ? { dateFrom: args.dateFrom } : {}),
        ...(args.dateTo !== undefined ? { dateTo: args.dateTo } : {}),
      });
      return toSearchToolResult(args.query, result, timeContext);
    } catch (err) {
      // The tool-bus dispatch already fails closed to an AppResult, so a THROW here
      // is unexpected. Enforce the boundary guarantee anyway: never let an internal
      // error message reach the model/client; log it server-side and clean-decline.
      logger?.error({ err }, "mcp search dispatch threw");
      return searchUnavailableResult();
    }
  };
}
