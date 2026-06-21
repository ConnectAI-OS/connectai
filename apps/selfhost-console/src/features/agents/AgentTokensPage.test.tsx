/**
 * AgentTokensPage tests (S8 true one-click install). The page composes shared
 * @connectai/ui pieces (PageHeader-style header, CodeSnippet, CopyButton,
 * AccessTokensPanel) with the SHARED client registry (buildClientConfigs) and a
 * connected-agents list. The PAT mint/list/revoke behavior is tested in @connectai/ui's
 * AccessTokensPanel suite; here we assert the page composition and the now-REAL one-click
 * install dispatched by each client's installMethod:
 *
 *   - deeplink client (Cursor): the install control is an enabled anchor whose href is
 *     the client deep-link carrying the mcp URL and NO secret.
 *   - command client (Claude Code): the one-click copies the `claude mcp add` command
 *     (tokenless), shown in the snippet.
 *   - config client (Claude Desktop): a copyable config snippet + steps.
 *
 * Plus the header, the derived MCP endpoint, the read-only tools note (no `ask`), the
 * connected-agents list (empty + revoke), and the PAT panel as the labeled fallback.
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

  it("frames the PAT panel as the labeled headless fallback (the only long-lived secret)", () => {
    renderPage();
    // The fallback copy makes clear this is the only place a long-lived secret appears.
    expect(screen.getByText(/long-lived secret appears/i)).toBeInTheDocument();
    expect(screen.getByTestId("access-tokens-panel")).toBeInTheDocument();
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

  it("renders an enabled deep-link install for a deeplink client (Cursor), tokenless", async () => {
    const user = userEvent.setup();
    renderPage();
    // Select the Cursor tab (a deeplink client).
    await user.click(screen.getByTestId("client-tab-cursor"));

    // The install control is now a REAL, enabled anchor (not the old disabled seam).
    const install = screen.getByTestId("client-install-cursor");
    expect(install).not.toBeDisabled();
    expect(install.tagName).toBe("A");

    // Its href is the client deep-link carrying the mcp URL and NO secret.
    const href = install.getAttribute("href") ?? "";
    expect(href).toMatch(/^cursor:\/\//);
    // The mcp URL is carried (base64url-encoded in the deeplink config), and no secret leaks.
    expect(href).not.toMatch(/cmcp_|Authorization|Bearer|token/i);

    // The copyable config snippet alongside is also tokenless and points at the endpoint.
    const snippet = screen.getByTestId("client-snippet");
    expect(snippet).toHaveTextContent("https://ops.acme.com/mcp");
    expect(snippet.textContent ?? "").not.toMatch(/cmcp_|Authorization|Bearer/);
  });

  it("one-click copies the `claude mcp add` command for the command client (Claude Code), tokenless", async () => {
    // userEvent.setup() installs its own navigator.clipboard stub, so override it AFTER
    // setup with our spy (CopyButton reads navigator.clipboard at click time). Use
    // defineProperty (configurable) since navigator.clipboard is a read-only accessor that
    // Object.assign cannot replace.
    const user = userEvent.setup();
    const writeText = vi.fn().mockResolvedValue(undefined);
    Object.defineProperty(navigator, "clipboard", { configurable: true, value: { writeText } });

    renderPage();
    await user.click(screen.getByTestId("client-tab-claude-code"));

    // The command line is shown and carries the endpoint with no secret.
    const snippet = screen.getByTestId("client-snippet");
    expect(snippet).toHaveTextContent("claude mcp add --transport http connectai https://ops.acme.com/mcp");
    expect(snippet.textContent ?? "").not.toMatch(/cmcp_|Authorization|Bearer/);

    // The one-click install control is the copy affordance (enabled), and copies the command.
    const install = screen.getByTestId("client-install-claude-code");
    expect(install).not.toBeDisabled();
    await user.click(install);
    await waitFor(() =>
      expect(writeText).toHaveBeenCalledWith(
        "claude mcp add --transport http connectai https://ops.acme.com/mcp",
      ),
    );
    expect(writeText).not.toHaveBeenCalledWith(expect.stringMatching(/cmcp_|Bearer/));
  });

  it("shows a copyable config snippet + steps for a config client (Claude Desktop), tokenless", async () => {
    const user = userEvent.setup();
    renderPage();
    await user.click(screen.getByTestId("client-tab-claude"));

    // Config clients render their setup steps and a tokenless endpoint-only snippet/instructions.
    expect(screen.getByTestId("client-install-steps")).toBeInTheDocument();
    const note = screen.getByTestId("client-install-note");
    expect(note.textContent ?? "").not.toMatch(/cmcp_|Authorization|Bearer/);
    // No disabled install seam remains anywhere on the page.
    expect(screen.queryByRole("button", { name: /Install in .* is coming/i })).not.toBeInTheDocument();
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
