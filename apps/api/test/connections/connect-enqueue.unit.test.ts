import { beforeEach, describe, expect, it, vi } from "vitest";

const connectGranolaWithKey = vi.fn();
const connectGitHubInstallation = vi.fn();
const connectDiscordWithBotToken = vi.fn();
const enqueueColdStartSync = vi.fn();

vi.mock("../../src/application/services/connections/connect-granola.js", () => ({
  connectGranolaWithKey: (...args: unknown[]) => connectGranolaWithKey(...args),
}));

vi.mock("../../src/application/services/connections/connect-github.js", () => ({
  connectGitHubInstallation: (...args: unknown[]) => connectGitHubInstallation(...args),
}));

vi.mock("../../src/application/services/connections/connect-discord.js", () => ({
  connectDiscordWithBotToken: (...args: unknown[]) => connectDiscordWithBotToken(...args),
}));

vi.mock("../../src/application/services/connections/enqueue-cold-start-sync.js", () => ({
  enqueueColdStartSync: (...args: unknown[]) => enqueueColdStartSync(...args),
}));

import { createConnectionsController } from "../../src/controllers/connections.controller.js";

describe("connection connect handlers enqueue cold-start ingestion", () => {
  beforeEach(() => {
    connectGranolaWithKey.mockReset();
    connectGitHubInstallation.mockReset();
    connectDiscordWithBotToken.mockReset();
    enqueueColdStartSync.mockReset();
    enqueueColdStartSync.mockResolvedValue({ ok: true, data: { enqueued: true } });
  });

  it("enqueues COLD_START_RECENT after Granola connects", async () => {
    connectGranolaWithKey.mockResolvedValue({
      ok: true,
      data: {
        provider: "GRANOLA",
        status: "READY",
        providerConnectionId: "pc-granola",
        brainConnectionId: "brain-granola",
      },
    });
    const controller = createConnectionsController({} as never);

    const res = await controller.connectGranola({
      workspaceId: "wsp-1",
      body: { apiKey: "grn_test" },
    } as never);

    expect(res.ok).toBe(true);
    expect(enqueueColdStartSync).toHaveBeenCalledWith({
      workspaceId: "wsp-1",
      connectionId: "brain-granola",
      logger: undefined,
    });
  });

  it("does not fail the connect response if cold-start enqueue fails", async () => {
    connectGitHubInstallation.mockResolvedValue({
      ok: true,
      data: {
        provider: "GITHUB",
        status: "READY",
        providerConnectionId: "pc-github",
        brainConnectionId: "brain-github",
      },
    });
    enqueueColdStartSync.mockResolvedValue({
      ok: false,
      error: { code: "SYNC_ENQUEUE_FAILED", message: "pg-boss unavailable", statusHint: 503 },
    });
    const logger = { error: vi.fn() };
    const controller = createConnectionsController({} as never);

    const res = await controller.connectGitHub({
      workspaceId: "wsp-1",
      body: { installationId: "123" },
      logger,
    } as never);

    expect(res).toEqual({
      ok: true,
      data: {
        provider: "GITHUB",
        status: "READY",
        providerConnectionId: "pc-github",
        brainConnectionId: "brain-github",
      },
    });
    expect(logger.error).toHaveBeenCalledWith(
      expect.objectContaining({ connectionId: "brain-github" }),
      "connection cold-start enqueue failed",
    );
  });
});
