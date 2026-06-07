// M2 discovery, exercised through the REAL server (buildServer + app.inject), no
// Docker/DB needed: the .well-known routes do not touch Prisma (the auth hook
// short-circuits on authRequired:false; /.well-known is allowlisted in the
// entitlement hook). Proves the kill-switch, the metadata wire shape, the JWKS,
// and the 401 -> resource_metadata challenge.

import { afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import { generateKeyPair, exportJWK, type KeyLike, type JWK } from "jose";
import type { FastifyInstance } from "fastify";
import type { PrismaClient } from "@connectai/database";
import { __setSigningKeyForTests } from "../../../src/routes/mcp/oauth/keys.js";

const BASE = "https://connai.dev";
const fakePrisma = {} as unknown as PrismaClient;

let privateKey: KeyLike;
let publicKey: KeyLike;
let publicJwk: JWK;
let app: FastifyInstance | undefined;

beforeAll(async () => {
  ({ privateKey, publicKey } = await generateKeyPair("ES256", { extractable: true }));
  publicJwk = { ...(await exportJWK(publicKey)), kid: "k1", alg: "ES256", use: "sig" } as JWK;
});

afterEach(async () => {
  if (app) {
    await app.close();
    app = undefined;
  }
  __setSigningKeyForTests(null);
  vi.unstubAllEnvs();
});

async function buildApp(oauthEnabled: boolean): Promise<FastifyInstance> {
  vi.stubEnv("NODE_ENV", "test");
  vi.stubEnv("PUBLIC_BASE_URL", BASE);
  if (oauthEnabled) vi.stubEnv("MCP_OAUTH_ENABLED", "true");
  else vi.stubEnv("MCP_OAUTH_ENABLED", undefined);
  __setSigningKeyForTests({ privateKey, publicKey, kid: "k1", publicJwk });
  const { buildServer } = await import("../../../src/index.js");
  const built = buildServer(fakePrisma);
  await built.ready();
  return built;
}

describe("MCP OAuth discovery (kill-switch ON)", () => {
  it("serves RFC 9728 protected-resource metadata", async () => {
    app = await buildApp(true);
    const res = await app.inject({ method: "GET", url: "/.well-known/oauth-protected-resource" });
    expect(res.statusCode).toBe(200);
    const body = res.json();
    expect(body.resource).toBe("https://connai.dev/mcp");
    expect(body.authorization_servers).toEqual(["https://connai.dev"]);
    expect(body.scopes_supported).toEqual(["mcp:bank.read"]);
  });

  it("serves RFC 8414 authorization-server metadata with PKCE S256", async () => {
    app = await buildApp(true);
    const res = await app.inject({ method: "GET", url: "/.well-known/oauth-authorization-server" });
    expect(res.statusCode).toBe(200);
    const body = res.json();
    expect(body.token_endpoint).toBe("https://connai.dev/mcp/oauth/token");
    expect(body.code_challenge_methods_supported).toEqual(["S256"]);
  });

  it("serves the public JWKS (no private key material)", async () => {
    app = await buildApp(true);
    const res = await app.inject({ method: "GET", url: "/.well-known/jwks.json" });
    expect(res.statusCode).toBe(200);
    const body = res.json();
    expect(Array.isArray(body.keys)).toBe(true);
    expect(body.keys[0].kty).toBe("EC");
    expect(body.keys[0].d).toBeUndefined();
  });

  it("a 401 from /mcp points clients at the protected-resource metadata", async () => {
    app = await buildApp(true);
    const res = await app.inject({
      method: "POST",
      url: "/mcp",
      headers: { "content-type": "application/json", accept: "application/json, text/event-stream" },
      payload: { jsonrpc: "2.0", id: 1, method: "tools/list", params: {} },
    });
    expect(res.statusCode).toBe(401);
    expect(res.headers["www-authenticate"]).toContain(
      'resource_metadata="https://connai.dev/.well-known/oauth-protected-resource"',
    );
  });
});

describe("MCP OAuth discovery (kill-switch OFF)", () => {
  it("does not serve the .well-known metadata (route absent)", async () => {
    app = await buildApp(false);
    const res = await app.inject({ method: "GET", url: "/.well-known/oauth-protected-resource" });
    // The route is not registered; the request falls through to the global notFound
    // path (which the auth hook answers with 401). The contract is: NOT served as
    // metadata. (Do not assume the fallthrough body is JSON.)
    expect(res.statusCode).not.toBe(200);
    expect(res.payload).not.toContain('"resource"');
  });

  it("a 401 from /mcp omits resource_metadata when OAuth is off", async () => {
    app = await buildApp(false);
    const res = await app.inject({
      method: "POST",
      url: "/mcp",
      headers: { "content-type": "application/json", accept: "application/json, text/event-stream" },
      payload: { jsonrpc: "2.0", id: 1, method: "tools/list", params: {} },
    });
    expect(res.statusCode).toBe(401);
    expect(res.headers["www-authenticate"]).not.toContain("resource_metadata");
  });
});
