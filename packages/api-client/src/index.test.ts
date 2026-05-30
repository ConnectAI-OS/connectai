import { describe, expect, it, vi } from "vitest";
import { mockWorkspaceSummary } from "@cobrain/fixtures";
import { createHttpApiClient, createMockApiClient } from "./index";

describe("api client", () => {
  it("mock adapter returns contract-backed fixtures", async () => {
    const client = createMockApiClient();
    await expect(client.getWorkspaceSummary()).resolves.toEqual(mockWorkspaceSummary);
  });

  it("HTTP adapter uses server-derived workspace scope and no request body", async () => {
    const fetcher = vi.fn(async () => {
      return {
        json: async () => ({ ok: true, data: mockWorkspaceSummary })
      } as Response;
    });

    const client = createHttpApiClient({
      baseUrl: "http://localhost:4000/v1",
      fetcher
    });

    await expect(client.getWorkspaceSummary()).resolves.toEqual(mockWorkspaceSummary);
    expect(fetcher).toHaveBeenCalledWith("http://localhost:4000/v1/workspace", {
      method: "GET",
      headers: {
        Accept: "application/json"
      }
    });
  });
});

