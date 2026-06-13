/**
 * AppShell + nav tests (S6 verification):
 *   - the shell renders the operator nav sections (Operate / Admin) and every
 *     operator section link (Setup / Health / Connections / Ask / Settings).
 *   - the nav carries NO marketing / billing / pricing / signup entries (REQ-U5).
 *
 * No em dashes (CLAUDE.md).
 */
import { describe, it, expect, vi } from "vitest";
import { render, screen } from "@testing-library/react";
import { MemoryRouter } from "react-router-dom";

import AppShell, { NAV_SECTIONS } from "@/components/AppShell";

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

  it("has NO marketing / billing nav entries (REQ-U5)", () => {
    const labels = NAV_SECTIONS.flatMap((s) => s.items.map((i) => i.label.toLowerCase()));
    const targets = NAV_SECTIONS.flatMap((s) => s.items.map((i) => i.to.toLowerCase()));
    const forbidden = ["pricing", "billing", "marketing", "signup", "sign up", "upgrade", "plans"];
    for (const term of forbidden) {
      expect(labels.some((l) => l.includes(term))).toBe(false);
      expect(targets.some((t) => t.includes(term))).toBe(false);
    }
  });
});
