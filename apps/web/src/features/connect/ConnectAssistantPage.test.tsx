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

const accessTokenGetCalls = () =>
  apiRequest.mock.calls.filter((c) => c[0] === "/access-tokens" && (c[1] as { method: string }).method === "GET").length;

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
    expect(screen.getByText("http://localhost:4000/mcp")).toBeInTheDocument();
    // Section 3 shows its OWN soft inline notice (role=status), never the raw status string.
    await waitFor(() =>
      expect(screen.getByText(/could not load connected agents/i)).toBeInTheDocument(),
    );
    expect(screen.queryByText(/request failed with status/i)).not.toBeInTheDocument();
    // No top-level alert banner blanking the page (Advanced collapsed => its alert unmounted).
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

  it("renders a connected agent and revokes it", async () => {
    apiRequest.mockImplementation(async (path: string, opts: { method: string }) => {
      if (path === "/access-tokens" && opts.method === "GET") return { tokens: [] };
      if (path === "/connected-agents" && opts.method === "GET")
        return { agents: [{ clientId: "c1", clientName: "Claude Desktop", revokedAt: null, lastUsedAt: null, readCount: 3 }] };
      if (path === "/connected-agents/c1/revoke") return {};
      return {};
    });
    renderWithProviders(<ConnectAssistantPage />);
    const row = await screen.findByText("Claude Desktop");
    expect(row).toBeInTheDocument();
    expect(screen.getByText(/3 reads/i)).toBeInTheDocument();
    await userEvent.click(screen.getByRole("button", { name: /^revoke$/i }));
    await waitFor(() => expect(apiRequest).toHaveBeenCalledWith("/connected-agents/c1/revoke", { method: "POST" }));
  });

  it("keeps the agent list visible and shows a soft notice when an agent revoke fails", async () => {
    apiRequest.mockImplementation(async (path: string, opts: { method: string }) => {
      if (path === "/access-tokens" && opts.method === "GET") return { tokens: [] };
      if (path === "/connected-agents" && opts.method === "GET")
        return { agents: [{ clientId: "c1", clientName: "Claude Desktop", revokedAt: null, lastUsedAt: null, readCount: 1 }] };
      if (path === "/connected-agents/c1/revoke") throw new Error("revoke kaboom");
      return {};
    });
    renderWithProviders(<ConnectAssistantPage />);
    await screen.findByText("Claude Desktop");
    await userEvent.click(screen.getByRole("button", { name: /^revoke$/i }));
    // Soft fixed notice (not the raw error), and the agent row must still be visible.
    await waitFor(() => expect(screen.getByText(/could not revoke that agent/i)).toBeInTheDocument());
    expect(screen.queryByText(/kaboom/i)).not.toBeInTheDocument();
    expect(screen.getByText("Claude Desktop")).toBeInTheDocument();
  });

  it("falls back to the clientId when an agent has no clientName", async () => {
    apiRequest.mockImplementation(async (path: string, opts: { method: string }) => {
      if (path === "/access-tokens" && opts.method === "GET") return { tokens: [] };
      if (path === "/connected-agents" && opts.method === "GET")
        return { agents: [{ clientId: "client-xyz", clientName: null, revokedAt: null, lastUsedAt: null, readCount: 0 }] };
      return {};
    });
    renderWithProviders(<ConnectAssistantPage />);
    expect(await screen.findByText("client-xyz")).toBeInTheDocument();
  });

  it("clears a revoke-failure notice after a successful focus refetch", async () => {
    apiRequest.mockImplementation(async (path: string, opts: { method: string }) => {
      if (path === "/access-tokens" && opts.method === "GET") return { tokens: [] };
      if (path === "/connected-agents" && opts.method === "GET")
        return { agents: [{ clientId: "c1", clientName: "Claude Desktop", revokedAt: null, lastUsedAt: null, readCount: 1 }] };
      if (path === "/connected-agents/c1/revoke") throw new Error("revoke kaboom");
      return {};
    });
    renderWithProviders(<ConnectAssistantPage />);
    await screen.findByText("Claude Desktop");
    await userEvent.click(screen.getByRole("button", { name: /^revoke$/i }));
    await waitFor(() => expect(screen.getByText(/could not revoke that agent/i)).toBeInTheDocument());
    // A successful focus-refetch is the canonical "fresh now" point and must clear the stale notice.
    fireEvent.focus(window);
    await waitFor(() => expect(screen.queryByText(/could not revoke that agent/i)).not.toBeInTheDocument());
  });

  it("marks a revoked agent and hides its Revoke control", async () => {
    apiRequest.mockImplementation(async (path: string, opts: { method: string }) => {
      if (path === "/access-tokens" && opts.method === "GET") return { tokens: [] };
      if (path === "/connected-agents" && opts.method === "GET")
        return { agents: [{ clientId: "c9", clientName: "Old Client", revokedAt: "2026-01-01T00:00:00Z", lastUsedAt: null, readCount: 0 }] };
      return {};
    });
    renderWithProviders(<ConnectAssistantPage />);
    const row = (await screen.findByText("Old Client")).closest("li");
    expect(row).toHaveTextContent(/revoked/i);
    expect(screen.queryByRole("button", { name: /^revoke$/i })).not.toBeInTheDocument();
  });

  it("composes a PAT row with a singular read count and a future expiry phrase", async () => {
    apiRequest.mockImplementation(async (path: string, opts: { method: string }) => {
      if (path === "/access-tokens" && opts.method === "GET")
        return { tokens: [{ id: "p7", label: "ci-token", lastUsedAt: null, revokedAt: null, expiresAt: "2999-01-01T00:00:00Z", readCount: 1 }] };
      if (path === "/connected-agents") return { agents: [] };
      return {};
    });
    renderWithProviders(<ConnectAssistantPage />);
    await openAdvanced();
    const row = (await screen.findByText("ci-token")).closest("li");
    expect(row).toHaveTextContent(/1 read,/);
    expect(row).toHaveTextContent(/expires/i);
  });

  it("renders OAuth client blocks tokenless; the --header snippet appears only after expanding Advanced", async () => {
    const { container } = renderWithProviders(<ConnectAssistantPage />);
    // Collapsed default: nothing on the page carries a static token.
    expect(container.textContent ?? "").not.toMatch(/bearer|--header|authorization/i);
    await openAdvanced();
    // The headless fallback (the one tokened place) is now revealed.
    expect(container.textContent ?? "").toMatch(/--header/);
    expect(container.textContent ?? "").toMatch(/Bearer <your token>/);
  });

  it("does not fetch access-tokens until the Advanced section is opened", async () => {
    renderWithProviders(<ConnectAssistantPage />);
    await waitFor(() => expect(apiRequest).toHaveBeenCalledWith("/connected-agents", { method: "GET" }));
    expect(accessTokenGetCalls()).toBe(0);
    await openAdvanced();
    await waitFor(() => expect(accessTokenGetCalls()).toBeGreaterThan(0));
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
        return { tokens: [{ id: "p1", label: "my-cli", lastUsedAt: null, revokedAt: null, expiresAt: null, readCount: 0 }] };
      if (path === "/connected-agents") return { agents: [] };
      if (path === "/access-tokens/p1/revoke") throw new Error("revoke boom");
      return {};
    });
    renderWithProviders(<ConnectAssistantPage />);
    await openAdvanced();
    expect(await screen.findByText("my-cli")).toBeInTheDocument();
    await userEvent.click(screen.getByRole("button", { name: /^revoke$/i }));
    await waitFor(() => expect(screen.getByRole("alert")).toHaveTextContent("revoke boom"));
  });
});
