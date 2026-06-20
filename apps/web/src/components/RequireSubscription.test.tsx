// RequireSubscription tests: the cloud entitlement guard.
//   - cloud + entitled        -> renders the gated child (the app).
//   - cloud + unentitled      -> redirects to /billing.
//   - cloud + status error    -> fails open (renders the child).
//   - self-host (local) mode  -> never gates (renders the child) and never even
//                                calls GET /billing/status.
// No em dashes (CLAUDE.md).

import { describe, it, expect, vi, beforeEach } from "vitest";
import { render, screen, waitFor } from "@testing-library/react";
import { ThemeProvider } from "@mui/material/styles";
import { MemoryRouter, Routes, Route } from "react-router-dom";

import theme from "@/theme";
import { RuntimeConfigValueProvider } from "@/context/RuntimeConfigContext";
import type { RuntimeConfig } from "@/services/generated/api-types";
import RequireSubscription from "@/components/RequireSubscription";

const getBillingStatus = vi.fn();
vi.mock("@/services/generated/api-client", () => ({
  getBillingStatus: (...args: unknown[]) => getBillingStatus(...args),
}));

function renderGuard(authMode: RuntimeConfig["authMode"]): void {
  const config: RuntimeConfig = {
    authMode,
    publicBaseUrl: "",
    inferenceMode: "hosted",
  };
  render(
    <ThemeProvider theme={theme}>
      <RuntimeConfigValueProvider config={config}>
        <MemoryRouter initialEntries={["/brain"]}>
          <Routes>
            <Route element={<RequireSubscription />}>
              <Route path="/brain" element={<div>APP CONTENT</div>} />
            </Route>
            <Route path="/billing" element={<div>BILLING PAGE</div>} />
          </Routes>
        </MemoryRouter>
      </RuntimeConfigValueProvider>
    </ThemeProvider>,
  );
}

beforeEach(() => {
  getBillingStatus.mockReset();
});

describe("RequireSubscription", () => {
  it("renders the app for an entitled cloud workspace", async () => {
    getBillingStatus.mockResolvedValue({
      status: "active",
      entitled: true,
      currentPeriodEnd: null,
      cancelAtPeriodEnd: false,
    });
    renderGuard("firebase");
    expect(await screen.findByText("APP CONTENT")).toBeInTheDocument();
    expect(screen.queryByText("BILLING PAGE")).not.toBeInTheDocument();
  });

  it("redirects an unentitled cloud workspace to /billing", async () => {
    getBillingStatus.mockResolvedValue({
      status: null,
      entitled: false,
      currentPeriodEnd: null,
      cancelAtPeriodEnd: false,
    });
    renderGuard("firebase");
    expect(await screen.findByText("BILLING PAGE")).toBeInTheDocument();
    expect(screen.queryByText("APP CONTENT")).not.toBeInTheDocument();
  });

  it("fails open (renders the app) when the status fetch errors", async () => {
    getBillingStatus.mockRejectedValue(new Error("network"));
    renderGuard("firebase");
    expect(await screen.findByText("APP CONTENT")).toBeInTheDocument();
    expect(screen.queryByText("BILLING PAGE")).not.toBeInTheDocument();
  });

  it("never gates in self-host (local) mode and never reads billing status", async () => {
    renderGuard("local");
    expect(await screen.findByText("APP CONTENT")).toBeInTheDocument();
    await waitFor(() => expect(getBillingStatus).not.toHaveBeenCalled());
  });
});
