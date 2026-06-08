import { describe, it, expect, vi, beforeEach } from "vitest";
import { screen, fireEvent, waitFor } from "@testing-library/react";

const listConnections = vi.fn();
const connectGranola = vi.fn();
const connectGitHub = vi.fn();
const disconnectConnection = vi.fn();

vi.mock("@/services/generated/api-client", () => ({
  listConnections: (...a: unknown[]) => listConnections(...a),
  connectGranola: (...a: unknown[]) => connectGranola(...a),
  connectGitHub: (...a: unknown[]) => connectGitHub(...a),
  disconnectConnection: (...a: unknown[]) => disconnectConnection(...a),
}));

import ConnectionsPage from "@/features/connections/ConnectionsPage";
import { renderWithProviders } from "@/test/render";

describe("ConnectionsPage", () => {
  beforeEach(() => {
    listConnections.mockReset();
    connectGranola.mockReset();
    connectGitHub.mockReset();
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

  it("does not show providers held out of the MVP", async () => {
    renderWithProviders(<ConnectionsPage />);

    expect(await screen.findByText("Gmail")).toBeInTheDocument();
    expect(screen.getByText("Intercom")).toBeInTheDocument();
    expect(screen.queryByText("Granola")).not.toBeInTheDocument();
    expect(screen.queryByText("Zoom")).not.toBeInTheDocument();
    expect(screen.queryByText("QuickBooks Online")).not.toBeInTheDocument();
    expect(screen.queryByTestId("connection-granola")).not.toBeInTheDocument();
    expect(screen.queryByTestId("connection-zoom")).not.toBeInTheDocument();
    expect(screen.queryByTestId("connection-quickbooks-online")).not.toBeInTheDocument();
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

  it("opens GitHub installation instructions before accepting the installation id", async () => {
    connectGitHub.mockResolvedValue({ provider: "GITHUB", status: "READY" });
    renderWithProviders(<ConnectionsPage />);

    const githubRow = await screen.findByTestId("connection-github");
    expect(screen.queryByTestId("github-installation-input")).not.toBeInTheDocument();

    fireEvent.click(screen.getByTestId("connect-github-open"));

    expect(screen.getByRole("dialog", { name: "Connect GitHub" })).toBeInTheDocument();
    expect(screen.getByText("Open GitHub App installations in another tab.")).toBeInTheDocument();
    expect(githubRow).toHaveTextContent("GitHub");

    const submit = screen.getByTestId("connect-github");
    expect(submit).toBeDisabled();

    fireEvent.change(screen.getByTestId("github-installation-input"), { target: { value: "98765" } });
    expect(submit).toBeEnabled();

    fireEvent.click(submit);

    await waitFor(() => expect(connectGitHub).toHaveBeenCalledWith({ installationId: "98765" }));
    await waitFor(() => expect(listConnections).toHaveBeenCalledTimes(2));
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
