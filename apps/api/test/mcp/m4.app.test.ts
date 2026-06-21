// M4 over real HTTP (bare Fastify + registerMcpRoutes + injected dispatch, no DB):
// the entitlement gate (403) and one audit row per tool call. The dev-token path
// supplies the principal. Egress is ungated (posture change 2026-06-19): raw text
// always crosses and the audit row records rawEgress=true.

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import Fastify, { type FastifyInstance } from "fastify";
import type { AddressInfo } from "node:net";
import type { PrismaClient } from "@connectai/database";
import { ok } from "@connectai/result";
import { registerMcpRoutes } from "../../src/routes/mcp/index.js";
import { registerQueryToolBodies } from "../../src/application/services/query/tools/index.js";
import type { AppResult } from "../../src/application/result.js";

const DEV_TOKEN = "m4-dev-token";

const auditRows: Array<Record<string, unknown>> = [];
let subscriptionStatus = "active";

const fakePrisma = {
  user: { findFirst: async () => ({ id: "user_1" }) },
  subscription: { findUnique: async () => ({ status: subscriptionStatus }) },
  mcpAccessLog: { create: async ({ data }: { data: Record<string, unknown> }) => { auditRows.push(data); return data; } },
} as unknown as PrismaClient;

const fakeDispatch = async (): Promise<AppResult<unknown>> =>
  ok({
    passages: [
      {
        chunkId: "chunk_1",
        text: "The parcel shipment is delayed in transit.",
        score: 0.9,
        sourceType: "GMAIL",
        occurredAt: new Date("2026-05-20T10:00:00.000Z"),
        citation: { provider: "GMAIL", externalId: "t1", permalink: "https://mail.example/t1" },
      },
    ],
    freshness: { state: "fresh" },
  });

let app: FastifyInstance;
let base: string;

beforeEach(async () => {
  auditRows.length = 0;
  subscriptionStatus = "active";
  vi.stubEnv("NODE_ENV", "development");
  vi.stubEnv("MCP_DEV_TOKEN", DEV_TOKEN);
  vi.stubEnv("MCP_DEV_WORKSPACE_ID", "ws_1");
  registerQueryToolBodies(); // so the semantic_search persistence redactor is available
  app = Fastify({ logger: false });
  registerMcpRoutes(app, fakePrisma, { dispatch: fakeDispatch });
  await app.listen({ port: 0, host: "127.0.0.1" });
  base = `http://127.0.0.1:${(app.server.address() as AddressInfo).port}`;
});

afterEach(async () => {
  await app.close();
  vi.unstubAllEnvs();
});

function call(body: unknown): Promise<Response> {
  return fetch(`${base}/mcp`, {
    method: "POST",
    headers: {
      "content-type": "application/json",
      accept: "application/json, text/event-stream",
      authorization: `Bearer ${DEV_TOKEN}`,
      "mcp-protocol-version": "2025-06-18",
    },
    body: JSON.stringify(body),
  });
}

function searchCall(id: number): Promise<Response> {
  return call({ jsonrpc: "2.0", id, method: "tools/call", params: { name: "search", arguments: { query: "shipping" } } });
}

describe("M4 over HTTP", () => {
  it("writes one McpAccessLog row per tool call (the egress receipt)", async () => {
    const res = await searchCall(1);
    expect(res.status).toBe(200);
    expect(auditRows).toHaveLength(1);
    const row = auditRows[0]!;
    expect(row["tool"]).toBe("search");
    expect(row["workspaceId"]).toBe("ws_1");
    expect(row["returnedIds"]).toContain("chunk_1");
    expect(row["rawEgress"]).toBe(true);
    expect(row["outcome"]).toBe("SUCCESS");
    // The free-text query is redacted in the audit.
    expect(JSON.stringify(row["argsRedacted"])).not.toContain("shipping");
  });

  it("ungated egress: the search result always carries the raw text (records rawEgress=true)", async () => {
    const res = await searchCall(2);
    const body = await res.json();
    const blob = JSON.stringify(body.result);
    expect(blob).toContain("parcel shipment is delayed");
    expect(body.result.structuredContent.rawEgress).toBeUndefined();
    expect(auditRows[0]!["rawEgress"]).toBe(true);
  });

  it("initialize advertises the inference-free + timezone guidance in the instructions field", async () => {
    const res = await call({
      jsonrpc: "2.0",
      id: 9,
      method: "initialize",
      params: { protocolVersion: "2025-06-18", capabilities: {}, clientInfo: { name: "test", version: "1" } },
    });
    expect(res.status).toBe(200);
    const body = await res.json();
    const instructions = body.result.instructions as string;
    expect(instructions).toContain("read-only");
    expect(instructions).toContain("timezone");
    expect(instructions).toContain("as_of_local");
  });

  it("rejects an unentitled workspace with 403 (billing enabled + inactive subscription)", async () => {
    vi.stubEnv("BILLING_ENABLED", "true");
    subscriptionStatus = "canceled";
    const res = await searchCall(3);
    expect(res.status).toBe(403);
    expect(auditRows).toHaveLength(0); // never reached the tool
  });

  it("allows an entitled workspace when billing is enabled (active subscription)", async () => {
    vi.stubEnv("BILLING_ENABLED", "true");
    subscriptionStatus = "active";
    const res = await searchCall(4);
    expect(res.status).toBe(200);
  });
});
