// M3 tool handlers: makeQueryToolHandler, makeListSourcesHandler.

import { describe, expect, it, vi } from "vitest";
import {
  makeQueryToolHandler,
  makeListSourcesHandler,
  registerExtraTools,
} from "../../src/routes/mcp/tools.js";
import type { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import type { AppContext } from "../../src/application/context.js";
import type { AppResult } from "../../src/application/result.js";

const principal = { userId: "user_1", workspaceId: "ws_1" };

describe("registerExtraTools", () => {
  it("registers the read-only primitives + list_sources, and NEVER an `ask` tool (no MCP inference)", () => {
    const registered: string[] = [];
    const fakeServer = {
      registerTool: (name: string) => {
        registered.push(name);
      },
    } as unknown as McpServer;

    registerExtraTools(fakeServer, principal);

    expect(registered).toEqual([
      "get_entity",
      "query_facts",
      "whats_changed",
      "structured_query",
      "list_sources",
    ]);
    expect(registered).not.toContain("ask");
  });
});

describe("makeQueryToolHandler", () => {
  it("dispatches the named bus tool with the principal-bound context (SR-1) and maps the result", async () => {
    const calls: Array<{ ctx: AppContext; tool: string; args: unknown }> = [];
    const dispatch = vi.fn(async (ctx: AppContext, tool: string, args: unknown): Promise<AppResult<unknown>> => {
      calls.push({ ctx, tool, args });
      return { ok: true, data: { facts: [], citations: [], freshness: {} } };
    });
    const handler = makeQueryToolHandler(principal, "query_facts", "Query facts", dispatch);
    await handler({ factKey: "acme.renewal" });
    expect(calls[0]!.tool).toBe("query_facts");
    expect(calls[0]!.ctx.actor).toEqual({ userId: "user_1", workspaceId: "ws_1" });
    expect(calls[0]!.args).toEqual({ factKey: "acme.renewal" });
    expect(calls[0]!.args).not.toHaveProperty("workspaceId");
  });

  it("catches a thrown dispatch into a generic in-band error (no leak)", async () => {
    const logger = { error: vi.fn() };
    const dispatch = async (): Promise<AppResult<unknown>> => {
      throw new Error("secret-internal at 10.0.0.1");
    };
    const r = await makeQueryToolHandler(principal, "get_entity", "Get an entity", dispatch, logger)({});
    expect(r.isError).toBe(true);
    expect(JSON.stringify(r)).not.toContain("secret-internal");
    expect(logger.error).toHaveBeenCalledTimes(1);
  });

  it("a non-time-relevant tool forwards args verbatim (no time params, no stripping)", async () => {
    const dispatch = vi.fn(async (): Promise<AppResult<unknown>> => ({ ok: true, data: { citations: [], freshness: {} } }));
    await makeQueryToolHandler(principal, "query_facts", "Query facts", dispatch)({ factKey: "acme.renewal" });
    expect(dispatch.mock.calls[0]![2]).toEqual({ factKey: "acme.renewal" });
  });
});

describe("makeQueryToolHandler (time-relevant)", () => {
  it("strips timezone / as_of_local before dispatch (bus never sees a clock field)", async () => {
    const dispatch = vi.fn(async (): Promise<AppResult<unknown>> => ({ ok: true, data: { citations: [], freshness: {} } }));
    const handler = makeQueryToolHandler(principal, "whats_changed", "What changed", dispatch, undefined, true);
    await handler({ since: "2026-01-01T00:00:00.000Z", timezone: "America/New_York", as_of_local: "2026-06-19T09:00:00-04:00" });
    const busArgs = dispatch.mock.calls[0]![2] as Record<string, unknown>;
    expect(busArgs).not.toHaveProperty("timezone");
    expect(busArgs).not.toHaveProperty("as_of_local");
    expect(busArgs["since"]).toBe("2026-01-01T00:00:00.000Z");
  });

  it("anchors whats_changed `until` to the caller's local now when as_of_local is given and until is absent", async () => {
    const dispatch = vi.fn(async (): Promise<AppResult<unknown>> => ({ ok: true, data: { citations: [], freshness: {} } }));
    const handler = makeQueryToolHandler(principal, "whats_changed", "What changed", dispatch, undefined, true);
    await handler({ since: "2026-01-01T00:00:00.000Z", as_of_local: "2026-06-19T09:00:00-04:00" });
    const busArgs = dispatch.mock.calls[0]![2] as Record<string, unknown>;
    // 09:00-04:00 == 13:00Z
    expect(busArgs["until"]).toBe("2026-06-19T13:00:00.000Z");
  });

  it("UTC fallback: with NO time params, no `until` is injected (byte-identical to today)", async () => {
    const dispatch = vi.fn(async (): Promise<AppResult<unknown>> => ({ ok: true, data: { citations: [], freshness: {} } }));
    const handler = makeQueryToolHandler(principal, "whats_changed", "What changed", dispatch, undefined, true);
    await handler({ since: "2026-01-01T00:00:00.000Z" });
    expect(dispatch.mock.calls[0]![2]).toEqual({ since: "2026-01-01T00:00:00.000Z" });
  });

  it("does not override an explicit `until` even when as_of_local is given", async () => {
    const dispatch = vi.fn(async (): Promise<AppResult<unknown>> => ({ ok: true, data: { citations: [], freshness: {} } }));
    const handler = makeQueryToolHandler(principal, "whats_changed", "What changed", dispatch, undefined, true);
    await handler({ since: "2026-01-01", until: "2026-03-01T00:00:00.000Z", as_of_local: "2026-06-19T09:00:00-04:00" });
    expect((dispatch.mock.calls[0]![2] as Record<string, unknown>)["until"]).toBe("2026-03-01T00:00:00.000Z");
  });
});

describe("makeListSourcesHandler", () => {
  it("returns provider + status only, workspace-scoped, NEVER the accountLabel", async () => {
    const findMany = vi.fn().mockResolvedValue([
      { provider: "GMAIL", status: "READY" },
      { provider: "SLACK", status: "NOT_CONNECTED" },
    ]);
    const prismaGetter = () => ({ providerConnection: { findMany } }) as never;
    const r = await makeListSourcesHandler(principal, prismaGetter)();
    const sc = r.structuredContent as { sources: Array<Record<string, unknown>>; citations: unknown[] };
    expect(sc.sources).toHaveLength(2);
    expect(sc.sources[0]).toEqual({ provider: "GMAIL", status: "READY" });
    // list_sources lists connections, not content: the one citation-less tool (uniform shape).
    expect(sc.citations).toEqual([]);
    // The query is workspace-scoped and selects only provider + status.
    const arg = findMany.mock.calls[0]![0];
    expect(arg.where).toEqual({ workspaceId: "ws_1" });
    expect(arg.select).toEqual({ provider: true, status: true });
    expect(arg.select.accountLabel).toBeUndefined();
    // Privacy: no accountLabel anywhere in the payload.
    expect(JSON.stringify(r)).not.toContain("accountLabel");
  });

  it("catches a thrown query into a generic in-band error", async () => {
    const prismaGetter = () => ({ providerConnection: { findMany: async () => { throw new Error("db down"); } } }) as never;
    const r = await makeListSourcesHandler(principal, prismaGetter)();
    expect(r.isError).toBe(true);
    expect(JSON.stringify(r)).not.toContain("db down");
  });
});
