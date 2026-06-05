import { describe, it, expect, vi, beforeEach } from "vitest";
import { screen, fireEvent, waitFor } from "@testing-library/react";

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

  it("shows source-specific copy, reconnection metadata, and a data range", async () => {
    renderWithProviders(<ConnectionsPage />);

    expect(await screen.findByText("Gmail")).toBeInTheDocument();
    expect(screen.getByText("Reads customer threads, founder replies, and follow-up context from email.")).toBeInTheDocument();
    expect(screen.getByText("Reconnected Jun 1, 2026")).toBeInTheDocument();
    expect(screen.getByText("Data range: earliest record pending to Jun 1, 2026")).toBeInTheDocument();
    expect(screen.getByText("Turns meeting notes into searchable decisions, objections, and next steps.")).toBeInTheDocument();
  });

  it("refreshes connection health from the Sync now control", async () => {
    renderWithProviders(<ConnectionsPage />);

    const sync = await screen.findByTestId("sync-gmail");
    fireEvent.click(sync);

    await waitFor(() => expect(listConnections).toHaveBeenCalledTimes(2));
  });
});
