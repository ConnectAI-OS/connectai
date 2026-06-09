// M3 tool handlers: makeQueryToolHandler, makeAskHandler, makeListSourcesHandler.

import { describe, expect, it, vi } from "vitest";
import {
  makeQueryToolHandler,
  makeAskHandler,
  makeListSourcesHandler,
} from "../../src/routes/mcp/tools.js";
import type { AppContext } from "../../src/application/context.js";
import type { AppResult } from "../../src/application/result.js";

const principal = { userId: "user_1", workspaceId: "ws_1" };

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
});

describe("makeAskHandler", () => {
  it("calls the router with the question and the principal context, maps the answer", async () => {
    const router = vi.fn(async (_ctx: AppContext, question: string): Promise<AppResult<unknown>> => ({
      ok: true,
      data: { answer: `echo: ${question}`, citations: [], freshness: {}, coverage: {}, declined: false },
    }));
    const r = await makeAskHandler(principal, router)({ question: "what changed?" });
    expect(router).toHaveBeenCalledTimes(1);
    expect(router.mock.calls[0]![1]).toBe("what changed?");
    expect((r.content as Array<Record<string, unknown>>)[0]!["text"]).toBe("echo: what changed?");
  });

  it("catches a thrown router into a generic in-band error", async () => {
    const r = await makeAskHandler(principal, async () => {
      throw new Error("router boom");
    })({ question: "x" });
    expect(r.isError).toBe(true);
    expect(JSON.stringify(r)).not.toContain("router boom");
  });

  it("a caller priorTurns can NEVER reach the router (S3 typed-impossibility, Invariant 5)", async () => {
    const router = vi.fn(async (_ctx: AppContext, question: string): Promise<AppResult<unknown>> => ({
      ok: true,
      data: { answer: `echo: ${question}`, citations: [], freshness: {}, coverage: {}, declined: false },
    }));
    // A hostile caller smuggles a priorTurns field. The 2-arg AskRouter handler reads ONLY args.question,
    // so the router is invoked with exactly (ctx, question): no third arg, no prior context, structurally.
    await makeAskHandler(principal, router)({ question: "x", priorTurns: [{ question: "leak", answer: "leak" }] } as unknown as { question: string });
    expect(router).toHaveBeenCalledTimes(1);
    expect(router.mock.calls[0]!).toHaveLength(2);
    expect(router.mock.calls[0]![1]).toBe("x");
    expect(JSON.stringify(router.mock.calls[0])).not.toContain("leak");
  });

  it("rawEgress=false withholds the raw citation statements from the ask result", async () => {
    const router = async (): Promise<AppResult<unknown>> => ({
      ok: true,
      data: {
        answer: "Derived synthesis.",
        citations: [{ statement: "RAW BODY left forearm", breadcrumb: { permalink: "https://m/t1" } }],
        freshness: {}, declined: false,
      },
    });
    const off = await makeAskHandler(principal, router, undefined, false)({ question: "x" });
    expect(JSON.stringify(off)).not.toContain("left forearm");
    const on = await makeAskHandler(principal, router, undefined, true)({ question: "x" });
    expect(JSON.stringify(on)).toContain("left forearm");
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
    const sc = r.structuredContent as { sources: Array<Record<string, unknown>> };
    expect(sc.sources).toHaveLength(2);
    expect(sc.sources[0]).toEqual({ provider: "GMAIL", status: "READY" });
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
