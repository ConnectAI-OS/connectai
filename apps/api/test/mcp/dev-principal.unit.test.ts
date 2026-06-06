// resolveDevPrincipal: the M1 static dev-bearer -> workspace principal resolver.
// Verifies the fail-closed gating (non-prod only, exact token, configured
// workspace + an existing user) so the backdoor can never resolve in production.

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { resolveDevPrincipal } from "../../src/routes/mcp/dev-principal.js";

const findFirst = vi.fn();
const prisma = { user: { findFirst } } as unknown as Parameters<typeof resolveDevPrincipal>[0];

const TOKEN = "dev-secret-token";
const WS = "ws_dev_1";

beforeEach(() => {
  findFirst.mockReset();
  process.env["NODE_ENV"] = "test";
  process.env["MCP_DEV_TOKEN"] = TOKEN;
  process.env["MCP_DEV_WORKSPACE_ID"] = WS;
});

afterEach(() => {
  delete process.env["MCP_DEV_TOKEN"];
  delete process.env["MCP_DEV_WORKSPACE_ID"];
  process.env["NODE_ENV"] = "test";
});

describe("resolveDevPrincipal", () => {
  it("resolves the configured token to { userId, workspaceId } in a dev env", async () => {
    findFirst.mockResolvedValue({ id: "user_1" });
    const p = await resolveDevPrincipal(prisma, TOKEN);
    expect(p).toEqual({ userId: "user_1", workspaceId: WS });
    expect(findFirst).toHaveBeenCalledWith(
      expect.objectContaining({ where: { workspaceId: WS } }),
    );
  });

  it("returns null for a wrong token (no DB lookup)", async () => {
    const p = await resolveDevPrincipal(prisma, "not-the-token");
    expect(p).toBeNull();
    expect(findFirst).not.toHaveBeenCalled();
  });

  it("returns null for a missing bearer", async () => {
    expect(await resolveDevPrincipal(prisma, undefined)).toBeNull();
    expect(findFirst).not.toHaveBeenCalled();
  });

  it("returns null in production even with the correct token (fail-closed)", async () => {
    process.env["NODE_ENV"] = "production";
    const p = await resolveDevPrincipal(prisma, TOKEN);
    expect(p).toBeNull();
    expect(findFirst).not.toHaveBeenCalled();
  });

  it("returns null when MCP_DEV_TOKEN is unset", async () => {
    delete process.env["MCP_DEV_TOKEN"];
    expect(await resolveDevPrincipal(prisma, TOKEN)).toBeNull();
    expect(findFirst).not.toHaveBeenCalled();
  });

  it("returns null when MCP_DEV_WORKSPACE_ID is unset (even with a matching token)", async () => {
    delete process.env["MCP_DEV_WORKSPACE_ID"];
    expect(await resolveDevPrincipal(prisma, TOKEN)).toBeNull();
    expect(findFirst).not.toHaveBeenCalled();
  });

  it("returns null when the configured workspace has no user", async () => {
    findFirst.mockResolvedValue(null);
    expect(await resolveDevPrincipal(prisma, TOKEN)).toBeNull();
  });

  it("returns null for a token of a different length (constant-time guard does not throw)", async () => {
    expect(await resolveDevPrincipal(prisma, `${TOKEN}-longer`)).toBeNull();
    expect(findFirst).not.toHaveBeenCalled();
  });
});
