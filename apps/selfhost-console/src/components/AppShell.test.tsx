/**
 * AppShell + nav tests (S6 verification):
 *   - the shell renders the operator nav sections (Operate / Admin) and every
 *     operator section link (Setup / Health / Connections / Ask / Settings).
 *   - the nav carries NO marketing / billing / pricing / signup entries (REQ-U5).
 *
 * No em dashes (CLAUDE.md).
 */
import { afterEach, describe, it, expect, vi } from "vitest";
import { fireEvent, render, screen } from "@testing-library/react";
import { MemoryRouter } from "react-router-dom";

import AppShell, { NAV_SECTIONS } from "@/components/AppShell";

// jsdom has no matchMedia; MUI useMediaQuery falls back to false (desktop). For
// the mobile-collapse test (CON-117) we install a mock that reports the rail
// breakpoint as matched.
function mockMatchMedia(matches: boolean) {
  window.matchMedia = vi.fn().mockImplementation((query: string) => ({
    matches,
    media: query,
    onchange: null,
    addEventListener: vi.fn(),
    removeEventListener: vi.fn(),
    addListener: vi.fn(),
    removeListener: vi.fn(),
    dispatchEvent: vi.fn(),
  }));
}

vi.mock("@/context/AuthContext", () => ({
  useAuth: () => ({
    status: "authenticated",
    user: { email: "admin@example.com" },
    signIn: vi.fn(),
    signOut: vi.fn(),
    getIdToken: vi.fn(),
  }),
}));

describe("AppShell nav", () => {
  afterEach(() => {
    // @ts-expect-error reset the per-test matchMedia override
    delete window.matchMedia;
  });

  it("renders the operator section headings and links", () => {
    render(
      <MemoryRouter>
        <AppShell />
      </MemoryRouter>,
    );

    expect(screen.getByText("Operate")).toBeInTheDocument();
    expect(screen.getByText("Admin")).toBeInTheDocument();
    for (const label of ["Setup", "Health", "Connections", "Ask", "Agents", "Settings", "License"]) {
      expect(screen.getByRole("link", { name: label })).toBeInTheDocument();
    }
    // The signed-in operator email + sign-out are present.
    expect(screen.getByText("admin@example.com")).toBeInTheDocument();
    expect(screen.getByRole("button", { name: /sign out/i })).toBeInTheDocument();
  });

  it("exposes a Docs nav item that links OUT to the web /docs surface (CON-141)", () => {
    render(
      <MemoryRouter>
        <AppShell />
      </MemoryRouter>,
    );

    // Docs is an external anchor (not a router NavLink): it points at the web
    // /docs route and opens in a new tab. Default target is the relative /docs.
    const docs = screen.getByRole("link", { name: "Docs" });
    expect(docs).toBeInTheDocument();
    expect(docs).toHaveAttribute("href", "/docs");
    expect(docs).toHaveAttribute("target", "_blank");
    expect(docs).toHaveAttribute("rel", "noreferrer");
  });

  it("has NO marketing / billing nav entries (REQ-U5)", () => {
    const labels = NAV_SECTIONS.flatMap((s) => s.items.map((i) => i.label.toLowerCase()));
    const targets = NAV_SECTIONS.flatMap((s) => s.items.map((i) => i.to.toLowerCase()));
    const forbidden = ["pricing", "billing", "marketing", "signup", "sign up", "upgrade", "plans"];
    for (const term of forbidden) {
      expect(labels.some((l) => l.includes(term))).toBe(false);
      expect(targets.some((t) => t.includes(term))).toBe(false);
    }
  });

  it("collapses the rail into a toggleable drawer at mobile widths (CON-117)", () => {
    mockMatchMedia(true); // report the <=640px breakpoint as matched

    render(
      <MemoryRouter>
        <AppShell />
      </MemoryRouter>,
    );

    // The rail is collapsed: a hamburger toggle is the entry point, and the nav
    // links are hidden inside the closed (aria-hidden) drawer so the content
    // column gets the full width.
    const menuButton = screen.getByRole("button", { name: /open navigation menu/i });
    expect(menuButton).toBeInTheDocument();
    expect(screen.queryByRole("link", { name: "Connections" })).not.toBeInTheDocument();

    // Opening the drawer surfaces the operator links.
    fireEvent.click(menuButton);
    expect(screen.getByRole("link", { name: "Connections" })).toBeInTheDocument();
    expect(screen.getByRole("link", { name: "Ask" })).toBeInTheDocument();
  });
});
