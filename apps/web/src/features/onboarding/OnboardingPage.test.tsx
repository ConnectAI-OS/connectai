// D3: the onboarding hard-reload hardening. The listConnections fetch is gated on
// an authenticated Firebase status (no token-less 401 bounce); a loading status
// holds a deterministic loading screen; an unauthenticated status routes to
// /login. No em dashes (CLAUDE.md).
import { describe, it, expect, vi, beforeEach } from "vitest";
import { screen, waitFor } from "@testing-library/react";

import OnboardingPage from "@/features/onboarding/OnboardingPage";
import { renderWithProviders } from "@/test/render";

const listConnections = vi.fn();
const navigate = vi.fn();
let authStatus: "loading" | "authenticated" | "unauthenticated";

vi.mock("@/services/generated/api-client", () => ({
  listConnections: (...a: unknown[]) => listConnections(...a),
}));
vi.mock("@/context/AuthContext", () => ({
  useAuth: () => ({ status: authStatus }),
}));
vi.mock("react-router-dom", async (orig) => ({
  ...(await orig<typeof import("react-router-dom")>()),
  useNavigate: () => navigate,
}));

beforeEach(() => {
  listConnections.mockReset().mockResolvedValue({ connections: [] });
  navigate.mockReset();
});

describe("OnboardingPage (D3 hard-reload hardening)", () => {
  it("holds the loading screen while the session restores (status loading)", async () => {
    authStatus = "loading";
    renderWithProviders(<OnboardingPage />);
    expect(await screen.findByTestId("onboarding-loading")).toBeInTheDocument();
    // The token-less fetch is NOT made while auth is still loading.
    expect(listConnections).not.toHaveBeenCalled();
  });

  it("routes to /login when the session settles unauthenticated", async () => {
    authStatus = "unauthenticated";
    renderWithProviders(<OnboardingPage />);
    await waitFor(() => expect(navigate).toHaveBeenCalledWith("/login", { replace: true }));
    expect(listConnections).not.toHaveBeenCalled();
  });

  it("fetches connections and renders the connect rows once authenticated", async () => {
    authStatus = "authenticated";
    listConnections.mockResolvedValue({
      connections: [{ provider: "GMAIL", status: "READY" }],
    });
    renderWithProviders(<OnboardingPage />);
    await waitFor(() => expect(screen.getByTestId("onboarding-screen")).toBeInTheDocument());
    expect(listConnections).toHaveBeenCalledTimes(1);
    // The READY gmail source renders its connected state.
    const gmail = screen.getByTestId("onboarding-gmail");
    expect(gmail).toHaveTextContent(/connected/i);
  });

  it("degrades to the connect rows (not a hang) when the connections fetch fails", async () => {
    // The `&& !error` term in the loading gate: an authenticated fetch that rejects
    // must fall through to the (all-unconnected) rows rather than hold loading.
    authStatus = "authenticated";
    listConnections.mockRejectedValue(new Error("network down"));
    renderWithProviders(<OnboardingPage />);
    await waitFor(() => expect(screen.getByTestId("onboarding-screen")).toBeInTheDocument());
    expect(screen.queryByTestId("onboarding-loading")).toBeNull();
  });
});
