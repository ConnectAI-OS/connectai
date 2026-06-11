/**
 * ConnectionsPage tests (S8 verification, TASK-9; REQ-U3/E2/E3/W2, AC-3). Drives the
 * page with a mocked generated client + a stub UiApiClient (for ConnectionHealth):
 *   - lists connectors with their state (connected / needs-setup);
 *   - an OAuth connector's Add panel shows the EXACT redirect URL ${api}/oauth/<slug>/callback,
 *     copyable (REQ-E2);
 *   - a disconnect on a connected row calls the injected client (REQ-U3);
 *   - an ?oauth=state_mismatch return renders a redirect-mismatch cause naming the
 *     expected callback URL (REQ-W2).
 *
 * No em dashes (CLAUDE.md).
 */

import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";

import { UiApiClientProvider, type UiApiClient } from "@connectai/ui";

import ConnectionsPage from "@/features/connections/ConnectionsPage";
import { apiBaseUrl } from "@/services/api";

const listConnections = vi.fn();
const connectGranola = vi.fn();
const connectGitHub = vi.fn();
const connectDiscord = vi.fn();
vi.mock("@/services/generated/api-client", () => ({
  listConnections: (...a: unknown[]) => listConnections(...a),
  connectGranola: (...a: unknown[]) => connectGranola(...a),
  connectGitHub: (...a: unknown[]) => connectGitHub(...a),
  connectDiscord: (...a: unknown[]) => connectDiscord(...a),
}));

const disconnectConnection = vi.fn().mockResolvedValue({});
const stubClient: UiApiClient = {
  apiBaseUrl,
  disconnectConnection: (p) => disconnectConnection(p),
};

function renderPage() {
  return render(
    <UiApiClientProvider client={stubClient}>
      <ConnectionsPage />
    </UiApiClientProvider>,
  );
}

function connectionsPayload(over: Array<{ provider: string; status: string }> = []) {
  const base = [{ provider: "GMAIL", status: "READY", lastSyncedAt: null, freshness: "fresh" }];
  return { connections: [...base, ...over.map((o) => ({ ...o, lastSyncedAt: null, freshness: "fresh" }))] };
}

describe("ConnectionsPage", () => {
  beforeEach(() => {
    listConnections.mockReset().mockResolvedValue(connectionsPayload());
    disconnectConnection.mockClear();
    // jsdom has no real clipboard; stub it.
    Object.assign(navigator, { clipboard: { writeText: vi.fn().mockResolvedValue(undefined) } });
    window.history.replaceState({}, "", "/connections");
  });
  afterEach(() => {
    window.history.replaceState({}, "", "/connections");
  });

  it("lists connectors with their state (connected + needs-setup)", async () => {
    renderPage();
    // Gmail is READY -> connected.
    const gmail = await screen.findByTestId("connection-gmail");
    expect(within(gmail).getByTestId("connection-state-gmail")).toHaveTextContent("connected");
    // Slack is not in the payload -> needs-setup.
    const slack = screen.getByTestId("connection-slack");
    expect(within(slack).getByTestId("connection-state-slack")).toHaveTextContent("needs-setup");
  });

  it("shows the exact OAuth redirect URL to register, copyable (REQ-E2)", async () => {
    renderPage();
    const slack = await screen.findByTestId("connection-slack");
    await userEvent.click(within(slack).getByTestId("add-slack"));
    const url = await screen.findByTestId("redirect-url-slack");
    expect(url).toHaveTextContent(`${apiBaseUrl}/oauth/slack/callback`);
    await userEvent.click(screen.getByTestId("copy-redirect-slack"));
    expect((navigator.clipboard.writeText as ReturnType<typeof vi.fn>)).toHaveBeenCalledWith(
      `${apiBaseUrl}/oauth/slack/callback`,
    );
  });

  it("disconnects a connected row via the injected client (REQ-U3)", async () => {
    renderPage();
    const gmail = await screen.findByTestId("connection-gmail");
    await userEvent.click(within(gmail).getByTestId("disconnect-gmail"));
    await waitFor(() => expect(disconnectConnection).toHaveBeenCalledWith({ provider: "GMAIL" }));
  });

  it("renders a redirect-mismatch cause naming the expected URL on ?oauth=state_mismatch (REQ-W2)", async () => {
    window.history.replaceState({}, "", "/connections?oauth=state_mismatch&provider=slack");
    renderPage();
    const notice = await screen.findByTestId("oauth-outcome");
    expect(notice).toHaveTextContent(/redirect url mismatch/i);
    expect(notice).toHaveTextContent(`${apiBaseUrl}/oauth/slack/callback`);
  });
});
