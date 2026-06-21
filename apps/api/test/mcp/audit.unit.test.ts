// M4 audit: extractReturnedIds, redactMcpArgs, writeMcpAccessLog, auditedToolHandler.

import { beforeAll, describe, expect, it, vi } from "vitest";
import {
  extractReturnedIds,
  redactMcpArgs,
  writeMcpAccessLog,
  auditedToolHandler,
} from "../../src/routes/mcp/audit.js";
import { registerQueryToolBodies } from "../../src/application/services/query/tools/index.js";
import type { CallToolResult } from "@modelcontextprotocol/sdk/types.js";
import type { PrismaClient } from "@connectai/database";

// The real bus redactor needs the query tool bodies registered (idempotent).
beforeAll(() => {
  registerQueryToolBodies();
});

const principal = { userId: "user_1", workspaceId: "ws_1", clientId: "claude" };

describe("extractReturnedIds", () => {
  it("collects passage chunkIds + citation ids + breadcrumb permalinks", () => {
    const result: CallToolResult = {
      content: [],
      structuredContent: {
        passages: [{ chunkId: "c1" }, { chunkId: "c2" }],
        citations: [
          { id: "f1", breadcrumb: { permalink: "https://m/p1" } },
          { breadcrumb: { permalink: "https://m/p2" } },
        ],
      },
    };
    expect(extractReturnedIds(result).sort()).toEqual(["c1", "c2", "f1", "https://m/p1", "https://m/p2"].sort());
  });

  it("returns [] when there is no structured content", () => {
    expect(extractReturnedIds({ content: [], isError: true })).toEqual([]);
  });
});

describe("redactMcpArgs", () => {
  it("defensively redacts a free-text question field for a non-bus tool (no bus redactor)", () => {
    // No MCP tool sends `question` since `ask` was removed; the redactor keeps this
    // branch as defense-in-depth so any future free-text field never lands raw.
    expect(redactMcpArgs(null, { question: "secret question" })).toEqual({ question: "[REDACTED:question]" });
  });
  it("passes through non-free-text args (list_sources)", () => {
    expect(redactMcpArgs(null, {})).toEqual({});
  });
  it("uses the tool-bus redactor for a bus tool (the free-text query does not land raw)", () => {
    const out = redactMcpArgs("semantic_search", { query: "cramps in my forearm", topK: 5 }) as Record<string, unknown>;
    const blob = JSON.stringify(out);
    expect(blob).not.toContain("cramps in my forearm");
    // Positive: the redactor actually ran (the sentinel is present), not just absent text.
    expect(blob).toContain("[REDACTED:search-query]");
  });

  it("FAILS CLOSED for a bus tool with NO persistence redactor (get_entity name never lands raw)", () => {
    // get_entity / query_facts / whats_changed declare no persistence.input redactor
    // -> REDACTION_UNAVAILABLE -> {redacted:true}, so a person name is not stored.
    expect(redactMcpArgs("get_entity", { name: "Jane Doe" })).toEqual({ redacted: true });
    expect(redactMcpArgs("query_facts", { valueEquals: "secret-value" })).toEqual({ redacted: true });
  });
});

describe("writeMcpAccessLog", () => {
  it("writes the row with all fields", async () => {
    const create = vi.fn().mockResolvedValue({});
    const prisma = { mcpAccessLog: { create } } as unknown as PrismaClient;
    await writeMcpAccessLog(prisma, {
      workspaceId: "ws_1", sub: "u", clientId: "c", tool: "search",
      argsRedacted: { query: "[REDACTED:search-query]" }, returnedIds: ["c1"],
      correlationId: "corr-1", outcome: "SUCCESS",
    });
    expect(create.mock.calls[0]![0].data).toMatchObject({
      // rawEgress is recorded as a constant true now that egress is ungated (2026-06-19).
      workspaceId: "ws_1", tool: "search", rawEgress: true, correlationId: "corr-1", outcome: "SUCCESS",
    });
  });
});

describe("auditedToolHandler", () => {
  it("writes exactly one row per call with the principal + returnedIds + outcome", async () => {
    const create = vi.fn().mockResolvedValue({});
    const prisma = { mcpAccessLog: { create } } as unknown as PrismaClient;
    const inner = async (): Promise<CallToolResult> => ({
      content: [],
      structuredContent: { passages: [{ chunkId: "c9" }] },
    });
    const handler = auditedToolHandler("search", "semantic_search", principal, inner, { prisma });
    const r = await handler({ query: "x" } as never);
    expect(r.structuredContent).toBeDefined();
    expect(create).toHaveBeenCalledTimes(1);
    const data = create.mock.calls[0]![0].data as Record<string, unknown>;
    expect(data["workspaceId"]).toBe("ws_1");
    expect(data["sub"]).toBe("user_1");
    expect(data["clientId"]).toBe("claude");
    expect(data["returnedIds"]).toEqual(["c9"]);
    expect(data["outcome"]).toBe("SUCCESS");
    expect(data["correlationId"]).toBeTruthy();
  });

  it("records outcome ERROR for an isError result", async () => {
    const create = vi.fn().mockResolvedValue({});
    const prisma = { mcpAccessLog: { create } } as unknown as PrismaClient;
    const inner = async (): Promise<CallToolResult> => ({ content: [], isError: true });
    await auditedToolHandler("list_sources", null, principal, inner, { prisma })({} as never);
    expect(create.mock.calls[0]![0].data.outcome).toBe("ERROR");
  });

  it("is best-effort: a failed audit write does NOT fail the read (and is logged)", async () => {
    const logger = { error: vi.fn() };
    const prisma = { mcpAccessLog: { create: async () => { throw new Error("db down"); } } } as unknown as PrismaClient;
    const inner = async (): Promise<CallToolResult> => ({ content: [{ type: "text", text: "ok" }] });
    const r = await auditedToolHandler("search", "semantic_search", principal, inner, { prisma, logger })({} as never);
    expect((r.content as Array<Record<string, unknown>>)[0]!["text"]).toBe("ok");
    expect(logger.error).toHaveBeenCalledTimes(1);
  });
});
