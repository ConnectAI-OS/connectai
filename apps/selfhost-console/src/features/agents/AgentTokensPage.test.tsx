/**
 * AgentTokensPage tests (S6 re-skin to "Connect an agent"). The page composes shared
 * @connectai/ui pieces (PageHeader-style header, CodeSnippet, AccessTokensPanel) with
 * a console-local client picker and a connected-agents list. The PAT mint/list/revoke
 * behavior is tested in @connectai/ui's AccessTokensPanel suite; here we assert the
 * page composition: the header, the derived MCP endpoint, the read-only tools note, the
 * client picker + per-client endpoint-only snippet, and the connected-agents list
 * (empty state + revoke wiring).
 *
 * No em dashes (CLAUDE.md).
 */

import { describe, it, expect, vi, beforeEach } from "vitest";
import { render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { MemoryRouter } from "react-router-dom";

import AgentTokensPage from "@/features/agents/AgentTokensPage";

// The shared AccessTokensPanel calls these through the injected consoleUiClient on mount.
const listAccessTokens = vi.fn();
vi.mock("@/services/access-tokens", () => ({
  listAccessTokens: (...a: unknown[]) => listAccessTokens(...a),
  createAccessToken: vi.fn(),
  revokeAccessToken: vi.fn(),
}));

// The ConnectedAgentsPanel calls these on mount and on revoke.
const listConnectedAgents = vi.fn();
const revokeConnectedAgent = vi.fn();
vi.mock("@/services/connected-agents", () => ({
  listConnectedAgents: (...a: unknown[]) => listConnectedAgents(...a),
  revokeConnectedAgent: (...a: unknown[]) => revokeConnectedAgent(...a),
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
    listConnectedAgents.mockReset().mockResolvedValue([]);
    revokeConnectedAgent.mockReset().mockResolvedValue(undefined);
    runtimeConfig.value = { authMode: "local", publicBaseUrl: "https://ops.acme.com", inferenceMode: "local" };
  });

  it("renders the 'Connect an agent' header and the shared access-tokens panel", async () => {
    renderPage();
    expect(screen.getByRole("heading", { name: "Connect an agent" })).toBeInTheDocument();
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

  it("describes the read-only tools and never asserts an `ask` tool", () => {
    renderPage();
    const note = screen.getByTestId("agent-tools-note");
    expect(note).toHaveTextContent(/read-only/i);
    expect(note).toHaveTextContent(/search/i);
    expect(note).toHaveTextContent(/read/i);
    // The inference-free MCP server has no `ask` tool; the note must not claim one.
    expect(note.textContent ?? "").not.toMatch(/\bask\b/i);
  });

  it("renders a client snippet that carries the endpoint and no secret", () => {
    renderPage();
    // Default selection (Cursor) shows a config snippet pointing at the endpoint URL only.
    const snippet = screen.getByTestId("client-snippet");
    expect(snippet).toHaveTextContent("https://ops.acme.com/mcp");
    // No PAT / bearer secret is ever embedded in the picker snippet.
    expect(snippet.textContent ?? "").not.toMatch(/cmcp_|Authorization|Bearer/);
    // The one-click install button is the disabled S8 seam.
    expect(screen.getByTestId("client-install-cursor")).toBeDisabled();
  });

  it("switches the snippet to the selected client (Claude Code command)", async () => {
    const user = userEvent.setup();
    renderPage();
    await user.click(screen.getByTestId("client-tab-claude-code"));
    const snippet = screen.getByTestId("client-snippet");
    expect(snippet).toHaveTextContent("claude mcp add --transport http connectai https://ops.acme.com/mcp");
    expect(screen.getByTestId("client-install-claude-code")).toBeDisabled();
  });

  it("shows the connected-agents empty state when none are connected", async () => {
    renderPage();
    expect(await screen.findByTestId("connected-agents-empty")).toBeInTheDocument();
    expect(listConnectedAgents).toHaveBeenCalled();
  });

  it("lists connected agents and revokes one", async () => {
    listConnectedAgents.mockResolvedValue([
      { clientId: "client-1", clientName: "Cursor", revokedAt: null, lastUsedAt: null, readCount: 3 },
    ]);
    const user = userEvent.setup();
    renderPage();

    expect(await screen.findByTestId("connected-agents-list")).toHaveTextContent("Cursor");
    await user.click(screen.getByTestId("revoke-agent-client-1"));
    await waitFor(() => expect(revokeConnectedAgent).toHaveBeenCalledWith("client-1"));
  });
});
