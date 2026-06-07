// M6 Personal Access Token management routes, exercised over REAL HTTP against the
// real server with an in-memory prisma (no Docker). Proves the route-level
// behavior the pat.unit tests can't see: the empty-label 400, the 80-char label
// cap, the active-PAT cap 429, and the mint -> list -> revoke happy path. These
// are mutating routes, so they require a Bearer (the sec-2 CSRF gate); the Firebase
// mock verifies "token:<uid>". No em dashes (CLAUDE.md).

import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import type { AddressInfo } from "node:net";
import type { FastifyInstance } from "fastify";
import type { PrismaClient } from "@connectai/database";

// Firebase: "token:<uid>" verifies to that uid (emulator-style), for both the
// Bearer (verifyIdToken) and cookie (verifySessionCookie) paths.
vi.mock("../../../src/lib/firebase-admin.js", () => ({
  getFirebaseAuth: () => ({
    verifyIdToken: async (t: string) => {
      if (typeof t === "string" && t.startsWith("token:")) return { uid: t.slice("token:".length) };
      throw new Error("invalid token");
    },
    verifySessionCookie: async (t: string) => {
      if (typeof t === "string" && t.startsWith("token:")) return { uid: t.slice("token:".length) };
      throw new Error("invalid cookie");
    },
  }),
}));

// ---- in-memory prisma: the auth-hook user lookup + the McpAccessToken model ----
const tokens = new Map<string, Record<string, unknown>>();
let activeCount = 0;
let nextId = 1;
// Drives isWorkspaceEntitled when BILLING_ENABLED=true (null => not entitled).
let subscriptionRow: { status: string } | null = { status: "active" };

function makeFakePrisma() {
  return {
    user: {
      findUnique: async () => ({ id: "user_1", workspaceId: "ws_1" }),
    },
    workspace: {
      findUnique: async () => ({ mcpRawEgress: true }),
    },
    subscription: {
      findUnique: async () => subscriptionRow,
    },
    mcpAccessLog: {
      groupBy: async () => [] as unknown[],
    },
    mcpAccessToken: {
      count: async () => activeCount,
      create: async ({ data, select }: { data: Record<string, unknown>; select?: Record<string, true> }) => {
        const id = `pat_${nextId++}`;
        tokens.set(id, { id, ...data, lastUsedAt: null, createdAt: new Date(), revokedAt: null });
        return select ? { id } : { id, ...data };
      },
      findMany: async ({ select }: { select?: Record<string, true> }) =>
        // Honor `select` like real prisma (listPats projects away tokenHash).
        [...tokens.values()].map((row) =>
          select ? Object.fromEntries(Object.keys(select).map((k) => [k, row[k]])) : row,
        ),
      updateMany: async ({ where, data }: { where: Record<string, unknown>; data: Record<string, unknown> }) => {
        const row = tokens.get(where["id"] as string);
        if (!row || row["revokedAt"] !== null) return { count: 0 };
        Object.assign(row, data);
        return { count: 1 };
      },
    },
  };
}

let app: FastifyInstance;
let base: string;
// The SPA sends the Bearer on every fetch; mutating routes require it (sec-2).
const BEARER = "Bearer token:owner-sub";
const AUTH = { authorization: BEARER, "content-type": "application/json" };

beforeAll(async () => {
  vi.stubEnv("NODE_ENV", "test");
  vi.stubEnv("PUBLIC_BASE_URL", "");
  vi.stubEnv("WEB_ORIGIN", "http://localhost:5173");
  vi.stubEnv("FIREBASE_AUTH_EMULATOR_HOST", "127.0.0.1:9099");

  const { buildServer } = await import("../../../src/index.js");
  app = buildServer(makeFakePrisma() as unknown as PrismaClient);
  await app.listen({ port: 0, host: "127.0.0.1" });
  const addr = app.server.address() as AddressInfo;
  base = `http://127.0.0.1:${addr.port}`;
  vi.stubEnv("PUBLIC_BASE_URL", base);
});

afterAll(async () => {
  if (app) await app.close();
  vi.unstubAllEnvs();
});

beforeEach(() => {
  tokens.clear();
  activeCount = 0;
  nextId = 1;
  subscriptionRow = { status: "active" };
});

describe("M6 PAT routes (real HTTP, in-memory prisma)", () => {
  it("rejects an empty/whitespace label with a 400 validation_failed", async () => {
    const res = await fetch(`${base}/access-tokens`, {
      method: "POST",
      headers: AUTH,
      body: JSON.stringify({ label: "   " }),
    });
    expect(res.status).toBe(400);
    const body = await res.json();
    expect(body.error.code).toBe("validation_failed");
  });

  it("mints a PAT (plaintext once), caps the label at 80 chars, then lists + revokes it", async () => {
    const longLabel = "x".repeat(200);
    const mint = await fetch(`${base}/access-tokens`, {
      method: "POST",
      headers: AUTH,
      body: JSON.stringify({ label: longLabel }),
    });
    expect(mint.status).toBe(201);
    const minted = await mint.json();
    expect(minted.data.token.startsWith("cmcp_")).toBe(true);
    expect(minted.data.label).toHaveLength(80); // sliced to MAX_LABEL

    // The stored row never carries the plaintext.
    const stored = [...tokens.values()][0]!;
    expect(Object.values(stored)).not.toContain(minted.data.token);

    const list = await fetch(`${base}/access-tokens`, { headers: { authorization: AUTH.authorization } });
    expect(list.status).toBe(200);
    const listed = await list.json();
    expect(listed.data.tokens).toHaveLength(1);
    expect(listed.data.tokens[0]).not.toHaveProperty("tokenHash");
    expect(listed.data.tokens[0].readCount).toBe(0); // no audit rows in the fake
    expect(listed.data.tokens[0].expiresAt).toBeNull(); // no ttlDays => never expires

    // Bodyless POST: send only the Bearer (no JSON content-type, no empty body).
    const revoke = await fetch(`${base}/access-tokens/${minted.data.id}/revoke`, {
      method: "POST",
      headers: { authorization: BEARER },
    });
    expect(revoke.status).toBe(200);
    expect((await revoke.json()).data.revoked).toBe(true);
  });

  it("mints with a finite ttlDays and surfaces expiresAt ~ now + ttl", async () => {
    const before = Date.now();
    const mint = await fetch(`${base}/access-tokens`, {
      method: "POST",
      headers: AUTH,
      body: JSON.stringify({ label: "expiring", ttlDays: 30 }),
    });
    expect(mint.status).toBe(201);
    const list = await fetch(`${base}/access-tokens`, { headers: { authorization: BEARER } });
    const tok = (await list.json()).data.tokens[0];
    expect(tok.expiresAt).not.toBeNull();
    const driftMs = Math.abs(new Date(tok.expiresAt).getTime() - (before + 30 * 86_400_000));
    expect(driftMs).toBeLessThan(10_000);
  });

  it("rejects an invalid ttlDays with 400 validation_failed", async () => {
    for (const bad of [0, -5, 999, 30.5, "abc"]) {
      const res = await fetch(`${base}/access-tokens`, {
        method: "POST",
        headers: AUTH,
        body: JSON.stringify({ label: "x", ttlDays: bad }),
      });
      expect(res.status, `ttlDays=${bad}`).toBe(400);
      expect((await res.json()).error.code).toBe("validation_failed");
    }
    expect(tokens.size).toBe(0); // nothing minted on any invalid attempt
  });

  it("returns 429 rate_limited once the active-PAT cap is reached", async () => {
    activeCount = 20; // MAX_ACTIVE_PATS
    const res = await fetch(`${base}/access-tokens`, {
      method: "POST",
      headers: AUTH,
      body: JSON.stringify({ label: "one-too-many" }),
    });
    expect(res.status).toBe(429);
    expect((await res.json()).error.code).toBe("rate_limited");
    expect(tokens.size).toBe(0); // nothing minted
  });

  it("rejects an unauthenticated mint (no Bearer) with 401", async () => {
    const res = await fetch(`${base}/access-tokens`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ label: "nope" }),
    });
    expect(res.status).toBe(401);
  });

  it("gates minting on entitlement but keeps LIST + REVOKE open for a lapsed workspace", async () => {
    // Seed an existing token before the lapse so revoke has something to act on.
    tokens.set("pat_seed", { id: "pat_seed", workspaceId: "ws_1", userId: "user_1", label: "old", revokedAt: null });

    vi.stubEnv("BILLING_ENABLED", "true");
    subscriptionRow = null; // no active subscription
    try {
      const mint = await fetch(`${base}/access-tokens`, {
        method: "POST",
        headers: AUTH,
        body: JSON.stringify({ label: "lapsed" }),
      });
      expect(mint.status).toBe(403);
      expect((await mint.json()).error.code).toBe("subscription_required");
      expect(tokens.size).toBe(1); // only the seed; nothing new minted

      // ...but a lapsed owner can still LIST and REVOKE (cleanup): the prefix stays open.
      const list = await fetch(`${base}/access-tokens`, { headers: { authorization: BEARER } });
      expect(list.status).toBe(200);

      const revoke = await fetch(`${base}/access-tokens/pat_seed/revoke`, {
        method: "POST",
        headers: { authorization: BEARER },
      });
      expect(revoke.status).toBe(200);
      expect((await revoke.json()).data.revoked).toBe(true);
    } finally {
      vi.stubEnv("BILLING_ENABLED", "");
    }
  });
});
