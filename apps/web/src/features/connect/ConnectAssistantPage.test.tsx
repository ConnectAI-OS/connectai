// ConnectAssistantPage: shows the MCP URL, lists tokens/agents, and mints a PAT
// (shown once). apiRequest is mocked.

import { describe, it, expect, vi, beforeEach } from "vitest";
import { screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";

import ConnectAssistantPage from "@/features/connect/ConnectAssistantPage";
import { renderWithProviders } from "@/test/render";

const apiRequest = vi.fn();
vi.mock("@/services/api", () => ({
  apiBaseUrl: "http://localhost:4000",
  apiRequest: (...args: unknown[]) => apiRequest(...args),
}));

beforeEach(() => {
  apiRequest.mockReset();
  apiRequest.mockImplementation(async (path: string, opts: { method: string }) => {
    if (path === "/access-tokens" && opts.method === "GET") return { tokens: [] };
    if (path === "/connected-agents") return { agents: [] };
    if (path === "/access-tokens" && opts.method === "POST") return { id: "p1", label: "my-cli", token: "cmcp_secret123" };
    return {};
  });
});

describe("ConnectAssistantPage", () => {
  it("shows the canonical MCP URL", async () => {
    renderWithProviders(<ConnectAssistantPage />);
    await waitFor(() => expect(screen.getByText("http://localhost:4000/mcp")).toBeInTheDocument());
  });

  it("mints a PAT and shows the plaintext token once", async () => {
    renderWithProviders(<ConnectAssistantPage />);
    await waitFor(() => expect(apiRequest).toHaveBeenCalledWith("/access-tokens", { method: "GET" }));

    await userEvent.type(screen.getByLabelText("Token name"), "my-cli");
    await userEvent.click(screen.getByRole("button", { name: /create token/i }));

    await waitFor(() => expect(screen.getByTestId("minted-token")).toHaveTextContent("cmcp_secret123"));
    // The mint POST carried the label + the default 90-day expiry.
    expect(apiRequest).toHaveBeenCalledWith("/access-tokens", { method: "POST", body: { label: "my-cli", ttlDays: 90 } });
  });

  it("mints with the chosen expiry, sending null ttlDays for Never", async () => {
    renderWithProviders(<ConnectAssistantPage />);
    await waitFor(() => expect(apiRequest).toHaveBeenCalledWith("/access-tokens", { method: "GET" }));

    await userEvent.type(screen.getByLabelText("Token name"), "forever-cli");
    // MUI select: open the listbox and pick "Never".
    await userEvent.click(screen.getByLabelText("Expires"));
    await userEvent.click(await screen.findByRole("option", { name: "Never" }));
    await userEvent.click(screen.getByRole("button", { name: /create token/i }));

    await waitFor(() =>
      expect(apiRequest).toHaveBeenCalledWith("/access-tokens", { method: "POST", body: { label: "forever-cli", ttlDays: null } }),
    );
  });

  it("surfaces an error (does not fail silently) when revoking a token fails", async () => {
    // A token exists; its revoke POST rejects. The owner must see the failure,
    // not a silently-dead button (a security action that quietly no-ops is worse
    // than a visible error).
    apiRequest.mockImplementation(async (path: string, opts: { method: string }) => {
      if (path === "/access-tokens" && opts.method === "GET")
        return { tokens: [{ id: "p1", label: "my-cli", lastUsedAt: null, createdAt: "2026-06-06", revokedAt: null, expiresAt: null, readCount: 0 }] };
      if (path === "/connected-agents") return { agents: [] };
      if (path === "/access-tokens/p1/revoke") throw new Error("revoke boom");
      return {};
    });

    renderWithProviders(<ConnectAssistantPage />);
    await waitFor(() => expect(screen.getByText("my-cli")).toBeInTheDocument());

    await userEvent.click(screen.getByRole("button", { name: /revoke/i }));
    await waitFor(() => expect(screen.getByRole("alert")).toHaveTextContent("revoke boom"));
  });
});
