/**
 * AgentTokensPage tests (S11, TASK-2). Drives the Agents page with a mocked
 * access-tokens service + a mocked runtime config. Proves:
 *   - the page loads + renders existing tokens and the empty state;
 *   - minting calls createAccessToken and reveals the cmcp_ token exactly once
 *     (with a "won't be shown again" caveat), then refreshes the list;
 *   - revoking calls revokeAccessToken and refreshes;
 *   - a mint error surfaces as a toast (not a thrown render);
 *   - the MCP endpoint the agent points at is shown (derived from publicBaseUrl).
 *
 * No em dashes (CLAUDE.md).
 */

import { describe, it, expect, vi, beforeEach } from "vitest";
import { render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { MemoryRouter } from "react-router-dom";

import AgentTokensPage from "@/features/agents/AgentTokensPage";

const listAccessTokens = vi.fn();
const createAccessToken = vi.fn();
const revokeAccessToken = vi.fn();
vi.mock("@/services/access-tokens", () => ({
  listAccessTokens: (...a: unknown[]) => listAccessTokens(...a),
  createAccessToken: (...a: unknown[]) => createAccessToken(...a),
  revokeAccessToken: (...a: unknown[]) => revokeAccessToken(...a),
}));

const runtimeConfig = vi.hoisted(() => ({
  value: { authMode: "local", publicBaseUrl: "https://ops.acme.com", inferenceMode: "local" as string },
}));
vi.mock("@/context/RuntimeConfigContext", () => ({
  useRuntimeConfig: () => runtimeConfig.value,
}));

function tok(over: Partial<Record<string, unknown>> = {}) {
  return {
    id: "pat_1",
    label: "cto-agent",
    lastUsedAt: null,
    createdAt: "2026-06-11T00:00:00.000Z",
    revokedAt: null,
    expiresAt: null,
    readCount: 0,
    ...over,
  };
}

function renderPage() {
  return render(
    <MemoryRouter>
      <AgentTokensPage />
    </MemoryRouter>,
  );
}

describe("AgentTokensPage", () => {
  beforeEach(() => {
    listAccessTokens.mockReset();
    createAccessToken.mockReset();
    revokeAccessToken.mockReset();
    runtimeConfig.value = { authMode: "local", publicBaseUrl: "https://ops.acme.com", inferenceMode: "local" };
  });

  it("shows the MCP endpoint the agent connects to (derived from publicBaseUrl)", async () => {
    listAccessTokens.mockResolvedValue([]);
    renderPage();
    expect(await screen.findByTestId("mcp-endpoint")).toHaveTextContent("https://ops.acme.com/mcp");
  });

  it("renders the empty state when there are no tokens", async () => {
    listAccessTokens.mockResolvedValue([]);
    renderPage();
    expect(await screen.findByTestId("agents-empty")).toBeInTheDocument();
  });

  it("lists existing tokens", async () => {
    listAccessTokens.mockResolvedValue([tok(), tok({ id: "pat_2", label: "ci-bot" })]);
    renderPage();
    expect(await screen.findByText("cto-agent")).toBeInTheDocument();
    expect(screen.getByText("ci-bot")).toBeInTheDocument();
  });

  it("mints a token, reveals it once with a do-not-show-again caveat, and refreshes", async () => {
    listAccessTokens.mockResolvedValueOnce([]); // initial load
    createAccessToken.mockResolvedValue({ id: "pat_9", label: "cto-agent", token: "cmcp_supersecret" });
    listAccessTokens.mockResolvedValueOnce([tok({ id: "pat_9" })]); // reload after mint
    renderPage();
    await screen.findByTestId("agents-empty");

    await userEvent.type(screen.getByTestId("token-label-input"), "cto-agent");
    await userEvent.click(screen.getByTestId("token-create-submit"));

    // The minted token is revealed exactly once with the caveat.
    const minted = await screen.findByTestId("minted-token");
    expect(minted).toHaveTextContent("cmcp_supersecret");
    expect(screen.getByTestId("minted-caveat")).toHaveTextContent(/not be shown again/i);

    // Default ttl is 90 days; created with that and the typed label.
    expect(createAccessToken).toHaveBeenCalledWith({ label: "cto-agent", ttlDays: 90 });
    // The list refreshed (the new token now appears in the list region too).
    await waitFor(() => expect(listAccessTokens).toHaveBeenCalledTimes(2));
  });

  it("revokes a token and refreshes the list", async () => {
    listAccessTokens.mockResolvedValueOnce([tok()]); // initial
    revokeAccessToken.mockResolvedValue(true);
    listAccessTokens.mockResolvedValueOnce([tok({ revokedAt: "2026-06-11T01:00:00.000Z" })]); // after revoke
    renderPage();

    await userEvent.click(await screen.findByTestId("revoke-pat_1"));
    expect(revokeAccessToken).toHaveBeenCalledWith("pat_1");
    await waitFor(() => expect(listAccessTokens).toHaveBeenCalledTimes(2));
  });

  it("surfaces a mint failure as a toast (not a crash)", async () => {
    listAccessTokens.mockResolvedValue([]);
    createAccessToken.mockRejectedValue(new Error("Token limit reached"));
    renderPage();
    await screen.findByTestId("agents-empty");

    await userEvent.type(screen.getByTestId("token-label-input"), "x");
    await userEvent.click(screen.getByTestId("token-create-submit"));
    await waitFor(() =>
      expect(screen.getByTestId("agents-error-toast")).toHaveTextContent(/token limit reached/i),
    );
  });

  it("disables create until a label is entered", async () => {
    listAccessTokens.mockResolvedValue([]);
    renderPage();
    await screen.findByTestId("agents-empty");
    expect(screen.getByTestId("token-create-submit")).toBeDisabled();
    await userEvent.type(screen.getByTestId("token-label-input"), "a");
    expect(screen.getByTestId("token-create-submit")).toBeEnabled();
  });
});
