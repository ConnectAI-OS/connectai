// M2 token core: mint + verify the workspace-scoped MCP access JWT, with the
// RFC 8707 audience binding and scope assertion. Hermetic: an ES256 keypair is
// generated in-process (no env/vault).

import { describe, expect, it, beforeAll } from "vitest";
import { generateKeyPair, type KeyLike } from "jose";
import { randomUUID } from "node:crypto";
import {
  mintAccessToken,
  verifyAccessToken,
  McpTokenError,
  MCP_SCOPE,
  mcpResourceUri,
} from "../../../src/routes/mcp/oauth/tokens.js";

const ISSUER = "https://connai.dev";
let privateKey: KeyLike;
let publicKey: KeyLike;
let otherPublicKey: KeyLike;

beforeAll(async () => {
  ({ privateKey, publicKey } = await generateKeyPair("ES256", { extractable: true }));
  ({ publicKey: otherPublicKey } = await generateKeyPair("ES256", { extractable: true }));
});

function mint(overrides: Partial<Parameters<typeof mintAccessToken>[0]> = {}): Promise<string> {
  return mintAccessToken({
    privateKey,
    kid: "k1",
    issuer: ISSUER,
    sub: "user_1",
    workspaceId: "ws_1",
    clientId: "client_1",
    jti: randomUUID(),
    ...overrides,
  });
}

describe("mint + verify round-trip", () => {
  it("mints a token whose claims survive verification", async () => {
    const token = await mint();
    const v = await verifyAccessToken({ publicKey, issuer: ISSUER, token });
    expect(v.sub).toBe("user_1");
    expect(v.workspaceId).toBe("ws_1");
    expect(v.clientId).toBe("client_1");
    expect(v.scopes).toContain(MCP_SCOPE);
    expect(v.expiresAt).toBeGreaterThan(Math.floor(Date.now() / 1000));
  });

  it("binds aud to the canonical /mcp resource (mcpResourceUri)", async () => {
    expect(mcpResourceUri(ISSUER)).toBe("https://connai.dev/mcp");
    expect(mcpResourceUri("https://connai.dev/")).toBe("https://connai.dev/mcp");
  });
});

describe("verify rejects bad tokens", () => {
  it("rejects a token whose audience/issuer is a DIFFERENT server (RFC 8707 replay defense)", async () => {
    const token = await mint(); // issued for https://connai.dev
    await expect(
      verifyAccessToken({ publicKey, issuer: "https://evil.example", token }),
    ).rejects.toBeInstanceOf(McpTokenError);
  });

  it("rejects an expired token", async () => {
    const past = Math.floor(Date.now() / 1000) - 3600;
    const token = await mint({ nowSec: past, expiresInSec: 600 });
    await expect(verifyAccessToken({ publicKey, issuer: ISSUER, token })).rejects.toBeInstanceOf(
      McpTokenError,
    );
  });

  it("rejects a token missing the required scope", async () => {
    const token = await mint({ scope: "some:other-scope" });
    await expect(verifyAccessToken({ publicKey, issuer: ISSUER, token })).rejects.toThrow(
      /required scope/,
    );
  });

  it("rejects a token signed by a different key", async () => {
    const token = await mint();
    await expect(
      verifyAccessToken({ publicKey: otherPublicKey, issuer: ISSUER, token }),
    ).rejects.toBeInstanceOf(McpTokenError);
  });

  it("accepts a custom requiredScope when present", async () => {
    const token = await mint({ scope: "mcp:bank.read mcp:extra" });
    const v = await verifyAccessToken({
      publicKey,
      issuer: ISSUER,
      token,
      requiredScope: "mcp:extra",
    });
    expect(v.scopes).toEqual(["mcp:bank.read", "mcp:extra"]);
  });

  it("rejects a token missing workspace_id even if otherwise valid", async () => {
    // Mint a raw JWT (via the lib) with the right aud/iss/scope but no workspace_id.
    const { SignJWT } = await import("jose");
    const token = await new SignJWT({ scope: MCP_SCOPE, client_id: "c" })
      .setProtectedHeader({ alg: "ES256", kid: "k1" })
      .setIssuer(ISSUER)
      .setAudience(mcpResourceUri(ISSUER))
      .setSubject("user_1")
      .setIssuedAt()
      .setExpirationTime("10m")
      .sign(privateKey);
    await expect(verifyAccessToken({ publicKey, issuer: ISSUER, token })).rejects.toThrow(
      /workspace_id/,
    );
  });
});
