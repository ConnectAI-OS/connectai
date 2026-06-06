// PKCE S256 helpers + the auth-code store (hashing, single-use binding).

import { describe, expect, it, vi } from "vitest";
import { pkceChallengeFor, verifyPkce, sha256Base64Url } from "../../../src/routes/mcp/oauth/pkce.js";
import { hashToken, createAuthCode, AUTH_CODE_TTL_SEC } from "../../../src/routes/mcp/oauth/codes.js";

describe("PKCE S256", () => {
  it("matches a known RFC 7636 test vector", () => {
    // RFC 7636 Appendix B: verifier -> challenge.
    const verifier = "dBjftJeZ4CVP-mB92K27uhbUJU1p1r_wW1gFWFOEjXk";
    expect(pkceChallengeFor(verifier)).toBe("E9Melhoa2OwvFrEMTJguCHaoeK1t8URWbuGJSstw-cM");
  });

  it("verifyPkce accepts the matching verifier and rejects others", () => {
    const verifier = "a-high-entropy-verifier-string-1234567890";
    const challenge = pkceChallengeFor(verifier);
    expect(verifyPkce(verifier, challenge)).toBe(true);
    expect(verifyPkce("wrong-verifier", challenge)).toBe(false);
    expect(verifyPkce("", challenge)).toBe(false);
    expect(verifyPkce(verifier, "")).toBe(false);
  });

  it("sha256Base64Url is url-safe (no +/=)", () => {
    expect(sha256Base64Url("x")).not.toMatch(/[+/=]/);
  });
});

describe("createAuthCode", () => {
  it("persists only the HASH and returns the plaintext code, with the binding fields", async () => {
    const create = vi.fn().mockResolvedValue({});
    const prisma = { mcpAuthCode: { create } } as unknown as Parameters<typeof createAuthCode>[0];
    const nowMs = 1_000_000;

    const code = await createAuthCode(prisma, {
      clientId: "c", workspaceId: "ws", userId: "u",
      redirectUri: "https://a/cb", codeChallenge: "chal", scope: "mcp:bank.read",
      resource: "https://connai.dev/mcp", nowMs,
    });

    expect(typeof code).toBe("string");
    expect(code.length).toBeGreaterThan(20);
    const data = create.mock.calls[0]![0].data as Record<string, unknown>;
    // The plaintext code is NOT stored; only its hash.
    expect(data["codeHash"]).toBe(hashToken(code));
    expect(Object.values(data)).not.toContain(code);
    expect(data["codeChallenge"]).toBe("chal");
    expect(data["redirectUri"]).toBe("https://a/cb");
    expect(data["resource"]).toBe("https://connai.dev/mcp");
    expect((data["expiresAt"] as Date).getTime()).toBe(nowMs + AUTH_CODE_TTL_SEC * 1000);
  });
});
