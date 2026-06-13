/**
 * LicensePage tests (CON-34 PR2): the operator license surface. Mocks the license
 * service and asserts the four operator-visible behaviors:
 *   - ACTIVE renders the state with no banner,
 *   - GRACE/DEGRADED renders the prominent banner + the "new writes paused" hint,
 *   - a successful import calls the service and re-renders the new state,
 *   - a failed import (unverifiable token) surfaces the error, no crash.
 *
 * No em dashes (CLAUDE.md).
 */

import { describe, it, expect, vi, beforeEach } from "vitest";
import { render, screen, fireEvent, waitFor } from "@testing-library/react";
import { MemoryRouter } from "react-router-dom";

import LicensePage from "@/features/license/LicensePage";
import type { LicenseState } from "@/services/license";
import { ApiError } from "@/services/api";

const getLicenseState = vi.fn();
const importLicense = vi.fn();
vi.mock("@/services/license", async (orig) => {
  const actual = await orig<typeof import("@/services/license")>();
  return {
    ...actual,
    getLicenseState: (...a: unknown[]) => getLicenseState(...a),
    importLicense: (...a: unknown[]) => importLicense(...a),
  };
});

function makeState(over: Partial<LicenseState> = {}): LicenseState {
  return {
    present: true,
    armed: true,
    status: "active",
    writes: "allow",
    banner: null,
    graceDaysRemaining: 0,
    reason: "active",
    tier: "connected_selfhost",
    licenseId: "lic-1",
    issuedAt: "2026-01-01T00:00:00.000Z",
    notBefore: null,
    expiresAt: "2027-01-01T00:00:00.000Z",
    limits: { max_workspaces: 5, max_seats: 25, max_connectors: 10 },
    features: ["offline_license"],
    heartbeat: null,
    lastHeartbeatAt: null,
    importedAt: "2026-01-01T00:00:00.000Z",
    ...over,
  };
}

function renderPage() {
  return render(
    <MemoryRouter>
      <LicensePage />
    </MemoryRouter>,
  );
}

describe("LicensePage", () => {
  beforeEach(() => {
    getLicenseState.mockReset();
    importLicense.mockReset();
  });

  it("renders an ACTIVE license with no banner", async () => {
    getLicenseState.mockResolvedValue(makeState());
    renderPage();

    expect(await screen.findByTestId("license-state")).toBeInTheDocument();
    expect(screen.getByTestId("license-status-chip")).toHaveTextContent("Active");
    expect(screen.queryByTestId("license-banner")).not.toBeInTheDocument();
    // Limits are surfaced.
    expect(screen.getByText("Max connectors")).toBeInTheDocument();
  });

  it("renders the prominent banner + paused-writes hint when DEGRADED", async () => {
    getLicenseState.mockResolvedValue(
      makeState({
        status: "degraded",
        writes: "block",
        banner: "License lapsed. Your brain is read-only.",
      }),
    );
    renderPage();

    expect(await screen.findByTestId("license-banner")).toHaveTextContent("read-only");
    expect(screen.getByText("New writes paused")).toBeInTheDocument();
  });

  it("imports a pasted token and re-renders the new state", async () => {
    getLicenseState.mockResolvedValue(makeState({ status: "unlicensed", present: false, tier: null }));
    importLicense.mockResolvedValue(makeState({ status: "active" }));
    renderPage();

    const input = await screen.findByTestId("license-token-input");
    fireEvent.change(input, { target: { value: "v4.public.sometoken" } });
    fireEvent.click(screen.getByTestId("license-import-button"));

    await waitFor(() => expect(importLicense).toHaveBeenCalledWith("v4.public.sometoken"));
    expect(await screen.findByTestId("license-import-ok")).toBeInTheDocument();
    expect(screen.getByTestId("license-status-chip")).toHaveTextContent("Active");
  });

  it("surfaces a verify error from a bad token and does not crash", async () => {
    getLicenseState.mockResolvedValue(makeState({ status: "unlicensed", present: false }));
    importLicense.mockRejectedValue(
      new ApiError("This license token failed signature verification.", 400, "validation_failed"),
    );
    renderPage();

    const input = await screen.findByTestId("license-token-input");
    fireEvent.change(input, { target: { value: "v4.public.tampered" } });
    fireEvent.click(screen.getByTestId("license-import-button"));

    expect(await screen.findByTestId("license-import-error")).toHaveTextContent(
      "failed signature verification",
    );
  });
});
