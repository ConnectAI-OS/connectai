// resolveDevPrincipal: the M1 static dev-bearer -> workspace principal resolver.
// Verifies the fail-closed gating (non-prod only, exact token, configured
// workspace + an existing user) so the backdoor can never resolve in production.
// Env is set via vi.stubEnv so it is restored after each test (the suite shares one
// singleFork process; a leaked NODE_ENV would corrupt other files).

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { resolveDevPrincipal } from "../../src/routes/mcp/dev-principal.js";

const findFirst = vi.fn();
const prisma = { user: { findFirst } } as unknown as Parameters<typeof resolveDevPrincipal>[0];

const TOKEN = "dev-secret-token"; // 16 chars
const WS = "ws_dev_1";

beforeEach(() => {
  findFirst.mockReset();
  vi.stubEnv("NODE_ENV", "test");
  vi.stubEnv("MCP_DEV_TOKEN", TOKEN);
  vi.stubEnv("MCP_DEV_WORKSPACE_ID", WS);
});

afterEach(() => {
  vi.unstubAllEnvs();
});

describe("resolveDevPrincipal", () => {
  it("resolves the configured token to { userId, workspaceId } in a dev env", async () => {
    findFirst.mockResolvedValue({ id: "user_1" });
    const p = await resolveDevPrincipal(prisma, TOKEN);
    expect(p).toEqual({ userId: "user_1", workspaceId: WS, clientId: "dev-token" });
    expect(findFirst).toHaveBeenCalledWith(
      expect.objectContaining({ where: { workspaceId: WS } }),
    );
  });

  it("returns null for a wrong token of DIFFERENT length (length guard, no DB lookup)", async () => {
    const p = await resolveDevPrincipal(prisma, "not-the-token"); // 13 chars
    expect(p).toBeNull();
    expect(findFirst).not.toHaveBeenCalled();
  });

  it("returns null for a wrong token of the SAME length (exercises the constant-time compare)", async () => {
    // Same length as TOKEN (16) so the length guard passes and timingSafeEqual runs.
    const sameLenWrong = "Dev-Secret-Token"; // 16 chars, different bytes
    expect(sameLenWrong.length).toBe(TOKEN.length);
    const p = await resolveDevPrincipal(prisma, sameLenWrong);
    expect(p).toBeNull();
    expect(findFirst).not.toHaveBeenCalled();
  });

  it("returns null for a missing bearer", async () => {
    expect(await resolveDevPrincipal(prisma, undefined)).toBeNull();
    expect(findFirst).not.toHaveBeenCalled();
  });

  it("returns null in production even with the correct token (fail-closed)", async () => {
    vi.stubEnv("NODE_ENV", "production");
    const p = await resolveDevPrincipal(prisma, TOKEN);
    expect(p).toBeNull();
    expect(findFirst).not.toHaveBeenCalled();
  });

  it("returns null when NODE_ENV is unset (default-deny) even with the correct token", async () => {
    vi.stubEnv("NODE_ENV", undefined);
    const p = await resolveDevPrincipal(prisma, TOKEN);
    expect(p).toBeNull();
    expect(findFirst).not.toHaveBeenCalled();
  });

  it("returns null when MCP_DEV_TOKEN is unset", async () => {
    vi.stubEnv("MCP_DEV_TOKEN", undefined);
    expect(await resolveDevPrincipal(prisma, TOKEN)).toBeNull();
    expect(findFirst).not.toHaveBeenCalled();
  });

  it("returns null when MCP_DEV_WORKSPACE_ID is unset (even with a matching token)", async () => {
    vi.stubEnv("MCP_DEV_WORKSPACE_ID", undefined);
    expect(await resolveDevPrincipal(prisma, TOKEN)).toBeNull();
    expect(findFirst).not.toHaveBeenCalled();
  });

  it("returns null when the configured workspace has no user", async () => {
    findFirst.mockResolvedValue(null);
    expect(await resolveDevPrincipal(prisma, TOKEN)).toBeNull();
  });
});
