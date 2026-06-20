// makeSearchHandler: binds the principal + clock, dispatches semantic_search, and
// maps the result. Uses an injected fake dispatch so no bus/DB is touched.

import { describe, expect, it, vi } from "vitest";
import { makeSearchHandler } from "../../src/routes/mcp/search-tool.js";
import type { AppContext } from "../../src/application/context.js";
import type { AppResult } from "../../src/application/result.js";

const principal = { userId: "user_1", workspaceId: "ws_1" };

describe("makeSearchHandler", () => {
  it("dispatches semantic_search with the principal-bound context (SR-1) and the model args", async () => {
    const calls: Array<{ ctx: AppContext; tool: string; args: unknown }> = [];
    const dispatch = vi.fn(async (ctx: AppContext, tool: string, args: unknown): Promise<AppResult<unknown>> => {
      calls.push({ ctx, tool, args });
      return { ok: true, data: { passages: [], freshness: {} as never } };
    });

    const handler = makeSearchHandler(principal, dispatch);
    await handler({ query: "deal status", topK: 5, sourceTypes: ["GMAIL"] });

    expect(dispatch).toHaveBeenCalledTimes(1);
    const call = calls[0]!;
    expect(call.tool).toBe("semantic_search");
    // Workspace + user are bound from the principal, server-side (never an arg).
    expect(call.ctx.actor).toEqual({ userId: "user_1", workspaceId: "ws_1" });
    expect(call.ctx.requestId).toBeTruthy();
    expect(call.ctx.now).toBeInstanceOf(Date);
    // The model args are forwarded, with NO workspace field smuggled in.
    expect(call.args).toEqual({ query: "deal status", topK: 5, sourceTypes: ["GMAIL"] });
    expect(call.args).not.toHaveProperty("workspaceId");
  });

  it("omits undefined optional args (lets the bus apply its defaults)", async () => {
    const dispatch = vi.fn(async (): Promise<AppResult<unknown>> => ({
      ok: true,
      data: { passages: [], freshness: {} as never },
    }));
    const handler = makeSearchHandler(principal, dispatch);
    await handler({ query: "only query" });
    expect(dispatch.mock.calls[0]![2]).toEqual({ query: "only query" });
  });

  it("forwards the date-range args verbatim", async () => {
    const dispatch = vi.fn(async (): Promise<AppResult<unknown>> => ({
      ok: true,
      data: { passages: [], freshness: {} as never },
    }));
    const handler = makeSearchHandler(principal, dispatch);
    await handler({ query: "q", dateFrom: "2026-01-01", dateTo: "2026-02-01" });
    expect(dispatch.mock.calls[0]![2]).toEqual({
      query: "q",
      dateFrom: "2026-01-01",
      dateTo: "2026-02-01",
    });
  });

  it("strips timezone / as_of_local before dispatch (the bus never sees a clock field), keeps date args", async () => {
    const dispatch = vi.fn(async (): Promise<AppResult<unknown>> => ({
      ok: true,
      data: { passages: [], freshness: {} as never },
    }));
    const handler = makeSearchHandler(principal, dispatch);
    await handler({
      query: "q",
      dateFrom: "2026-01-01",
      timezone: "America/New_York",
      as_of_local: "2026-06-19T09:00:00-04:00",
    });
    const busArgs = dispatch.mock.calls[0]![2] as Record<string, unknown>;
    expect(busArgs).toEqual({ query: "q", dateFrom: "2026-01-01" });
    expect(busArgs).not.toHaveProperty("timezone");
    expect(busArgs).not.toHaveProperty("as_of_local");
  });

  it("localizes the result timestamps when a timezone is supplied (UTC instant kept)", async () => {
    const dispatch = async (): Promise<AppResult<unknown>> => ({
      ok: true,
      data: {
        passages: [
          {
            chunkId: "c1",
            text: "raw body",
            score: 1,
            sourceType: "GMAIL",
            occurredAt: new Date("2026-05-20T02:00:00.000Z"),
            citation: { provider: "GMAIL", externalId: "t1", permalink: "https://m/t1" },
          },
        ],
        freshness: {} as never,
      },
    });
    const handler = makeSearchHandler(principal, dispatch);
    const r = await handler({ query: "x", timezone: "America/New_York" });
    const sc = r.structuredContent as { passages: Array<Record<string, unknown>>; citations: Array<Record<string, unknown>> };
    expect(sc.passages[0]!["occurredAt"]).toBe("2026-05-20T02:00:00.000Z");
    expect(sc.passages[0]!["occurredAtLocal"]).toContain("2026-05-19");
    expect(sc.citations[0]!["label"]).toContain("2026-05-19"); // local date in the label
  });

  it("returns the mapped CallToolResult on success", async () => {
    const dispatch = async (): Promise<AppResult<unknown>> => ({
      ok: true,
      data: {
        passages: [
          {
            chunkId: "c1",
            text: "raw body",
            score: 1,
            sourceType: "GMAIL",
            occurredAt: new Date("2026-05-20T00:00:00.000Z"),
            citation: { provider: "GMAIL", externalId: "t1", permalink: "https://m/t1" },
          },
        ],
        freshness: {} as never,
      },
    });
    const handler = makeSearchHandler(principal, dispatch);
    const r = await handler({ query: "x" });
    expect(r.isError).toBeFalsy();
    expect((r.structuredContent as { passages: unknown[] }).passages).toHaveLength(1);
  });

  it("returns an in-band tool error when dispatch fails", async () => {
    const dispatch = async (): Promise<AppResult<unknown>> => ({
      ok: false,
      error: { code: "X", message: "boom" },
    });
    const handler = makeSearchHandler(principal, dispatch);
    const r = await handler({ query: "x" });
    expect(r.isError).toBe(true);
  });

  it("a THROWN dispatch is caught: generic clean-decline, no internal leak, logged", async () => {
    const logger = { error: vi.fn() };
    const dispatch = async (): Promise<AppResult<unknown>> => {
      throw new Error("boom-internal-secret at 10.0.0.5:5432");
    };
    const handler = makeSearchHandler(principal, dispatch, logger);
    const r = await handler({ query: "x" });
    expect(r.isError).toBe(true);
    const blob = JSON.stringify(r);
    expect(blob).not.toContain("boom-internal-secret");
    expect(blob).not.toContain("10.0.0.5");
    // The error is surfaced server-side (not to the client).
    expect(logger.error).toHaveBeenCalledTimes(1);
  });
});
