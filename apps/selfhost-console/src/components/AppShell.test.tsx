/**
 * AppShell + nav tests:
 *   - the shell renders every operator nav link (Health / Connections / Ask /
 *     Agents / License / Settings) plus the external Docs link.
 *   - the nav carries NO marketing / billing / pricing / signup entries (REQ-U5).
 *   - Sign out triggers signOut + navigation to /login.
 *   - the theme toggle flips document.documentElement.dataset.theme.
 *
 * The pre-auth setup wizard is a separate flow, so there is intentionally no
 * "Setup" nav item.
 *
 * No em dashes (CLAUDE.md).
 */
import { afterEach, describe, it, expect, vi } from "vitest";
import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { MemoryRouter } from "react-router-dom";

import AppShell from "@/components/AppShell";
import { ThemeModeProvider } from "@/context/ThemeModeContext";

const signOut = vi.fn().mockResolvedValue(undefined);
const navigate = vi.fn();

vi.mock("@/context/AuthContext", () => ({
  useAuth: () => ({
    status: "authenticated",
    user: { email: "admin@example.com" },
    signIn: vi.fn(),
    signOut,
    getIdToken: vi.fn(),
  }),
}));

vi.mock("react-router-dom", async () => {
  const actual = await vi.importActual<typeof import("react-router-dom")>("react-router-dom");
  return { ...actual, useNavigate: () => navigate };
});

function renderShell() {
  return render(
    <ThemeModeProvider>
      <MemoryRouter>
        <AppShell />
      </MemoryRouter>
    </ThemeModeProvider>,
  );
}

describe("AppShell nav", () => {
  afterEach(() => {
    vi.clearAllMocks();
    delete document.documentElement.dataset.theme;
    try {
      window.localStorage?.clear();
    } catch {
      // jsdom can run with an opaque origin where localStorage is unavailable; the
      // ThemeModeProvider tolerates that, so the test does too.
    }
  });

  it("renders the operator section headings and links", () => {
    renderShell();

    expect(screen.getByText("Operate")).toBeInTheDocument();
    expect(screen.getByText("Admin")).toBeInTheDocument();
    for (const label of ["Health", "Connections", "Ask", "Agents", "License", "Settings"]) {
      expect(screen.getByRole("link", { name: label })).toBeInTheDocument();
    }
    // The signed-in operator email + sign-out are present.
    expect(screen.getByText("admin@example.com")).toBeInTheDocument();
    expect(screen.getByRole("button", { name: /sign out/i })).toBeInTheDocument();
  });

  it("has NO 'Setup' nav item (the wizard is a separate pre-auth flow)", () => {
    renderShell();
    expect(screen.queryByRole("link", { name: "Setup" })).not.toBeInTheDocument();
  });

  it("exposes a Docs nav item that links OUT to the web /docs surface (CON-141)", () => {
    renderShell();

    // Docs is an external anchor (not a router NavLink): it points at the web
    // /docs route and opens in a new tab.
    const docs = screen.getByRole("link", { name: "Docs" });
    expect(docs).toBeInTheDocument();
    expect(docs).toHaveAttribute("href", "/docs");
    expect(docs).toHaveAttribute("target", "_blank");
    expect(docs).toHaveAttribute("rel", "noreferrer");
  });

  it("has NO marketing / billing nav entries (REQ-U5)", () => {
    renderShell();

    const links = screen.getAllByRole("link");
    const text = links.map((l) => (l.textContent ?? "").toLowerCase());
    const hrefs = links.map((l) => (l.getAttribute("href") ?? "").toLowerCase());
    const forbidden = ["pricing", "billing", "marketing", "signup", "sign up", "upgrade", "plans"];
    for (const term of forbidden) {
      expect(text.some((t) => t.includes(term))).toBe(false);
      expect(hrefs.some((h) => h.includes(term))).toBe(false);
    }
  });

  it("signs out and navigates to /login", async () => {
    renderShell();

    fireEvent.click(screen.getByRole("button", { name: /sign out/i }));

    await waitFor(() => expect(signOut).toHaveBeenCalledTimes(1));
    expect(navigate).toHaveBeenCalledWith("/login", { replace: true });
  });

  it("toggles the theme between light and dark", async () => {
    renderShell();

    // The provider initializes to light on mount.
    await waitFor(() => expect(document.documentElement.dataset.theme).toBe("light"));

    const toggle = screen.getByTestId("theme-toggle");

    fireEvent.click(toggle);
    await waitFor(() => expect(document.documentElement.dataset.theme).toBe("dark"));

    fireEvent.click(toggle);
    await waitFor(() => expect(document.documentElement.dataset.theme).toBe("light"));
  });
});
