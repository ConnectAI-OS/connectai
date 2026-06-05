// B2: a READY source with episodes shows "N threads scanned" in its sub-line;
// the suffix is absent when the count is zero or the source is not READY.
// No em dashes (CLAUDE.md).
import { describe, it, expect, vi, beforeEach } from "vitest";
import { screen, waitFor, within } from "@testing-library/react";

import ConnectionsPage from "@/features/connections/ConnectionsPage";
import { renderWithProviders } from "@/test/render";
import type { Connections } from "@/services/generated/api-types";

const listConnections = vi.fn();
vi.mock("@/services/generated/api-client", () => ({
  listConnections: (...a: unknown[]) => listConnections(...a),
  connectGranola: vi.fn(),
  disconnectConnection: vi.fn(),
}));

type Row = Connections["connections"][number];
function row(overrides: Partial<Row>): Row {
  return {
    provider: "GMAIL",
    status: "READY",
    lastSyncedAt: "2026-06-01T12:00:00.000Z",
    freshness: "fresh",
    episodeCount: 0,
    ...overrides,
  } as Row;
}

beforeEach(() => {
  listConnections.mockReset();
});

describe("ConnectionsPage threads-scanned sub-line (B2)", () => {
  it("shows 'N threads scanned' for a READY source with episodes", async () => {
    listConnections.mockResolvedValue({ connections: [row({ provider: "GMAIL", episodeCount: 1234 })] });
    renderWithProviders(<ConnectionsPage />);
    const card = await screen.findByTestId("connection-gmail");
    await waitFor(() => expect(within(card).getByText(/1,234 threads scanned/)).toBeInTheDocument());
  });

  it("omits the suffix when the READY source has zero episodes", async () => {
    listConnections.mockResolvedValue({ connections: [row({ provider: "GMAIL", episodeCount: 0 })] });
    renderWithProviders(<ConnectionsPage />);
    const card = await screen.findByTestId("connection-gmail");
    await waitFor(() => expect(within(card).queryByText(/threads scanned/)).toBeNull());
  });

  it("omits the suffix for a non-READY source even with a stale count", async () => {
    listConnections.mockResolvedValue({
      connections: [row({ provider: "GMAIL", status: "ACTION_REQUIRED", episodeCount: 50 })],
    });
    renderWithProviders(<ConnectionsPage />);
    const card = await screen.findByTestId("connection-gmail");
    await waitFor(() => expect(within(card).queryByText(/threads scanned/)).toBeNull());
  });
});
