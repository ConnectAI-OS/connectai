// Integration spec for the reframed /connect page. apiRequest is mocked.
import { describe, it, expect, vi, beforeEach } from "vitest";
import { screen, waitFor, fireEvent } from "@testing-library/react";
import userEvent from "@testing-library/user-event";

import ConnectAssistantPage from "@/features/connect/ConnectAssistantPage";
import { renderWithProviders } from "@/test/render";

const apiRequest = vi.fn();
vi.mock("@/services/api", () => ({
  apiBaseUrl: "http://localhost:4000",
  apiRequest: (...args: unknown[]) => apiRequest(...args),
}));

const okMock = () =>
  apiRequest.mockImplementation(async (path: string, opts: { method: string }) => {
    if (path === "/access-tokens" && opts.method === "GET") return { tokens: [] };
    if (path === "/connected-agents") return { agents: [] };
    if (path === "/access-tokens" && opts.method === "POST")
      return { id: "p1", label: "my-cli", token: "cmcp_secret123" };
    return {};
  });

// Expand the collapsed Advanced (PAT) section so its form is in the DOM.
async function openAdvanced() {
  await userEvent.click(screen.getByRole("button", { name: /advanced: connect a headless client/i }));
}

beforeEach(() => {
  apiRequest.mockReset();
  okMock();
});

describe("ConnectAssistantPage", () => {
  it("shows the canonical MCP URL and per-client setup blocks", async () => {
    renderWithProviders(<ConnectAssistantPage />);
    expect(screen.getByText("http://localhost:4000/mcp")).toBeInTheDocument();
    expect(screen.getByRole("heading", { name: /claude \(desktop or claude\.ai\)/i })).toBeInTheDocument();
    expect(screen.getByRole("heading", { name: /^cursor$/i })).toBeInTheDocument();
  });

  it("renders connect instructions with NO page-level banner when both status APIs fail", async () => {
    apiRequest.mockImplementation(async () => {
      throw new Error("Request failed with status 404.");
    });
    renderWithProviders(<ConnectAssistantPage />);
    // Static sections still present.
    expect(screen.getByText("http://localhost:4000/mcp")).toBeInTheDocument();
    // Section 3 shows its OWN inline notice (role=status), not a page-scoped error.
    await waitFor(() =>
      expect(screen.getByText(/could not load connected agents/i)).toBeInTheDocument(),
    );
    // No top-level alert banner blanking the page (Advanced is collapsed, so its
    // alert is not mounted either).
    expect(screen.queryByRole("alert")).not.toBeInTheDocument();
  });

  it("refetches connected agents when the window regains focus", async () => {
    renderWithProviders(<ConnectAssistantPage />);
    await waitFor(() => expect(apiRequest).toHaveBeenCalledWith("/connected-agents", { method: "GET" }));
    const before = apiRequest.mock.calls.filter((c) => c[0] === "/connected-agents").length;
    fireEvent.focus(window);
    await waitFor(() =>
      expect(apiRequest.mock.calls.filter((c) => c[0] === "/connected-agents").length).toBeGreaterThan(before),
    );
  });

  it("keeps the Advanced PAT section collapsed until expanded", async () => {
    renderWithProviders(<ConnectAssistantPage />);
    expect(screen.queryByLabelText("Token name")).not.toBeInTheDocument();
    await openAdvanced();
    expect(screen.getByLabelText("Token name")).toBeInTheDocument();
  });

  it("mints a PAT and shows the plaintext token once", async () => {
    renderWithProviders(<ConnectAssistantPage />);
    await openAdvanced();
    await userEvent.type(screen.getByLabelText("Token name"), "my-cli");
    await userEvent.click(screen.getByRole("button", { name: /create token/i }));
    await waitFor(() => expect(screen.getByTestId("minted-token")).toHaveTextContent("cmcp_secret123"));
    expect(apiRequest).toHaveBeenCalledWith("/access-tokens", { method: "POST", body: { label: "my-cli", ttlDays: 90 } });
  });

  it("mints with the chosen expiry, sending null ttlDays for Never", async () => {
    renderWithProviders(<ConnectAssistantPage />);
    await openAdvanced();
    await userEvent.type(screen.getByLabelText("Token name"), "forever-cli");
    await userEvent.click(screen.getByLabelText("Expires"));
    await userEvent.click(await screen.findByRole("option", { name: "Never" }));
    await userEvent.click(screen.getByRole("button", { name: /create token/i }));
    await waitFor(() =>
      expect(apiRequest).toHaveBeenCalledWith("/access-tokens", { method: "POST", body: { label: "forever-cli", ttlDays: null } }),
    );
  });

  it("surfaces an error (does not fail silently) when revoking a token fails", async () => {
    apiRequest.mockImplementation(async (path: string, opts: { method: string }) => {
      if (path === "/access-tokens" && opts.method === "GET")
        return { tokens: [{ id: "p1", label: "my-cli", lastUsedAt: null, createdAt: "2026-06-06", revokedAt: null, expiresAt: null, readCount: 0 }] };
      if (path === "/connected-agents") return { agents: [] };
      if (path === "/access-tokens/p1/revoke") throw new Error("revoke boom");
      return {};
    });
    renderWithProviders(<ConnectAssistantPage />);
    await openAdvanced();
    await waitFor(() => expect(screen.getByText("my-cli")).toBeInTheDocument());
    await userEvent.click(screen.getByRole("button", { name: /^revoke$/i }));
    await waitFor(() => expect(screen.getByRole("alert")).toHaveTextContent("revoke boom"));
  });
});
