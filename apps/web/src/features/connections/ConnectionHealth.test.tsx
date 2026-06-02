// ConnectionHealth component tests (M5b acceptance): the three status states
// (READY / pending / ACTION_REQUIRED) render the right pill, and the
// stale-never-current rule holds (an ACTION_REQUIRED source shows Reconnect and
// suppresses the lastSyncedAt stamp). No em dashes (CLAUDE.md).
import { describe, it, expect, vi, beforeEach } from "vitest";
import { screen, fireEvent } from "@testing-library/react";

import ConnectionHealth from "@/features/connections/ConnectionHealth";
import type { Connections } from "@/services/generated/api-types";
import { renderWithProviders } from "@/test/render";

type Row = Connections["connections"][number];

function row(over: Partial<Row>): Row {
  return {
    provider: "GMAIL",
    status: "READY",
    lastSyncedAt: "2026-06-01T12:00:00.000Z",
    freshness: "fresh",
    ...over,
  };
}

describe("ConnectionHealth", () => {
  beforeEach(() => {
    // jsdom does not implement navigation; stub assign so Reconnect is assertable.
    Object.defineProperty(window, "location", {
      configurable: true,
      value: { ...window.location, assign: vi.fn() },
    });
  });

  it("READY renders a Connected pill WITH a lastSyncedAt stamp and no Reconnect", () => {
    renderWithProviders(<ConnectionHealth row={row({ status: "READY", freshness: "fresh" })} />);
    expect(screen.getByTestId("health-pill-gmail")).toHaveTextContent("Connected");
    expect(screen.getByTestId("health-synced-gmail")).toHaveTextContent(/as of last sync/);
    expect(screen.queryByTestId("reconnect-gmail")).not.toBeInTheDocument();
  });

  it("PENDING (connecting) renders the Connecting pill, no sync stamp", () => {
    renderWithProviders(<ConnectionHealth row={row({ status: "PENDING", freshness: "pending", lastSyncedAt: null })} />);
    expect(screen.getByTestId("health-pill-gmail")).toHaveTextContent("Connecting");
    expect(screen.queryByTestId("health-synced-gmail")).not.toBeInTheDocument();
  });

  it("ACTION_REQUIRED renders Needs reconnect + a Reconnect button, and SUPPRESSES the sync stamp (stale-never-current)", () => {
    renderWithProviders(
      <ConnectionHealth
        row={row({ status: "ACTION_REQUIRED", freshness: "stale", lastSyncedAt: "2026-06-01T12:00:00.000Z" })}
      />,
    );
    expect(screen.getByTestId("health-pill-gmail")).toHaveTextContent("Needs reconnect");
    // Stale-never-current: even with a lastSyncedAt present, the stamp is hidden so
    // a stale sync time cannot read as fresh (REQ-S2).
    expect(screen.queryByTestId("health-synced-gmail")).not.toBeInTheDocument();
    const reconnect = screen.getByTestId("reconnect-gmail");
    expect(reconnect).toBeInTheDocument();

    fireEvent.click(reconnect);
    expect(window.location.assign).toHaveBeenCalledWith(
      expect.stringContaining("/oauth/gmail/authorize?returnTo="),
    );
  });
});
