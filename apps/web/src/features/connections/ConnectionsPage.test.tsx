import { describe, it, expect, vi, beforeEach } from "vitest";
import { screen, fireEvent, waitFor, within } from "@testing-library/react";

const listConnections = vi.fn();
const connectGranola = vi.fn();
const disconnectConnection = vi.fn();

vi.mock("@/services/generated/api-client", () => ({
  listConnections: (...a: unknown[]) => listConnections(...a),
  connectGranola: (...a: unknown[]) => connectGranola(...a),
  disconnectConnection: (...a: unknown[]) => disconnectConnection(...a),
}));

import ConnectionsPage from "@/features/connections/ConnectionsPage";
import { renderWithProviders } from "@/test/render";

describe("ConnectionsPage", () => {
  beforeEach(() => {
    listConnections.mockReset();
    connectGranola.mockReset();
    disconnectConnection.mockReset();
    window.history.replaceState({}, "", "/connections");
    listConnections.mockResolvedValue({
      connections: [
        {
          provider: "GMAIL",
          status: "READY",
          lastSyncedAt: "2026-06-01T12:00:00.000Z",
          freshness: "fresh",
        },
      ],
    });
  });

  it("shows source-specific copy and connected-only date metadata", async () => {
    renderWithProviders(<ConnectionsPage />);

    expect(await screen.findByText("Gmail")).toBeInTheDocument();
    expect(screen.getByText("Finds customer email context and follow-ups.")).toBeInTheDocument();
    expect(screen.getByText("Reconnected Jun 1, 2026")).toBeInTheDocument();
    expect(screen.getByText("Data through Jun 1, 2026")).toBeInTheDocument();
    expect(screen.getByText("Reads docs, policies, and operating notes.")).toBeInTheDocument();
    expect(screen.getByTestId("sync-gmail")).toBeInTheDocument();
    expect(screen.queryByTestId("sync-granola")).not.toBeInTheDocument();
  });

  it("renders an honest 'degraded' state (synced but not searchable) and hides the misleading data-through date", async () => {
    // Fix 2: a READY connection that synced but whose data is not retrievable (every embed failed,
    // the gateway-credits incident) must NOT read as a green "Connected ... Data through <today>".
    listConnections.mockResolvedValue({
      connections: [
        {
          provider: "GMAIL",
          status: "READY",
          lastSyncedAt: "2026-06-01T12:00:00.000Z",
          freshness: "degraded",
        },
      ],
    });
    renderWithProviders(<ConnectionsPage />);

    expect(await screen.findByText("Gmail")).toBeInTheDocument();
    // The honest pill + sub replace "Connected / synced N min ago".
    expect(screen.getByText("Indexing")).toBeInTheDocument();
    expect(screen.getByText("synced, not searchable yet")).toBeInTheDocument();
    // The misleading "Data through <date>" is suppressed while nothing is searchable.
    expect(screen.queryByText(/Data through/)).not.toBeInTheDocument();
  });

  it("shows Granola and keeps later providers held out of the MVP", async () => {
    renderWithProviders(<ConnectionsPage />);

    expect(await screen.findByText("Gmail")).toBeInTheDocument();
    expect(screen.getByText("Intercom")).toBeInTheDocument();
    expect(screen.getByText("Granola")).toBeInTheDocument();
    expect(screen.queryByText("Zoom")).not.toBeInTheDocument();
    expect(screen.queryByText("QuickBooks Online")).not.toBeInTheDocument();
    expect(screen.getByTestId("connection-granola")).toBeInTheDocument();
    expect(screen.queryByTestId("connection-zoom")).not.toBeInTheDocument();
    expect(screen.queryByTestId("connection-quickbooks-online")).not.toBeInTheDocument();
  });

  it("opens a Granola API key modal with setup instructions and submits the pasted key", async () => {
    connectGranola.mockResolvedValue({
      provider: "GRANOLA",
      status: "READY",
      providerConnectionId: "pc-granola",
      brainConnectionId: "brain-granola",
    });
    renderWithProviders(<ConnectionsPage />);

    const granolaRow = await screen.findByTestId("connection-granola");
    fireEvent.click(within(granolaRow).getByRole("button", { name: "Connect" }));

    expect(screen.getByRole("dialog", { name: "Connect Granola" })).toBeInTheDocument();
    expect(screen.getByText("Open the Granola desktop app.")).toBeInTheDocument();
    expect(screen.getByText("Navigate to Settings -> Connectors -> API keys.")).toBeInTheDocument();
    expect(screen.getByText("Click Create new key.")).toBeInTheDocument();
    expect(screen.getByText("Choose the note access scopes the key should include.")).toBeInTheDocument();
    expect(screen.getByText("Click Generate API Key, then paste the grn_ key here.")).toBeInTheDocument();

    const modal = screen.getByRole("dialog", { name: "Connect Granola" });
    expect(within(modal).getByRole("button", { name: "Connect" })).toBeDisabled();

    fireEvent.change(screen.getByLabelText("Granola API key"), { target: { value: "  grn_test_key  " } });
    expect(within(modal).getByRole("button", { name: "Connect" })).toBeEnabled();
    fireEvent.click(within(modal).getByRole("button", { name: "Connect" }));

    await waitFor(() => expect(connectGranola).toHaveBeenCalledWith({ apiKey: "grn_test_key" }));
    expect(screen.queryByRole("dialog", { name: "Connect Granola" })).not.toBeInTheDocument();
    await waitFor(() => expect(listConnections).toHaveBeenCalledTimes(2));
  });

  it("refreshes connection health from the Sync now control", async () => {
    renderWithProviders(<ConnectionsPage />);

    const sync = await screen.findByTestId("sync-gmail");
    fireEvent.click(sync);

    await waitFor(() => expect(listConnections).toHaveBeenCalledTimes(2));
  });

  it("filters tools by search", async () => {
    renderWithProviders(<ConnectionsPage />);

    expect(await screen.findByText("Gmail")).toBeInTheDocument();
    fireEvent.change(screen.getByPlaceholderText("Search tools"), { target: { value: "notes" } });

    expect(screen.queryByText("Gmail")).not.toBeInTheDocument();
    expect(screen.getByText("Notion")).toBeInTheDocument();
    expect(screen.getByText("Reads docs, policies, and operating notes.")).toBeInTheDocument();
  });

  it("connects GitHub through the OAuth authorize route without showing an installation id prompt", async () => {
    renderWithProviders(<ConnectionsPage />);

    await screen.findByTestId("connection-github");
    expect(screen.queryByTestId("github-installation-input")).not.toBeInTheDocument();
    expect(screen.queryByRole("dialog", { name: "Connect GitHub" })).not.toBeInTheDocument();

    expect(screen.getByTestId("connect-github")).toHaveAttribute(
      "href",
      "http://localhost:4000/oauth/github/authorize?returnTo=%2Fconnections",
    );
  });

  it("shows Microsoft 365 as a connectable OAuth source", async () => {
    renderWithProviders(<ConnectionsPage />);

    expect(await screen.findByTestId("connection-microsoft-365")).toBeInTheDocument();
    expect(screen.getByText("Microsoft 365")).toBeInTheDocument();
    expect(screen.getByText("Reads Microsoft mail, calendar, documents, and Teams context.")).toBeInTheDocument();
    expect(screen.getByTestId("connect-microsoft-365")).toHaveAttribute(
      "href",
      "http://localhost:4000/oauth/microsoft-365/authorize?returnTo=%2Fconnections",
    );
  });

  it("shows the OAuth callback reason when Intercom fails after authorization", async () => {
    window.history.replaceState(
      {},
      "",
      "/connections?oauth=error&reason=OAUTH_PROFILE_FAILED&provider=intercom",
    );

    renderWithProviders(<ConnectionsPage />);

    expect(await screen.findByTestId("oauth-outcome")).toHaveTextContent(
      "Intercom authorization succeeded, but ConnectAI could not read the Intercom workspace profile.",
    );
    expect(window.location.search).toBe("");
  });
});
