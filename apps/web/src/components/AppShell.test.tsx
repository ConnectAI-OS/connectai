// AppShell sidebar/topbar metrics:
//  - C1 nav counts: the feed badge is the open-insight count; the connections
//    badge counts only linked (non NOT_CONNECTED) sources; a zero count renders no
//    badge; counts refetch on navigation.
//  - B2 threads-scanned: the topbar total is the sum of per-connection
//    episodeCount, shown only when positive.
// No em dashes (CLAUDE.md).
import { describe, it, expect, vi, beforeEach } from "vitest";
import { screen, waitFor, render } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { MemoryRouter } from "react-router-dom";

import AppShell from "@/components/AppShell";
import type { FreshnessState } from "@/hooks/useFreshness";

const listInsights = vi.fn();
let freshness: FreshnessState;

vi.mock("@/services/generated/api-client", () => ({
  listInsights: (...a: unknown[]) => listInsights(...a),
}));
vi.mock("@/hooks/useFreshness", () => ({ useFreshness: () => freshness }));
vi.mock("@/context/AuthContext", () => ({
  useAuth: () => ({ user: { email: "owner@example.com" }, signOut: vi.fn() }),
}));
vi.mock("@/context/ThemeModeContext", () => ({
  useThemeMode: () => ({ mode: "light", toggleMode: vi.fn() }),
}));

function connection(status: string, episodeCount = 0, provider = "GMAIL") {
  return { status, provider, episodeCount } as FreshnessState["connections"][number];
}

function makeFreshness(connections: FreshnessState["connections"]): FreshnessState {
  return {
    connections,
    loading: false,
    error: null,
    reload: vi.fn(),
    anyStale: false,
    staleProviders: [],
    anyReady: connections.some((c) => c.status === "READY"),
  };
}

function renderShell() {
  return render(
    <MemoryRouter initialEntries={["/dashboard"]}>
      <AppShell />
    </MemoryRouter>,
  );
}

beforeEach(() => {
  listInsights.mockReset().mockResolvedValue({ insights: [] });
});

describe("AppShell nav counts (C1)", () => {
  it("shows the open-insight count and counts only linked connections", async () => {
    listInsights.mockResolvedValue({ insights: [{ id: "i1" }, { id: "i2" }, { id: "i3" }] });
    freshness = makeFreshness([
      connection("READY", 0, "GMAIL"),
      connection("ACTION_REQUIRED", 0, "GOOGLE_CALENDAR"),
      connection("NOT_CONNECTED", 0, "SLACK"),
    ]);
    renderShell();

    // Feed badge = open-insight count (3).
    await waitFor(() => expect(screen.getByTestId("nav-count-dashboard")).toHaveTextContent("3"));
    // Connections badge = linked (non NOT_CONNECTED) sources only (2 of 3).
    expect(screen.getByTestId("nav-count-connections")).toHaveTextContent("2");
  });

  it("renders no badge when a count is zero", async () => {
    listInsights.mockResolvedValue({ insights: [] });
    freshness = makeFreshness([connection("NOT_CONNECTED", 0, "GMAIL")]);
    renderShell();

    // Let the insights fetch settle, then assert both badges are absent (zero-suppressed).
    await waitFor(() => expect(listInsights).toHaveBeenCalled());
    expect(screen.queryByTestId("nav-count-dashboard")).toBeNull();
    expect(screen.queryByTestId("nav-count-connections")).toBeNull();
  });

  it("refetches the counts on navigation, but not redundantly on first mount", async () => {
    const user = userEvent.setup();
    listInsights.mockResolvedValue({ insights: [{ id: "i1" }] });
    freshness = makeFreshness([connection("READY", 0, "GMAIL")]);
    renderShell();

    // First mount fetches once via useAsync; the pathname effect is skipped (firstNav).
    await waitFor(() => expect(listInsights).toHaveBeenCalledTimes(1));
    expect(freshness.reload).not.toHaveBeenCalled();

    // Navigating to another surface refetches both counts so they stay live.
    await user.click(screen.getByRole("link", { name: /brain/i }));
    await waitFor(() => expect(listInsights).toHaveBeenCalledTimes(2));
    expect(freshness.reload).toHaveBeenCalledTimes(1);
  });
});

describe("AppShell threads-scanned total (B2)", () => {
  it("sums episodeCount across connections and renders the total", async () => {
    freshness = makeFreshness([
      connection("READY", 120, "GMAIL"),
      connection("READY", 85, "GOOGLE_CALENDAR"),
    ]);
    renderShell();
    // 120 + 85 = 205 scanned.
    await waitFor(() => expect(screen.getByTestId("topbar-threads-scanned")).toHaveTextContent("205 scanned"));
  });

  it("hides the threads-scanned chip when the total is zero", async () => {
    freshness = makeFreshness([connection("NOT_CONNECTED", 0, "GMAIL")]);
    renderShell();
    await waitFor(() => expect(listInsights).toHaveBeenCalled());
    expect(screen.queryByTestId("topbar-threads-scanned")).toBeNull();
  });
});
