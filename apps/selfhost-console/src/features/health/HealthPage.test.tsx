/**
 * HealthPage tests (S8 verification, TASK-10; REQ-U2/S2/W3, AC-4). Drives the page
 * with a mocked generated client:
 *   - renders all five component rows;
 *   - the THREE states ok / degraded / down each render with a text label + glyph;
 *   - a killed dependency (down) shows the named cause (AC-4);
 *   - the overall banner reflects the worst component;
 *   - Refresh refetches;
 *   - a transport failure shows a plain-language retry, not a stack trace.
 *
 * No em dashes (CLAUDE.md).
 */

import { describe, it, expect, vi, beforeEach } from "vitest";
import { render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";

import HealthPage from "@/features/health/HealthPage";
import { ApiError } from "@/services/api";

const getComponentHealth = vi.fn();
vi.mock("@/services/generated/api-client", () => ({
  getComponentHealth: (...a: unknown[]) => getComponentHealth(...a),
}));

function report(over: Partial<Record<string, unknown>> = {}) {
  return {
    status: "down",
    checkedAt: "2026-06-10T12:00:00.000Z",
    components: [
      { component: "database", status: "down", detail: "database unreachable: connection refused", latencyMs: 12 },
      { component: "migrations", status: "ok", detail: "migrations up to date", latencyMs: 3 },
      { component: "vault", status: "ok", detail: "vault reachable", latencyMs: 5 },
      { component: "inference", status: "ok", detail: "local inference responding at http://localhost:11434", latencyMs: 8 },
      { component: "connectors", status: "degraded", detail: "1/2 connectors ready; 1 pending", latencyMs: 4 },
    ],
    ...over,
  };
}

describe("HealthPage", () => {
  beforeEach(() => {
    getComponentHealth.mockReset();
  });

  it("renders all five component rows with the three states and named causes (AC-4)", async () => {
    getComponentHealth.mockResolvedValue(report());
    render(<HealthPage />);

    for (const c of ["database", "migrations", "vault", "inference", "connectors"]) {
      expect(await screen.findByTestId(`health-row-${c}`)).toBeInTheDocument();
    }

    // The killed database renders down with the named cause.
    const dbRow = screen.getByTestId("health-row-database");
    expect(within(dbRow).getByTestId("status-badge-down")).toHaveTextContent("Down");
    expect(screen.getByTestId("health-cause-database")).toHaveTextContent("connection refused");

    // An ok and a degraded row each render their distinct, text-labelled state.
    expect(within(screen.getByTestId("health-row-vault")).getByTestId("status-badge-ok")).toHaveTextContent("OK");
    expect(within(screen.getByTestId("health-row-connectors")).getByTestId("status-badge-degraded")).toHaveTextContent("Degraded");

    // The overall banner reflects the worst component (down).
    const overall = screen.getByTestId("health-overall");
    expect(within(overall).getByTestId("status-badge-down")).toBeInTheDocument();
    expect(overall).toHaveTextContent(/Down/i);
  });

  it("refetches on Refresh", async () => {
    getComponentHealth.mockResolvedValue(report({ status: "ok" }));
    render(<HealthPage />);
    await screen.findByTestId("health-table");
    const callsAfterLoad = getComponentHealth.mock.calls.length;
    await userEvent.click(screen.getByTestId("health-refresh"));
    await waitFor(() => expect(getComponentHealth.mock.calls.length).toBeGreaterThan(callsAfterLoad));
  });

  it("shows a plain-language retry on a transport failure, not a stack trace", async () => {
    getComponentHealth.mockRejectedValue(new ApiError("Network down", 503, "unavailable"));
    render(<HealthPage />);
    expect(await screen.findByRole("alert")).toHaveTextContent("Network down");
    expect(screen.getByTestId("health-retry")).toBeInTheDocument();
  });
});
