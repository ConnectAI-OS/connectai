// resolveMcpPrincipal: the unified RS resolver. A valid MCP JWT resolves to the
// workspace-scoped principal; anything else falls back to the dev token (non-prod).

import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { generateKeyPair, exportJWK, type KeyLike, type JWK } from "jose";
import { randomUUID } from "node:crypto";
import { resolveMcpPrincipal } from "../../../src/routes/mcp/oauth/principal.js";
import { mintAccessToken } from "../../../src/routes/mcp/oauth/tokens.js";
import { __setSigningKeyForTests } from "../../../src/routes/mcp/oauth/keys.js";

const ISSUER = "https://connai.dev";
const findFirst = vi.fn();
const prisma = { user: { findFirst } } as unknown as Parameters<typeof resolveMcpPrincipal>[0];

let privateKey: KeyLike;
let publicKey: KeyLike;
let publicJwk: JWK;

beforeAll(async () => {
  ({ privateKey, publicKey } = await generateKeyPair("ES256", { extractable: true }));
  publicJwk = { ...(await exportJWK(publicKey)), kid: "k1", alg: "ES256", use: "sig" } as JWK;
});

beforeEach(() => {
  findFirst.mockReset();
  vi.stubEnv("NODE_ENV", "test");
  __setSigningKeyForTests({ privateKey, publicKey, kid: "k1", publicJwk });
});

afterEach(() => {
  __setSigningKeyForTests(null);
  vi.unstubAllEnvs();
});

async function mintFor(sub: string, workspaceId: string, clientId: string): Promise<string> {
  return mintAccessToken({
    privateKey,
    kid: "k1",
    issuer: ISSUER,
    sub,
    workspaceId,
    clientId,
    jti: randomUUID(),
  });
}

describe("resolveMcpPrincipal", () => {
  it("resolves a valid MCP JWT to the workspace-scoped principal (no DB lookup)", async () => {
    const token = await mintFor("user_42", "ws_42", "claude-desktop");
    const p = await resolveMcpPrincipal(prisma, token, ISSUER);
    expect(p).toEqual({ userId: "user_42", workspaceId: "ws_42", clientId: "claude-desktop" });
    expect(findFirst).not.toHaveBeenCalled();
  });

  it("rejects a JWT minted for a different issuer/audience and falls through", async () => {
    const token = await mintFor("user_42", "ws_42", "c");
    // Verifying against a different issuer fails aud/iss, and with no dev token set
    // the dev fallback returns null.
    const p = await resolveMcpPrincipal(prisma, token, "https://evil.example");
    expect(p).toBeNull();
  });

  it("falls back to the dev token when the bearer is not a valid JWT (non-prod)", async () => {
    vi.stubEnv("MCP_DEV_TOKEN", "dev-tok");
    vi.stubEnv("MCP_DEV_WORKSPACE_ID", "ws_dev");
    findFirst.mockResolvedValue({ id: "user_dev" });
    const p = await resolveMcpPrincipal(prisma, "dev-tok", ISSUER);
    expect(p).toEqual({ userId: "user_dev", workspaceId: "ws_dev", clientId: "dev-token" });
  });

  it("returns null for a garbage bearer with no dev token configured", async () => {
    const p = await resolveMcpPrincipal(prisma, "garbage", ISSUER);
    expect(p).toBeNull();
  });

  it("resolves a Personal Access Token (M6 fallback) to its principal", async () => {
    const patPrisma = {
      mcpAccessToken: {
        findUnique: vi.fn().mockResolvedValue({ id: "pat_1", userId: "u_pat", workspaceId: "ws_pat", revokedAt: null }),
        update: vi.fn().mockResolvedValue({}),
      },
    } as unknown as Parameters<typeof resolveMcpPrincipal>[0];
    const p = await resolveMcpPrincipal(patPrisma, "cmcp_sometoken", ISSUER);
    expect(p).toEqual({ userId: "u_pat", workspaceId: "ws_pat", clientId: "pat:pat_1" });
  });

  it("returns null for no bearer", async () => {
    const p = await resolveMcpPrincipal(prisma, undefined, ISSUER);
    expect(p).toBeNull();
    expect(findFirst).not.toHaveBeenCalled();
  });
});
