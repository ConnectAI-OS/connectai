// S11 (TASK-4): the self-host agent-access proof. The cloud PAT path is covered by
// pat.app.test.ts (Firebase-mock + Bearer); this locks the SELF-HOST seam those
// tests do not exercise: under AUTH_MODE=local with NO Firebase, a cookie-authed
// operator mints a read-only PAT (the local-mode same-origin CSRF exception lets
// the console's cookie ride the mutating POST), the minted `cmcp_` token resolves
// to a workspace principal through the SAME resolver the /mcp server uses, and a
// revoked token stops resolving. The full POST /mcp HTTP path stays covered by
// mcp-route.integration.test.ts (dev token) and the live self-host proof.
//
// Real server + in-memory prisma (no Docker, no Firebase). @connectai/vault is
// mocked so the local session signing key is stable (issue + verify share it).
// No em dashes (CLAUDE.md).

import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import type { FastifyInstance } from "fastify";
import type { PrismaClient } from "@connectai/database";

// Deterministic in-memory vault: issueSession (in the test) and the local provider
// verify (in the auth hook) read the same pinned signing key.
const vaultStore = new Map<string, string>();
vi.mock("@connectai/vault", () => ({
  readSecret: async (key: string) => {
    const v = vaultStore.get(key);
    if (v === undefined) throw new Error(`Secret not found: ${key}`);
    return v;
  },
  writeSecret: async (key: string, value: string) => {
    vaultStore.set(key, value);
  },
  deleteSecret: async (key: string) => {
    vaultStore.delete(key);
  },
}));

// ---- in-memory prisma: the auth-hook user lookup + the McpAccessToken model ----
interface PatRow {
  id: string;
  tokenHash: string;
  workspaceId: string;
  userId: string;
  label: string;
  scope: string;
  lastUsedAt: Date | null;
  createdAt: Date;
  revokedAt: Date | null;
  expiresAt: Date | null;
}
const tokens = new Map<string, PatRow>();
let nextId = 1;

function makeFakePrisma() {
  return {
    // The auth hook resolves the __session subject to this workspace-bound user.
    user: { findUnique: async () => ({ id: "user_1", workspaceId: "ws_1" }) },
    workspace: { findUnique: async () => ({ mcpRawEgress: true }) },
    // BILLING_ENABLED is unset in self-host => isWorkspaceEntitled short-circuits true
    // without reading this, but keep it defined for safety.
    subscription: { findUnique: async () => null },
    mcpAccessLog: { groupBy: async () => [] as unknown[] },
    mcpAccessToken: {
      count: async () => [...tokens.values()].filter((t) => !t.revokedAt).length,
      create: async ({ data, select }: { data: Record<string, unknown>; select?: Record<string, true> }) => {
        const id = `pat_${nextId++}`;
        const row: PatRow = {
          id,
          tokenHash: data["tokenHash"] as string,
          workspaceId: data["workspaceId"] as string,
          userId: data["userId"] as string,
          label: data["label"] as string,
          scope: (data["scope"] as string) ?? "mcp:bank.read",
          lastUsedAt: null,
          createdAt: new Date(),
          revokedAt: null,
          expiresAt: (data["expiresAt"] as Date | null) ?? null,
        };
        tokens.set(id, row);
        return select ? { id } : row;
      },
      findUnique: async ({ where }: { where: { tokenHash?: string; id?: string } }) => {
        if (where.tokenHash) return [...tokens.values()].find((t) => t.tokenHash === where.tokenHash) ?? null;
        if (where.id) return tokens.get(where.id) ?? null;
        return null;
      },
      findMany: async ({ select }: { select?: Record<string, true> }) =>
        [...tokens.values()].map((row) =>
          select ? Object.fromEntries(Object.keys(select).map((k) => [k, (row as Record<string, unknown>)[k]])) : row,
        ),
      update: async ({ where, data }: { where: { id: string }; data: Record<string, unknown> }) => {
        const row = tokens.get(where.id);
        if (row) Object.assign(row, data);
        return row;
      },
      updateMany: async ({ where, data }: { where: Record<string, unknown>; data: Record<string, unknown> }) => {
        const row = tokens.get(where["id"] as string);
        if (!row || row.revokedAt !== null) return { count: 0 };
        Object.assign(row, data);
        return { count: 1 };
      },
    },
  };
}

const WEB_ORIGIN = "http://localhost:5273";
const SUBJECT = "local:owner-sub";

let app: FastifyInstance;
let fakePrisma: ReturnType<typeof makeFakePrisma>;
let issueSession: (subject: string) => Promise<string>;
let resolvePatPrincipal: typeof import("../../../src/routes/mcp/oauth/pat.js")["resolvePatPrincipal"];
let resetRegistry: () => void;
let sessionCookie = "";

const prevMode = process.env["AUTH_MODE"];

beforeAll(async () => {
  vi.stubEnv("NODE_ENV", "test");
  vi.stubEnv("AUTH_MODE", "local");
  vi.stubEnv("WEB_ORIGIN", WEB_ORIGIN);
  vi.stubEnv("PUBLIC_BASE_URL", "");
  // emulator flag => the local route's cookie is secure:false so a test cookie jar can read it.
  vi.stubEnv("FIREBASE_AUTH_EMULATOR_HOST", "127.0.0.1:9099");

  // Pin the session signing key before issue + verify.
  vaultStore.set("selfhost_session_signing_key", Buffer.alloc(32, 7).toString("base64"));

  const local = await import("../../../src/auth/local-provider.js");
  issueSession = local.issueSession;
  resolvePatPrincipal = (await import("../../../src/routes/mcp/oauth/pat.js")).resolvePatPrincipal;
  const registry = await import("../../../src/auth/provider-registry.js");
  resetRegistry = registry.__resetProviderRegistryForTest;
  resetRegistry();

  fakePrisma = makeFakePrisma();
  const { buildServer } = await import("../../../src/index.js");
  app = buildServer(fakePrisma as unknown as PrismaClient);
  await app.ready();

  sessionCookie = `__session=${await issueSession(SUBJECT)}`;
});

afterAll(async () => {
  if (app) await app.close();
  if (prevMode === undefined) delete process.env["AUTH_MODE"];
  else process.env["AUTH_MODE"] = prevMode;
  resetRegistry?.();
  vi.unstubAllEnvs();
});

beforeEach(() => {
  tokens.clear();
  nextId = 1;
});

describe("S11 PAT under AUTH_MODE=local (self-host, no Firebase)", () => {
  it("mints a PAT with the operator cookie on a same-origin POST (local CSRF exception)", async () => {
    const res = await app.inject({
      method: "POST",
      url: "/access-tokens",
      headers: { cookie: sessionCookie, origin: WEB_ORIGIN },
      payload: { label: "cto-agent" },
    });
    expect(res.statusCode).toBe(201);
    const body = res.json();
    expect(body.data.token.startsWith("cmcp_")).toBe(true);
    expect(body.data.label).toBe("cto-agent");
    // The stored row never carries the plaintext.
    expect([...tokens.values()][0]!.tokenHash).not.toBe(body.data.token);
  });

  it("BLOCKS a cookie-borne mint with NO Origin header (CSRF defense holds)", async () => {
    const res = await app.inject({
      method: "POST",
      url: "/access-tokens",
      headers: { cookie: sessionCookie }, // no Origin: a forged cross-site POST shape
      payload: { label: "forged" },
    });
    expect(res.statusCode).toBe(401);
    expect(tokens.size).toBe(0); // nothing minted
  });

  it("the minted cmcp_ token resolves to the workspace principal (the bridge to POST /mcp)", async () => {
    const mint = await app.inject({
      method: "POST",
      url: "/access-tokens",
      headers: { cookie: sessionCookie, origin: WEB_ORIGIN },
      payload: { label: "agent" },
    });
    const token = mint.json().data.token as string;

    const principal = await resolvePatPrincipal(fakePrisma as unknown as PrismaClient, token);
    expect(principal).not.toBeNull();
    expect(principal!.workspaceId).toBe("ws_1");
    expect(principal!.userId).toBe("user_1");
    expect(principal!.clientId).toMatch(/^pat:/);
  });

  it("a revoked token stops resolving (revoke is an instant cutoff for the agent)", async () => {
    const mint = await app.inject({
      method: "POST",
      url: "/access-tokens",
      headers: { cookie: sessionCookie, origin: WEB_ORIGIN },
      payload: { label: "agent" },
    });
    const token = mint.json().data.token as string;
    const id = mint.json().data.id as string;

    const revoke = await app.inject({
      method: "POST",
      url: `/access-tokens/${id}/revoke`,
      headers: { cookie: sessionCookie, origin: WEB_ORIGIN },
    });
    expect(revoke.statusCode).toBe(200);
    expect(revoke.json().data.revoked).toBe(true);

    expect(await resolvePatPrincipal(fakePrisma as unknown as PrismaClient, token)).toBeNull();
  });

  it("lists the operator's tokens with the cookie (a GET needs no Origin)", async () => {
    await app.inject({
      method: "POST",
      url: "/access-tokens",
      headers: { cookie: sessionCookie, origin: WEB_ORIGIN },
      payload: { label: "agent-1" },
    });
    const list = await app.inject({ method: "GET", url: "/access-tokens", headers: { cookie: sessionCookie } });
    expect(list.statusCode).toBe(200);
    const listed = list.json();
    expect(listed.data.tokens).toHaveLength(1);
    expect(listed.data.tokens[0].label).toBe("agent-1");
    expect(listed.data.tokens[0]).not.toHaveProperty("tokenHash");
  });
});
