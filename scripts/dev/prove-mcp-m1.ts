// M1 running-app proof (no Docker / no Postgres required).
//
// Boots a REAL Fastify server with the REAL registerMcpRoutes (real Streamable
// HTTP transport, real auth, real Origin guard, real result mapping), listening on
// a real ephemeral port, and drives the genuine MCP protocol over real HTTP. Only
// the recall DISPATCH is stubbed (the recall-over-pgvector path is unchanged code
// already proven in the governed-raw epic; pgvector needs Docker, which this
// environment lacks). This proves everything M1 ADDS: the transport + Fastify
// hijack/raw-response wiring, the dev-bearer auth (401/403/405), SR-1 arg
// stripping, and the raw-passage + resource_link mapping.
//
// Run: NODE_ENV=development npx tsx scripts/dev/prove-mcp-m1.ts
// No em dashes (CLAUDE.md).

import Fastify from "fastify";
import type { AddressInfo } from "node:net";
import type { PrismaClient } from "@connectai/database";
import { ok } from "@connectai/result";
import { registerMcpRoutes } from "../../apps/api/src/routes/mcp/index.js";
import type { AppContext } from "../../apps/api/src/application/context.js";
import type { AppResult } from "../../apps/api/src/application/result.js";

const DEV_TOKEN = "prove-m1-token";
const SEEDED_CHUNK = "chunk_proof_1";
const RAW_TEXT =
  "The parcel shipment is delayed in transit; the carrier expects delivery to slip by two days.";
const PERMALINK = "https://mail.example/thread-ship-1";

// A fake prisma whose user.findFirst returns the dev workspace owner (so
// resolveDevPrincipal succeeds without a database).
const fakePrisma = {
  user: { findFirst: async () => ({ id: "user_dev" }) },
  workspace: { findUnique: async () => ({ mcpRawEgress: true }) },
  mcpAccessLog: { create: async () => ({}) },
} as unknown as PrismaClient;

// A fake query dispatch that records the args it was given (to prove SR-1: no
// workspaceId smuggled through) and returns one canned raw passage.
let lastDispatchArgs: unknown;
const fakeDispatch = async (
  _ctx: AppContext,
  tool: string,
  args: unknown,
): Promise<AppResult<unknown>> => {
  lastDispatchArgs = args;
  if (tool !== "semantic_search") return ok({ passages: [], freshness: {} });
  return ok({
    passages: [
      {
        chunkId: SEEDED_CHUNK,
        text: RAW_TEXT,
        score: 0.91,
        sourceType: "GMAIL",
        occurredAt: new Date("2026-05-20T10:00:00.000Z"),
        citation: { provider: "GMAIL", externalId: "thread-ship-1", permalink: PERMALINK },
      },
    ],
    freshness: { state: "fresh", lastSyncAt: "2026-06-01T00:00:00.000Z" },
  });
};

function rpc(id: number, method: string, params: unknown): string {
  return JSON.stringify({ jsonrpc: "2.0", id, method, params });
}

async function main(): Promise<void> {
  process.env["NODE_ENV"] = "development";
  process.env["MCP_DEV_TOKEN"] = DEV_TOKEN;
  process.env["MCP_DEV_WORKSPACE_ID"] = "ws_dev";
  process.env["WEB_ORIGIN"] = "https://app.connai.dev";

  const app = Fastify({ logger: false });
  registerMcpRoutes(app, fakePrisma, { dispatch: fakeDispatch });
  await app.listen({ port: 0, host: "127.0.0.1" });
  const { port } = app.server.address() as AddressInfo;
  const url = `http://127.0.0.1:${port}/mcp`;

  const post = (body: string, headers: Record<string, string> = {}): Promise<Response> =>
    fetch(url, {
      method: "POST",
      headers: {
        "content-type": "application/json",
        accept: "application/json, text/event-stream",
        "mcp-protocol-version": "2025-06-18",
        authorization: `Bearer ${DEV_TOKEN}`,
        ...headers,
      },
      body,
    });

  const checks: Array<{ name: string; pass: boolean; detail: string }> = [];
  const record = (name: string, pass: boolean, detail: string): void => {
    checks.push({ name, pass, detail });
  };

  // 1. initialize
  {
    const r = await post(
      rpc(1, "initialize", {
        protocolVersion: "2025-06-18",
        capabilities: {},
        clientInfo: { name: "prove", version: "0" },
      }),
    );
    const b = (await r.json()) as { result?: { serverInfo?: { name?: string }; capabilities?: { tools?: unknown } } };
    record(
      "initialize -> serverInfo + tools capability",
      r.status === 200 && b.result?.serverInfo?.name === "connectai-bank" && b.result?.capabilities?.tools !== undefined,
      `status=${r.status} serverInfo=${b.result?.serverInfo?.name}`,
    );
  }

  // 2. tools/list
  {
    const r = await post(rpc(2, "tools/list", {}));
    const b = (await r.json()) as { result?: { tools?: Array<Record<string, unknown>> } };
    const tools = b.result?.tools ?? [];
    const search = tools.find((t) => t["name"] === "search");
    const props = (search?.["inputSchema"] as { properties?: Record<string, unknown> } | undefined)?.properties ?? {};
    record(
      "tools/list -> read-only `search` present, no workspace field (SR-1)",
      r.status === 200 &&
        search !== undefined &&
        (search?.["annotations"] as Record<string, unknown> | undefined)?.["readOnlyHint"] === true &&
        props["query"] !== undefined &&
        props["workspaceId"] === undefined,
      `tools=${tools.map((t) => t["name"]).join(",")} readOnlyHint=${(search?.["annotations"] as Record<string, unknown> | undefined)?.["readOnlyHint"]}`,
    );
  }

  // 3. tools/call search -> raw passages + resource_link
  {
    const r = await post(rpc(3, "tools/call", { name: "search", arguments: { query: "shipping delay parcel", topK: 5 } }));
    const b = (await r.json()) as {
      result?: {
        isError?: boolean;
        content?: Array<Record<string, unknown>>;
        structuredContent?: { passages?: Array<Record<string, unknown>> };
      };
    };
    const passages = b.result?.structuredContent?.passages ?? [];
    const links = (b.result?.content ?? []).filter((c) => c["type"] === "resource_link");
    record(
      "tools/call search -> RAW passage text crosses the boundary",
      r.status === 200 && !b.result?.isError && passages.some((p) => String(p["text"]).includes("parcel shipment is delayed")),
      `passages=${passages.length} chunkId=${passages[0]?.["chunkId"]}`,
    );
    record(
      "tools/call search -> resource_link breadcrumb present",
      links.length >= 1 && links[0]?.["uri"] === PERMALINK,
      `links=${links.length} uri=${links[0]?.["uri"]}`,
    );
  }

  // 4. SR-1: a smuggled workspaceId is NOT forwarded to the dispatch args.
  {
    await post(rpc(4, "tools/call", { name: "search", arguments: { query: "x", workspaceId: "ws_attacker" } }));
    const args = (lastDispatchArgs ?? {}) as Record<string, unknown>;
    record(
      "SR-1: smuggled workspaceId is stripped before dispatch",
      args["workspaceId"] === undefined && args["query"] === "x",
      `dispatchArgs=${JSON.stringify(args)}`,
    );
  }

  // 5. negatives
  {
    const noBearer = await fetch(url, {
      method: "POST",
      headers: { "content-type": "application/json", accept: "application/json, text/event-stream" },
      body: rpc(5, "tools/list", {}),
    });
    record(
      "no bearer -> 401 + WWW-Authenticate",
      noBearer.status === 401 && /^Bearer/.test(noBearer.headers.get("www-authenticate") ?? ""),
      `status=${noBearer.status} wwwauth=${noBearer.headers.get("www-authenticate")}`,
    );

    const wrong = await post(rpc(6, "tools/list", {}), { authorization: "Bearer nope" });
    record(
      "wrong bearer -> 401 invalid_token",
      wrong.status === 401 && /invalid_token/.test(wrong.headers.get("www-authenticate") ?? ""),
      `status=${wrong.status} wwwauth=${wrong.headers.get("www-authenticate")}`,
    );

    const badOrigin = await post(rpc(7, "tools/list", {}), { origin: "https://evil.example" });
    record("bad Origin -> 403", badOrigin.status === 403, `status=${badOrigin.status}`);

    const getRes = await fetch(url, { method: "GET", headers: { authorization: `Bearer ${DEV_TOKEN}` } });
    record(
      "GET /mcp -> 405 + Allow: POST",
      getRes.status === 405 && getRes.headers.get("allow") === "POST",
      `status=${getRes.status} allow=${getRes.headers.get("allow")}`,
    );
  }

  await app.close();

  // Report
  let allPass = true;
  console.log("\n=== M1 running-app proof (real HTTP, recall dispatch stubbed) ===\n");
  for (const c of checks) {
    const mark = c.pass ? "PASS" : "FAIL";
    if (!c.pass) allPass = false;
    console.log(`[${mark}] ${c.name}\n        ${c.detail}`);
  }
  console.log(`\n=== ${allPass ? "ALL PASS" : "FAILURES PRESENT"} (${checks.filter((c) => c.pass).length}/${checks.length}) ===\n`);
  process.exit(allPass ? 0 : 1);
}

main().catch((err) => {
  console.error("proof harness threw:", err);
  process.exit(1);
});
