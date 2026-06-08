// Cross-stage running-app proof for the whole MCP bank-access stack (M1-M6), the
// one seam no single per-stage test covers: a Personal Access Token (M6), minted
// and stored hashed, used as a real bearer to authorize a genuine tools/call at
// /mcp (M1 transport + M3 tools), with the M4 audit row attributed to the PAT
// principal, then REVOKED and denied on the next call. No Docker / no Postgres:
// the recall DISPATCH is stubbed (same as prove-mcp-m1; the pgvector recall path
// is already proven in the governed-raw epic and needs Docker), and the durable
// rows live in an in-memory store shared between mintPat/revokePat and the live
// resolveMcpPrincipal seam. This proves the auth + transport + audit composition
// end to end over real HTTP. The live-Claude OAuth browser dance and the
// real-grounded-data path remain the owner's Docker/Claude pass.
//
// Run: npx tsx scripts/dev/prove-mcp-e2e.ts
// No em dashes (CLAUDE.md).

import Fastify from "fastify";
import type { AddressInfo } from "node:net";
import type { PrismaClient } from "@connectai/database";
import { ok } from "@connectai/result";
import { registerMcpRoutes } from "../../apps/api/src/routes/mcp/index.js";
import { mintPat, revokePat, MAX_ACTIVE_PATS } from "../../apps/api/src/routes/mcp/oauth/pat.js";
import type { AppContext } from "../../apps/api/src/application/context.js";
import type { AppResult } from "../../apps/api/src/application/result.js";

const WS = "ws_e2e";
const USER = "user_e2e";
const RAW_TEXT = "The parcel shipment is delayed in transit; the carrier expects delivery to slip by two days.";
const PERMALINK = "https://mail.example/thread-ship-1";

// ---- in-memory durable store, shared by mintPat/revokePat AND resolvePatPrincipal ----
interface TokenRow {
  id: string;
  tokenHash: string;
  workspaceId: string;
  userId: string;
  label: string;
  scope: string;
  lastUsedAt: Date | null;
  revokedAt: Date | null;
  expiresAt: Date | null;
  createdAt: Date;
}
const store = new Map<string, TokenRow>();
let seq = 0;
const auditRows: Array<{ workspaceId: string; clientId: string }> = [];

const fakePrisma = {
  user: { findFirst: async () => ({ id: USER }) },
  workspace: { findUnique: async () => ({ mcpRawEgress: true }) },
  mcpAccessLog: {
    create: async ({ data }: { data: { workspaceId: string; clientId: string } }) => {
      auditRows.push({ workspaceId: data.workspaceId, clientId: data.clientId });
      return {};
    },
    groupBy: async () => [] as unknown[],
  },
  mcpAccessToken: {
    // Honors the real activeWhere semantics: not revoked AND not expired (so the
    // harness actually exercises 'expired tokens free a cap slot', not just the
    // revoked filter).
    count: async ({ where }: { where: { workspaceId: string; userId: string } }) => {
      const now = Date.now();
      return [...store.values()].filter(
        (r) =>
          r.workspaceId === where.workspaceId &&
          r.userId === where.userId &&
          r.revokedAt === null &&
          (r.expiresAt === null || r.expiresAt.getTime() > now),
      ).length;
    },
    create: async ({ data }: { data: Omit<TokenRow, "id" | "lastUsedAt" | "revokedAt" | "createdAt"> }) => {
      const id = `pat_${++seq}`;
      store.set(id, { id, lastUsedAt: null, revokedAt: null, createdAt: new Date(), ...data });
      return { id };
    },
    findUnique: async ({ where }: { where: { tokenHash: string } }) =>
      [...store.values()].find((r) => r.tokenHash === where.tokenHash) ?? null,
    update: async ({ where, data }: { where: { id: string }; data: Partial<TokenRow> }) => {
      const row = store.get(where.id);
      if (row) Object.assign(row, data);
      return {};
    },
    updateMany: async ({
      where,
      data,
    }: {
      where: { id: string; workspaceId: string; userId: string; revokedAt: null };
      data: Partial<TokenRow>;
    }) => {
      const row = store.get(where.id);
      if (!row || row.workspaceId !== where.workspaceId || row.userId !== where.userId || row.revokedAt !== null) {
        return { count: 0 };
      }
      Object.assign(row, data);
      return { count: 1 };
    },
  },
} as unknown as PrismaClient;

let lastCtxWorkspace: string | undefined;
const fakeDispatch = async (ctx: AppContext, tool: string): Promise<AppResult<unknown>> => {
  lastCtxWorkspace = ctx.actor.workspaceId;
  if (tool !== "semantic_search") return ok({ passages: [], freshness: {} });
  return ok({
    passages: [
      {
        chunkId: "chunk_e2e_1",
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
  process.env["WEB_ORIGIN"] = "https://app.connai.dev";
  // No MCP_DEV_TOKEN: the only credential that works is the minted PAT.
  delete process.env["MCP_DEV_TOKEN"];

  const app = Fastify({ logger: false });
  registerMcpRoutes(app, fakePrisma, { dispatch: fakeDispatch });
  await app.listen({ port: 0, host: "127.0.0.1" });
  const { port } = app.server.address() as AddressInfo;
  const url = `http://127.0.0.1:${port}/mcp`;

  const callSearch = (id: number, bearer: string): Promise<Response> =>
    fetch(url, {
      method: "POST",
      headers: {
        "content-type": "application/json",
        accept: "application/json, text/event-stream",
        "mcp-protocol-version": "2025-06-18",
        authorization: `Bearer ${bearer}`,
      },
      body: rpc(id, "tools/call", { name: "search", arguments: { query: "shipping delay parcel", topK: 5 } }),
    });

  const checks: Array<{ name: string; pass: boolean; detail: string }> = [];
  const record = (name: string, pass: boolean, detail: string): void => {
    checks.push({ name, pass, detail });
  };

  // 1. Mint a PAT (M6): the durable row stores ONLY the hash; plaintext returned once.
  const { id: patId, token: patToken } = await mintPat(fakePrisma, { workspaceId: WS, userId: USER, label: "e2e-cli" });
  const storedRow = store.get(patId)!;
  record(
    "mint PAT -> stored hashed, plaintext returned once, prefix cmcp_",
    patToken.startsWith("cmcp_") && storedRow.tokenHash !== patToken && !Object.values(storedRow).includes(patToken),
    `id=${patId} stored.tokenHash=${storedRow.tokenHash.slice(0, 12)}... plaintextStored=${Object.values(storedRow).includes(patToken)}`,
  );

  // 2. Use the PAT as a bearer to authorize a REAL tools/call at /mcp (M1+M3+M6).
  {
    const r = await callSearch(2, patToken);
    const b = (await r.json()) as {
      result?: { isError?: boolean; structuredContent?: { passages?: Array<Record<string, unknown>> } };
    };
    const passages = b.result?.structuredContent?.passages ?? [];
    record(
      "PAT bearer -> /mcp authorizes + RAW passage crosses the boundary",
      r.status === 200 && !b.result?.isError && passages.some((p) => String(p["text"]).includes("parcel shipment is delayed")),
      `status=${r.status} passages=${passages.length}`,
    );
    record(
      "PAT principal binds the PAT's workspace server-side (SR-1)",
      lastCtxWorkspace === WS,
      `ctx.workspaceId=${lastCtxWorkspace} expected=${WS}`,
    );
  }

  // 3. The M4 audit row is attributed to the PAT principal (clientId pat:<id>).
  {
    const patAudit = auditRows.find((a) => a.clientId === `pat:${patId}`);
    record(
      "M4 audit row attributed to the PAT (workspace + clientId pat:<id>)",
      patAudit !== undefined && patAudit.workspaceId === WS,
      `auditRows=${auditRows.length} matched=${JSON.stringify(patAudit)}`,
    );
  }

  // 4. Revoke the PAT (M6), then the SAME token is denied on the next /mcp call.
  {
    const revoked = await revokePat(fakePrisma, WS, USER, patId);
    const r = await callSearch(4, patToken);
    record(
      "revoke PAT -> the same bearer is denied (401 invalid_token) on the next call",
      revoked && r.status === 401 && /invalid_token/.test(r.headers.get("www-authenticate") ?? ""),
      `revoked=${revoked} status=${r.status} wwwauth=${r.headers.get("www-authenticate")}`,
    );
  }

  // 5. PAT expiry: mint with a finite ttl, then a token whose expiry has passed is
  //    denied at /mcp exactly like a revoked one (the finite-TTL guarantee).
  {
    const { id: expId, token: expToken } = await mintPat(fakePrisma, {
      workspaceId: WS,
      userId: USER,
      label: "expiring-cli",
      ttlDays: 30,
    });
    const works = await callSearch(5, expToken);
    // Fast-forward the row past its expiry (cannot wait 30 days in a test).
    store.get(expId)!.expiresAt = new Date(Date.now() - 1000);
    const expired = await callSearch(6, expToken);
    record(
      "expiry: a finite-ttl PAT works, then is denied (401) once expired",
      works.status === 200 && expired.status === 401 && /invalid_token/.test(expired.headers.get("www-authenticate") ?? ""),
      `beforeExpiry=${works.status} afterExpiry=${expired.status}`,
    );
  }

  // 6b. Cap excludes expired: seed a full cap of EXPIRED tokens for a fresh user,
  //     then a new mint still succeeds (expired tokens do not occupy a slot).
  {
    const capUser = "user_cap";
    const past = new Date(Date.now() - 1000);
    for (let i = 0; i < MAX_ACTIVE_PATS; i++) {
      const id = `pat_exp_${i}`;
      store.set(id, {
        id,
        tokenHash: `hash_exp_${i}`,
        workspaceId: WS,
        userId: capUser,
        label: `expired-${i}`,
        scope: "mcp:bank.read",
        lastUsedAt: null,
        revokedAt: null,
        expiresAt: past,
        createdAt: new Date(),
      });
    }
    let minted = false;
    try {
      await mintPat(fakePrisma, { workspaceId: WS, userId: capUser, label: "fresh", ttlDays: 30 });
      minted = true;
    } catch {
      minted = false;
    }
    record(
      "cap excludes expired: a full cap of EXPIRED tokens still allows a new mint",
      minted,
      `expiredSeeded=${MAX_ACTIVE_PATS} mintSucceeded=${minted}`,
    );
  }

  // 7. A never-minted cmcp_ token is rejected (no principal, no dev fallback).
  {
    const r = await callSearch(7, "cmcp_neverminted000000000000000000000000");
    record(
      "unknown PAT -> 401 (no dev fallback, no open principal)",
      r.status === 401,
      `status=${r.status}`,
    );
  }

  await app.close();

  let allPass = true;
  console.log("\n=== MCP cross-stage e2e proof (real HTTP, recall dispatch stubbed) ===\n");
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
