/**
 * AgentTokensPage tests (S14): the page is now a thin composition of shared
 * @connectai/ui pieces (PageHeader + CodeSnippet + AccessTokensPanel). The mint /
 * list / revoke behavior is tested in @connectai/ui's AccessTokensPanel suite; here we
 * only assert the page composition: the header, the derived MCP endpoint, and that the
 * shared panel is wired to the console client (it loads via the mocked service).
 *
 * No em dashes (CLAUDE.md).
 */

import { describe, it, expect, vi, beforeEach } from "vitest";
import { render, screen } from "@testing-library/react";
import { MemoryRouter } from "react-router-dom";

import AgentTokensPage from "@/features/agents/AgentTokensPage";

// The shared AccessTokensPanel calls these through the injected consoleUiClient on mount.
const listAccessTokens = vi.fn();
vi.mock("@/services/access-tokens", () => ({
  listAccessTokens: (...a: unknown[]) => listAccessTokens(...a),
  createAccessToken: vi.fn(),
  revokeAccessToken: vi.fn(),
}));

const runtimeConfig = vi.hoisted(() => ({
  value: { authMode: "local", publicBaseUrl: "https://ops.acme.com", inferenceMode: "local" as string },
}));
vi.mock("@/context/RuntimeConfigContext", () => ({
  useRuntimeConfig: () => runtimeConfig.value,
}));

function renderPage() {
  return render(
    <MemoryRouter>
      <AgentTokensPage />
    </MemoryRouter>,
  );
}

describe("AgentTokensPage (composition)", () => {
  beforeEach(() => {
    listAccessTokens.mockReset().mockResolvedValue([]);
    runtimeConfig.value = { authMode: "local", publicBaseUrl: "https://ops.acme.com", inferenceMode: "local" };
  });

  it("renders the Agents header and the shared access-tokens panel", async () => {
    renderPage();
    expect(screen.getByRole("heading", { name: "Agents" })).toBeInTheDocument();
    expect(screen.getByTestId("access-tokens-panel")).toBeInTheDocument();
    // The shared panel actually loaded via the wired console client (mocked service).
    expect(await screen.findByTestId("access-tokens-empty")).toBeInTheDocument();
  });

  it("shows the MCP endpoint derived from publicBaseUrl", () => {
    renderPage();
    expect(screen.getByTestId("mcp-endpoint")).toHaveTextContent("https://ops.acme.com/mcp");
  });

  it("strips a trailing slash on publicBaseUrl (no double slash before /mcp)", () => {
    runtimeConfig.value = { authMode: "local", publicBaseUrl: "https://ops.acme.com/", inferenceMode: "local" };
    renderPage();
    expect(screen.getByTestId("mcp-endpoint")).toHaveTextContent("https://ops.acme.com/mcp");
    expect(screen.getByTestId("mcp-endpoint").textContent).not.toMatch(/\/\/mcp/);
  });

  it("falls back to the API base URL when publicBaseUrl is empty", () => {
    runtimeConfig.value = { authMode: "local", publicBaseUrl: "", inferenceMode: "local" };
    renderPage();
    const ep = screen.getByTestId("mcp-endpoint");
    // No publicBaseUrl -> derives from apiBaseUrl; ends with a single /mcp, not the acme value.
    expect(ep).toHaveTextContent(/\/mcp$/);
    expect(ep).not.toHaveTextContent("ops.acme.com");
  });
});
