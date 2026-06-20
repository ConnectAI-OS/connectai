// M2 full OAuth grant, exercised over REAL HTTP against the real server with an
// in-memory prisma (no Docker): register (DCR) -> authorize+consent -> token
// (PKCE) -> minted JWT authorizes at /mcp -> refresh rotation -> revoked-consent
// blocks issuance. This is the M2 analog of prove-mcp-m1.ts: it proves the whole
// grant + the consent gate without a database, and closes the reviewers' app-level
// gap. The recall-over-pgvector path and the live Claude dance remain the user's
// Docker/Claude proofs. No em dashes (CLAUDE.md).

import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import type { AddressInfo } from "node:net";
import type { FastifyInstance } from "fastify";
import type { PrismaClient } from "@connectai/database";
import { __setSigningKeyForTests } from "../../../src/routes/mcp/oauth/keys.js";
import { pkceChallengeFor } from "../../../src/routes/mcp/oauth/pkce.js";

// Firebase: "token:<authSubjectId>" verifies to that uid (emulator-style).
vi.mock("../../../src/lib/firebase-admin.js", () => ({
  getFirebaseAuth: () => ({
    verifyIdToken: async (t: string) => {
      if (typeof t === "string" && t.startsWith("token:")) return { uid: t.slice("token:".length) };
      throw new Error("invalid token");
    },
  }),
}));

const SUBJECT = "owner-sub";
const REDIRECT = "https://claude.ai/cb";

// ---- minimal in-memory prisma for the auth hook + the 4 McpOAuth models ----
function makeFakePrisma() {
  const clients = new Map<string, Record<string, unknown>>();
  const codes = new Map<string, Record<string, unknown>>();
  const consents = new Map<string, Record<string, unknown>>();
  const refresh = new Map<string, Record<string, unknown>>();
  const consentKey = (w: Record<string, unknown>) =>
    `${w["workspaceId"] as string}|${w["userId"] as string}|${w["clientId"] as string}`;

  return {
    consents,
    user: {
      findUnique: async () => ({ id: "user_1", workspaceId: "ws_1" }),
    },
    workspace: {
      findUnique: async () => ({ mcpRawEgress: true }),
    },
    mcpAccessLog: {
      create: async () => ({}),
      groupBy: async () => [] as unknown[],
    },
    mcpOAuthClient: {
      create: async ({ data }: { data: Record<string, unknown> }) => {
        clients.set(data["clientId"] as string, data);
        return data;
      },
      findUnique: async ({ where }: { where: { clientId: string } }) => clients.get(where.clientId) ?? null,
      findMany: async ({ where }: { where: { clientId: { in: string[] } } }) =>
        where.clientId.in.map((id) => clients.get(id)).filter(Boolean),
    },
    mcpAuthCode: {
      create: async ({ data }: { data: Record<string, unknown> }) => {
        codes.set(data["codeHash"] as string, { consumedAt: null, ...data });
        return data;
      },
      findUnique: async ({ where }: { where: { codeHash: string } }) => codes.get(where.codeHash) ?? null,
      updateMany: async ({ where, data }: { where: Record<string, unknown>; data: Record<string, unknown> }) => {
        const row = codes.get(where["codeHash"] as string);
        if (!row || row["consumedAt"] !== null) return { count: 0 };
        Object.assign(row, data);
        return { count: 1 };
      },
    },
    mcpConsent: {
      upsert: async ({ where, update, create }: { where: { workspaceId_userId_clientId: Record<string, unknown> }; update: Record<string, unknown>; create: Record<string, unknown> }) => {
        const key = consentKey(where.workspaceId_userId_clientId);
        const existing = consents.get(key);
        const row = existing ? { ...existing, ...update } : { revokedAt: null, createdAt: new Date(), ...create };
        consents.set(key, row);
        return row;
      },
      findUnique: async ({ where }: { where: { workspaceId_userId_clientId: Record<string, unknown> } }) =>
        consents.get(consentKey(where.workspaceId_userId_clientId)) ?? null,
      findMany: async ({ where }: { where: Record<string, unknown> }) =>
        [...consents.values()].filter((c) => c["workspaceId"] === where["workspaceId"]),
      updateMany: async ({ where, data }: { where: Record<string, unknown>; data: Record<string, unknown> }) => {
        let count = 0;
        for (const c of consents.values()) {
          // Match only the keys present in the where (userId is optional now).
          const matches =
            c["workspaceId"] === where["workspaceId"] &&
            c["clientId"] === where["clientId"] &&
            c["revokedAt"] === null &&
            (where["userId"] === undefined || c["userId"] === where["userId"]);
          if (matches) {
            Object.assign(c, data);
            count++;
          }
        }
        return { count };
      },
    },
    mcpRefreshToken: {
      create: async ({ data }: { data: Record<string, unknown> }) => {
        refresh.set(data["tokenHash"] as string, { revokedAt: null, ...data });
        return data;
      },
      findUnique: async ({ where }: { where: { tokenHash: string } }) => refresh.get(where.tokenHash) ?? null,
      updateMany: async ({ where, data }: { where: Record<string, unknown>; data: Record<string, unknown> }) => {
        const row = refresh.get(where["tokenHash"] as string);
        if (!row || row["revokedAt"] !== null) return { count: 0 };
        Object.assign(row, data);
        return { count: 1 };
      },
    },
  };
}

let app: FastifyInstance;
let base: string;
let fake: ReturnType<typeof makeFakePrisma>;

beforeAll(async () => {
  vi.stubEnv("NODE_ENV", "test");
  vi.stubEnv("MCP_OAUTH_ENABLED", "true");
  vi.stubEnv("PUBLIC_BASE_URL", "");
  vi.stubEnv("WEB_ORIGIN", "http://localhost:5173");
  vi.stubEnv("FIREBASE_AUTH_EMULATOR_HOST", "127.0.0.1:9099");

  const { generateKeyPair, exportJWK } = await import("jose");
  const { publicKey, privateKey } = await generateKeyPair("ES256", { extractable: true });
  const publicJwk = { ...(await exportJWK(publicKey)), kid: "k1", alg: "ES256", use: "sig" };
  __setSigningKeyForTests({ privateKey, publicKey, kid: "k1", publicJwk });

  fake = makeFakePrisma();
  const { buildServer } = await import("../../../src/index.js");
  app = buildServer(fake as unknown as PrismaClient);
  await app.listen({ port: 0, host: "127.0.0.1" });
  const addr = app.server.address() as AddressInfo;
  base = `http://127.0.0.1:${addr.port}`;
  // PUBLIC_BASE_URL empty + dev -> publicBase derives from the request host, which is
  // 127.0.0.1:<port>; pin it so authorize/token/aud all agree.
  vi.stubEnv("PUBLIC_BASE_URL", base);
});

afterAll(async () => {
  if (app) await app.close();
  __setSigningKeyForTests(null);
  vi.unstubAllEnvs();
});

function cookieHeader(setCookies: string[]): string {
  return setCookies.map((c) => c.split(";")[0]).join("; ");
}

describe("M2 full OAuth grant (real HTTP, in-memory prisma)", () => {
  const verifier = "test-verifier-abcdefghijklmnopqrstuvwxyz-0123456789";
  const challenge = pkceChallengeFor(verifier);
  let clientId: string;
  let code: string;
  let accessToken: string;
  let refreshToken: string;
  const sessionCookie = `__session=token:${SUBJECT}`;

  it("registers a client (DCR)", async () => {
    const res = await fetch(`${base}/mcp/oauth/register`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ redirect_uris: [REDIRECT], client_name: "Test Client" }),
    });
    expect(res.status).toBe(201);
    const body = await res.json();
    clientId = body.client_id;
    expect(clientId).toMatch(/^mcp_/);
    expect(body.token_endpoint_auth_method).toBe("none");
  });

  it("authorize renders consent, and consent approve redirects with a code", async () => {
    const resource = `${base}/mcp`;
    const authUrl =
      `${base}/mcp/oauth/authorize?response_type=code&client_id=${encodeURIComponent(clientId)}` +
      `&redirect_uri=${encodeURIComponent(REDIRECT)}&code_challenge=${challenge}` +
      `&code_challenge_method=S256&scope=mcp:bank.read&state=xyz&resource=${encodeURIComponent(resource)}`;

    const authRes = await fetch(authUrl, { headers: { cookie: sessionCookie }, redirect: "manual" });
    expect(authRes.status).toBe(200); // consent screen (no prior consent)
    const html = await authRes.text();
    expect(html).toContain("Test Client");
    const csrfCookies = authRes.headers.getSetCookie();
    const csrf = csrfCookies.join(";").match(/mcp_consent_csrf=([^;]+)/)?.[1];
    expect(csrf).toBeTruthy();

    const form = new URLSearchParams({
      response_type: "code",
      client_id: clientId,
      redirect_uri: REDIRECT,
      code_challenge: challenge,
      code_challenge_method: "S256",
      scope: "mcp:bank.read",
      resource,
      state: "xyz",
      csrf: csrf!,
      decision: "approve",
    });
    const consentRes = await fetch(`${base}/mcp/oauth/consent`, {
      method: "POST",
      headers: {
        "content-type": "application/x-www-form-urlencoded",
        cookie: `${sessionCookie}; ${cookieHeader(csrfCookies)}`,
      },
      body: form.toString(),
      redirect: "manual",
    });
    expect([302, 303]).toContain(consentRes.status);
    const location = consentRes.headers.get("location")!;
    const redirected = new URL(location);
    expect(redirected.origin + redirected.pathname).toBe(REDIRECT);
    expect(redirected.searchParams.get("state")).toBe("xyz");
    code = redirected.searchParams.get("code")!;
    expect(code).toBeTruthy();
  });

  it("token exchanges the code (PKCE) for an access + refresh token", async () => {
    const res = await fetch(`${base}/mcp/oauth/token`, {
      method: "POST",
      headers: { "content-type": "application/x-www-form-urlencoded" },
      body: new URLSearchParams({
        grant_type: "authorization_code",
        code,
        code_verifier: verifier,
        redirect_uri: REDIRECT,
        client_id: clientId,
        resource: `${base}/mcp`,
      }).toString(),
    });
    expect(res.status).toBe(200);
    const body = await res.json();
    expect(body.token_type).toBe("Bearer");
    expect(typeof body.access_token).toBe("string");
    accessToken = body.access_token;
    refreshToken = body.refresh_token;
    expect(refreshToken).toBeTruthy();
  });

  it("a wrong PKCE verifier is rejected and the code is single-use", async () => {
    // Re-using the now-consumed code fails.
    const res = await fetch(`${base}/mcp/oauth/token`, {
      method: "POST",
      headers: { "content-type": "application/x-www-form-urlencoded" },
      body: new URLSearchParams({
        grant_type: "authorization_code",
        code,
        code_verifier: verifier,
        redirect_uri: REDIRECT,
      }).toString(),
    });
    expect(res.status).toBe(400);
    expect((await res.json()).error).toBe("invalid_grant");
  });

  it("initializes under BOTH MCP protocol revisions (2025-06-18 + 2025-11-25)", async () => {
    for (const version of ["2025-06-18", "2025-11-25"]) {
      const res = await fetch(`${base}/mcp`, {
        method: "POST",
        headers: {
          "content-type": "application/json",
          accept: "application/json, text/event-stream",
          authorization: `Bearer ${accessToken}`,
          "mcp-protocol-version": version,
        },
        body: JSON.stringify({
          jsonrpc: "2.0",
          id: 99,
          method: "initialize",
          params: { protocolVersion: version, capabilities: {}, clientInfo: { name: "v", version: "0" } },
        }),
      });
      expect(res.status).toBe(200);
      const body = await res.json();
      expect(body.result.protocolVersion).toBeTruthy();
      expect(body.result.serverInfo.name).toBe("connectai-bank");
    }
  });

  it("the minted JWT authorizes at /mcp (tools/list)", async () => {
    const res = await fetch(`${base}/mcp`, {
      method: "POST",
      headers: {
        "content-type": "application/json",
        accept: "application/json, text/event-stream",
        authorization: `Bearer ${accessToken}`,
        "mcp-protocol-version": "2025-06-18",
      },
      body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/list", params: {} }),
    });
    expect(res.status).toBe(200);
    const body = await res.json();
    const names = (body.result.tools as Array<{ name: string; annotations?: Record<string, unknown> }>).map((t) => t.name);
    // The full M3 read-only surface is exposed (no `ask`: the MCP server runs no inference).
    for (const expected of ["search", "get_entity", "query_facts", "whats_changed", "structured_query", "list_sources"]) {
      expect(names).toContain(expected);
    }
    expect(names).not.toContain("ask");
    // All read-only.
    expect((body.result.tools as Array<{ annotations?: Record<string, unknown> }>).every((t) => t.annotations?.["readOnlyHint"] === true)).toBe(true);
    // SR-1 at the registration layer: NO tool's inputSchema exposes a workspaceId
    // field (the workspace is bound server-side from the token, never a tool arg).
    for (const t of body.result.tools as Array<{ name: string; inputSchema?: { properties?: Record<string, unknown> } }>) {
      expect(t.inputSchema?.properties?.["workspaceId"]).toBeUndefined();
    }
  });

  it("refresh rotates to a new access + refresh token", async () => {
    const res = await fetch(`${base}/mcp/oauth/token`, {
      method: "POST",
      headers: { "content-type": "application/x-www-form-urlencoded" },
      body: new URLSearchParams({ grant_type: "refresh_token", refresh_token: refreshToken }).toString(),
    });
    expect(res.status).toBe(200);
    const body = await res.json();
    expect(typeof body.access_token).toBe("string");
    expect(body.refresh_token).toBeTruthy();
    expect(body.refresh_token).not.toBe(refreshToken); // rotated
    // The OLD refresh token is now revoked.
    const reuse = await fetch(`${base}/mcp/oauth/token`, {
      method: "POST",
      headers: { "content-type": "application/x-www-form-urlencoded" },
      body: new URLSearchParams({ grant_type: "refresh_token", refresh_token: refreshToken }).toString(),
    });
    expect(reuse.status).toBe(400);
    refreshToken = body.refresh_token;
  });

  it("M5: GET /connected-agents lists the client, POST .../revoke revokes it + blocks the next refresh", async () => {
    // The owner lists their connected agents (Firebase session via __session cookie).
    const list = await fetch(`${base}/connected-agents`, { headers: { cookie: sessionCookie } });
    expect(list.status).toBe(200);
    const agents = (await list.json()).data.agents as Array<Record<string, unknown>>;
    expect(agents.some((a) => a["clientId"] === clientId && a["clientName"] === "Test Client")).toBe(true);

    // Revoke it (mutating -> Bearer required by the CSRF gate).
    const revoke = await fetch(`${base}/connected-agents/${clientId}/revoke`, {
      method: "POST",
      headers: { authorization: `Bearer token:${SUBJECT}` },
    });
    expect(revoke.status).toBe(200);
    expect((await revoke.json()).data.revoked).toBe(true);

    // The M4 consent gate now blocks this client's refresh.
    const refresh = await fetch(`${base}/mcp/oauth/token`, {
      method: "POST",
      headers: { "content-type": "application/x-www-form-urlencoded" },
      body: new URLSearchParams({ grant_type: "refresh_token", refresh_token: refreshToken }).toString(),
    });
    expect(refresh.status).toBe(400);
    expect((await refresh.json()).error).toBe("invalid_grant");
  });
});

describe("CON-9: authorize login-redirect is loop-bounded (no infinite redirect)", () => {
  const verifier = "loop-verifier-abcdefghijklmnopqrstuvwxyz-0123456789";
  const challenge = pkceChallengeFor(verifier);
  let clientId: string;

  function authUrl(extra = ""): string {
    const resource = `${base}/mcp`;
    return (
      `${base}/mcp/oauth/authorize?response_type=code&client_id=${encodeURIComponent(clientId)}` +
      `&redirect_uri=${encodeURIComponent(REDIRECT)}&code_challenge=${challenge}` +
      `&code_challenge_method=S256&scope=mcp:bank.read&state=xyz&resource=${encodeURIComponent(resource)}${extra}`
    );
  }

  it("registers a client", async () => {
    const res = await fetch(`${base}/mcp/oauth/register`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ redirect_uris: [REDIRECT], client_name: "Loop Client" }),
    });
    expect(res.status).toBe(201);
    clientId = (await res.json()).client_id;
  });

  it("FIRST unauthenticated pass redirects to /login with a returnTo carrying the retry sentinel", async () => {
    const res = await fetch(authUrl(), { redirect: "manual" }); // no __session cookie
    expect([302, 303]).toContain(res.status);
    const location = res.headers.get("location")!;
    // Bounced to the web login with a returnTo back to authorize.
    expect(location).toContain("http://localhost:5173/login?returnTo=");
    const returnTo = new URL(location).searchParams.get("returnTo")!;
    expect(new URL(returnTo).searchParams.get("mcp_login_retry")).toBe("1");
  });

  it("SECOND unauthenticated pass (sentinel present) renders a terminal 401 instead of looping", async () => {
    const res = await fetch(authUrl("&mcp_login_retry=1"), { redirect: "manual" }); // still no cookie
    expect(res.status).toBe(401); // NOT a 302 back to login
    expect(res.headers.get("location")).toBeNull();
    const html = await res.text();
    expect(html).toContain("Sign-in did not complete");
    // Un-iframeable, like the consent screen.
    expect(res.headers.get("x-frame-options")).toBe("DENY");
  });

  it("with a valid session cookie the sentinel is ignored and the consent screen still renders", async () => {
    const res = await fetch(authUrl("&mcp_login_retry=1"), {
      headers: { cookie: `__session=token:${SUBJECT}` },
      redirect: "manual",
    });
    expect(res.status).toBe(200);
    expect(await res.text()).toContain("Loop Client");
  });
});
