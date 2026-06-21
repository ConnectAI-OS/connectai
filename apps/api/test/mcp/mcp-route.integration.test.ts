// M1 MCP route integration test.
//
// Stands up a throwaway pgvector container + migrations + manual indexes, seeds a
// workspace + owner + ONE raw chunk (theme: shipping) with a deterministic raw
// embedding, points the query-tool runtime deps at this DB + a hermetic theme
// embedder, sets the dev bearer, builds the real server and LISTENS on an
// ephemeral port, then drives the MCP endpoint over real HTTP (Streamable HTTP,
// JSON responses):
//   - initialize -> serverInfo + tools capability,
//   - tools/list -> the single read-only `search` tool (readOnlyHint, no workspace field),
//   - tools/call search -> raw passages + a resource_link breadcrumb,
//   - independent cross-check: the SAME query through recall() directly returns the
//     same chunkId (the MCP path is not fabricating),
//   - negatives: no bearer / wrong bearer -> 401 + WWW-Authenticate; bad Origin ->
//     403; GET -> 405; a smuggled workspaceId arg is ignored (SR-1).
//
// Run with --no-file-parallelism (host Docker port contention). No em dashes (CLAUDE.md).

import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { execSync } from "node:child_process";
import { randomUUID } from "node:crypto";
import type { AddressInfo } from "node:net";
import type { FastifyInstance } from "fastify";
import { EMBEDDING_DIM, type PrismaClient } from "@connectai/database";
import type { QueryEmbedder } from "../../src/application/services/retrieval/hybrid-search.js";

const CONTAINER_NAME = `connectai-mcp-pg-${randomUUID().slice(0, 8)}`;
const PG_PORT = 58400 + Math.floor(Math.random() * 800);
const DB_URL = `postgresql://postgres:postgres@127.0.0.1:${PG_PORT}/connectai_mcp?schema=public`;
const DEV_TOKEN = "dev-mcp-token-xyz";
const ORIGIN_ALLOWED = "http://127.0.0.1";

let prisma: PrismaClient;
let runWithWorkspace: typeof import("@connectai/database").runWithWorkspace;
let recall: typeof import("../../src/application/services/retrieval/recall.js").recall;
let app: FastifyInstance;
let baseUrl: string;
let workspaceId: string;
let seededChunkId: string;

// Deterministic theme vectors (orthogonal bands, L2-normalized): a "shipping"
// query maps to the shipping band so the dense leg is hermetic (no Ollama).
function themeVector(): number[] {
  const v = new Array<number>(EMBEDDING_DIM).fill(0);
  for (let i = 0; i < 8; i++) v[i] = 1; // band 0 == "shipping"
  const norm = Math.sqrt(v.reduce((s, x) => s + x * x, 0)) || 1;
  return v.map((x) => x / norm);
}
const seedEmbedder: QueryEmbedder = async () => themeVector();

function sh(cmd: string): string {
  return execSync(cmd, { stdio: ["ignore", "pipe", "pipe"] }).toString().trim();
}

async function waitForPostgres(): Promise<void> {
  const deadline = Date.now() + 60_000;
  for (;;) {
    try {
      sh(`docker exec ${CONTAINER_NAME} pg_isready -U postgres`);
      return;
    } catch {
      if (Date.now() > deadline) throw new Error("Postgres not ready in 60s");
      await new Promise((r) => setTimeout(r, 1000));
    }
  }
}

interface McpFetchOptions {
  token?: string | null;
  origin?: string;
  method?: "GET" | "POST";
}

async function mcpFetch(body: unknown, opts: McpFetchOptions = {}): Promise<Response> {
  const headers: Record<string, string> = {
    "content-type": "application/json",
    accept: "application/json, text/event-stream",
    "mcp-protocol-version": "2025-06-18",
  };
  if (opts.token !== null) headers["authorization"] = `Bearer ${opts.token ?? DEV_TOKEN}`;
  if (opts.origin) headers["origin"] = opts.origin;
  return fetch(`${baseUrl}/mcp`, {
    method: opts.method ?? "POST",
    headers,
    body: opts.method === "GET" ? undefined : JSON.stringify(body),
  });
}

function rpc(id: number, method: string, params: unknown): Record<string, unknown> {
  return { jsonrpc: "2.0", id, method, params };
}

beforeAll(async () => {
  sh(
    `docker run --rm -d --name ${CONTAINER_NAME} ` +
      `-e POSTGRES_PASSWORD=postgres -e POSTGRES_DB=connectai_mcp ` +
      `-p ${PG_PORT}:5432 pgvector/pgvector:pg16`,
  );
  await waitForPostgres();

  process.env["DATABASE_URL"] = DB_URL;
  process.env["NODE_ENV"] = "test";
  process.env["FIREBASE_AUTH_EMULATOR_HOST"] = "127.0.0.1:9099";
  process.env["WEB_ORIGIN"] = "https://app.connai.dev";
  process.env["MCP_DEV_TOKEN"] = DEV_TOKEN;

  sh(`DATABASE_URL='${DB_URL}' npx prisma migrate deploy --schema ../../packages/database/prisma/schema.prisma`);
  sh(`DATABASE_URL='${DB_URL}' npx prisma db execute --file ../../packages/database/prisma/manual-indexes.sql --schema ../../packages/database/prisma/schema.prisma`);

  const db = await import("@connectai/database");
  prisma = db.createPrismaClient(DB_URL);
  runWithWorkspace = db.runWithWorkspace;
  recall = (await import("../../src/application/services/retrieval/recall.js")).recall;

  // Point the query-tool bodies at this DB + the hermetic embedder.
  const runtimeDeps = await import("../../src/application/services/query/tools/runtime-deps.js");
  runtimeDeps.__setQueryPrismaForTests(prisma);
  runtimeDeps.__setQueryEmbedderForTests(seedEmbedder);

  // Seed: workspace + owner + connection + episode + ONE raw chunk (shipping).
  const ws = await prisma.workspace.create({ data: { name: "MCP WS" } });
  workspaceId = ws.id;
  process.env["MCP_DEV_WORKSPACE_ID"] = ws.id;
  await prisma.user.create({
    data: { workspaceId: ws.id, authSubjectId: "mcp-owner", email: "owner@example.com" },
  });
  const ct = await prisma.connectorType.create({
    data: { key: "gmail-mcp", mechanism: "API", capabilities: {}, tosRisk: "LOW", displayName: "Gmail" },
  });
  const conn = await prisma.connection.create({
    data: { workspaceId: ws.id, connectorTypeId: ct.id, status: "READY", config: {} },
  });
  const ep = await prisma.episode.create({
    data: {
      workspaceId: ws.id,
      connectionId: conn.id,
      provider: "GMAIL",
      externalId: "thread-ship-1",
      kind: "EMAIL_THREAD",
      occurredAt: new Date("2026-05-20T10:00:00.000Z"),
      breadcrumb: { provider: "GMAIL", externalId: "thread-ship-1", permalink: "https://mail.example/thread-ship-1" },
      coverageState: "RECENT_WINDOW",
    },
  });
  const rawText =
    "The parcel shipment is delayed in transit; the carrier expects delivery to slip by two days.";
  const chunk = await prisma.chunk.create({
    data: {
      workspaceId: ws.id,
      episodeId: ep.id,
      seq: 0,
      rawText,
      derivedText: rawText,
      breadcrumb: { provider: "GMAIL", externalId: "thread-ship-1", permalink: "https://mail.example/thread-ship-1" },
      tokenCount: rawText.split(/\s+/).length,
    },
  });
  seededChunkId = chunk.id;
  const literal = `[${themeVector().join(",")}]`;
  await prisma.$executeRaw`
    INSERT INTO "Embedding" ("id", "workspaceId", "chunkId", "vector", "model", "embeddingSource", "createdAt")
    VALUES (${"emb_" + chunk.id}, ${ws.id}, ${chunk.id}, ${literal}::vector, ${"mxbai-embed-large"}, ${"raw"}, now())
  `;

  const serverModule = await import("../../src/index.js");
  app = serverModule.buildServer(prisma);
  await app.listen({ port: 0, host: "127.0.0.1" });
  const addr = app.server.address() as AddressInfo;
  baseUrl = `http://127.0.0.1:${addr.port}`;
}, 180_000);

afterAll(async () => {
  try {
    const runtimeDeps = await import("../../src/application/services/query/tools/runtime-deps.js");
    runtimeDeps.__setQueryPrismaForTests(null);
    runtimeDeps.__setQueryEmbedderForTests(null);
  } catch { /* ignore */ }
  try { if (app) await app.close(); } catch { /* ignore */ }
  try { if (prisma) await prisma.$disconnect(); } catch { /* ignore */ }
  try { sh(`docker stop ${CONTAINER_NAME}`); } catch { /* ignore */ }
  delete process.env["MCP_DEV_TOKEN"];
  delete process.env["MCP_DEV_WORKSPACE_ID"];
  delete process.env["WEB_ORIGIN"];
});

describe("M1 MCP route (integration)", () => {
  it("initialize returns serverInfo and a tools capability", async () => {
    const res = await mcpFetch(
      rpc(1, "initialize", {
        protocolVersion: "2025-06-18",
        capabilities: {},
        clientInfo: { name: "vitest", version: "0" },
      }),
    );
    expect(res.status).toBe(200);
    const body = await res.json();
    expect(body.result.serverInfo.name).toBe("connectai-bank");
    expect(body.result.capabilities.tools).toBeDefined();
  });

  it("tools/list exposes the read-only `search` tool with no workspace field (SR-1)", async () => {
    const res = await mcpFetch(rpc(2, "tools/list", {}));
    expect(res.status).toBe(200);
    const body = await res.json();
    const tools = body.result.tools as Array<Record<string, unknown>>;
    const search = tools.find((t) => t["name"] === "search")!;
    expect(search).toBeDefined();
    expect((search["annotations"] as Record<string, unknown>)["readOnlyHint"]).toBe(true);
    const props = (search["inputSchema"] as { properties: Record<string, unknown> }).properties;
    expect(props["query"]).toBeDefined();
    expect(props["workspaceId"]).toBeUndefined();
  });

  it("tools/list exposes exactly the 6 read-only tools and NO `ask` tool (the MCP server runs no inference)", async () => {
    const res = await mcpFetch(rpc(20, "tools/list", {}));
    expect(res.status).toBe(200);
    const body = await res.json();
    const names = (body.result.tools as Array<Record<string, unknown>>).map((t) => t["name"]).sort();
    expect(names).toEqual(
      ["get_entity", "list_sources", "query_facts", "search", "structured_query", "whats_changed"].sort(),
    );
    expect(names).not.toContain("ask");
  });

  it("tools/call search returns raw passages + a resource_link breadcrumb", async () => {
    const res = await mcpFetch(
      rpc(3, "tools/call", { name: "search", arguments: { query: "shipping delay parcel" } }),
    );
    expect(res.status).toBe(200);
    const body = await res.json();
    const result = body.result as {
      isError?: boolean;
      content: Array<Record<string, unknown>>;
      structuredContent: { passages: Array<Record<string, unknown>> };
    };
    expect(result.isError).toBeFalsy();
    const passages = result.structuredContent.passages;
    expect(passages.length).toBeGreaterThanOrEqual(1);
    // The RAW chunk text crossed the boundary (governed-raw egress, default raw).
    expect(passages.some((p) => String(p["text"]).includes("parcel shipment is delayed"))).toBe(true);
    expect(passages.some((p) => p["chunkId"] === seededChunkId)).toBe(true);
    // A resource_link breadcrumb is present.
    const links = result.content.filter((c) => c["type"] === "resource_link");
    expect(links.length).toBeGreaterThanOrEqual(1);
    expect(links[0]!["uri"]).toBe("https://mail.example/thread-ship-1");
  });

  it("tools/call search with a timezone localizes the result timestamps (UTC instant kept) and yields unified citations", async () => {
    const res = await mcpFetch(
      rpc(21, "tools/call", {
        name: "search",
        arguments: { query: "shipping delay parcel", timezone: "America/New_York" },
      }),
    );
    expect(res.status).toBe(200);
    const result = (await res.json()).result as {
      structuredContent: {
        passages: Array<Record<string, unknown>>;
        citations: Array<Record<string, unknown>>;
      };
    };
    const passage = result.structuredContent.passages.find((p) => p["chunkId"] === seededChunkId)!;
    expect(passage).toBeDefined();
    // The UTC instant is preserved and a localized display string is added alongside it.
    expect(typeof passage["occurredAt"]).toBe("string");
    expect(typeof passage["occurredAtLocal"]).toBe("string");
    // The unified per-row citation shape is present with a human-readable label.
    const citation = result.structuredContent.citations.find((c) => c["id"] === seededChunkId)!;
    expect(citation).toBeDefined();
    expect(String(citation["label"]).startsWith("Gmail · ")).toBe(true);
  });

  it("independent cross-check: recall() directly returns the same chunkId for the same query", async () => {
    const passages = await runWithWorkspace(workspaceId, () =>
      recall(workspaceId, { query: "shipping delay parcel" }, prisma, seedEmbedder),
    );
    const directIds = passages.map((p) => p.chunkId);
    expect(directIds).toContain(seededChunkId);
  });

  it("a smuggled workspaceId argument is ignored; the call still scopes to the token workspace (SR-1)", async () => {
    const res = await mcpFetch(
      rpc(4, "tools/call", {
        name: "search",
        arguments: { query: "shipping delay parcel", workspaceId: "ws_attacker" },
      }),
    );
    expect(res.status).toBe(200);
    const body = await res.json();
    // The bus strips the unknown field; the call resolves against the token workspace
    // and still finds the seeded chunk (it did not error out or cross tenants).
    const passages = body.result.structuredContent.passages as Array<Record<string, unknown>>;
    expect(passages.some((p) => p["chunkId"] === seededChunkId)).toBe(true);
  });

  it("rejects a request with no bearer (401 + WWW-Authenticate)", async () => {
    const res = await mcpFetch(rpc(5, "tools/list", {}), { token: null });
    expect(res.status).toBe(401);
    expect(res.headers.get("www-authenticate")).toMatch(/^Bearer/);
  });

  it("rejects a wrong bearer (401 + WWW-Authenticate invalid_token)", async () => {
    const res = await mcpFetch(rpc(6, "tools/list", {}), { token: "wrong-token" });
    expect(res.status).toBe(401);
    expect(res.headers.get("www-authenticate")).toMatch(/invalid_token/);
  });

  it("rejects a disallowed Origin (403)", async () => {
    const res = await mcpFetch(rpc(7, "tools/list", {}), { origin: "https://evil.example" });
    expect(res.status).toBe(403);
  });

  it("allows a loopback Origin in dev", async () => {
    const res = await mcpFetch(rpc(8, "tools/list", {}), { origin: ORIGIN_ALLOWED });
    expect(res.status).toBe(200);
  });

  it("returns 405 for GET /mcp", async () => {
    const res = await mcpFetch(undefined, { method: "GET" });
    expect(res.status).toBe(405);
    expect(res.headers.get("allow")).toBe("POST");
  });
});
