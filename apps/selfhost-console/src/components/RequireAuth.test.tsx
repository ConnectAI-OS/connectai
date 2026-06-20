/**
 * RequireAuth tests (S6 verification):
 *   - loading -> a spinner (no redirect, no shell).
 *   - unauthenticated -> redirect to /login.
 *   - authenticated -> render the shell (its nav is present).
 *
 * No em dashes (CLAUDE.md).
 */
import { describe, it, expect, vi } from "vitest";
import { render, screen } from "@testing-library/react";
import { MemoryRouter, Routes, Route } from "react-router-dom";

import RequireAuth from "@/components/RequireAuth";
import { ThemeModeProvider } from "@/context/ThemeModeContext";

const authState = vi.hoisted(() => ({ status: "loading" as string }));
vi.mock("@/context/AuthContext", () => ({
  useAuth: () => ({
    status: authState.status,
    user: { email: "admin@example.com" },
    signIn: vi.fn(),
    signOut: vi.fn(),
    getIdToken: vi.fn(),
  }),
}));

function renderGuard() {
  return render(
    <ThemeModeProvider>
      <MemoryRouter initialEntries={["/health"]}>
        <Routes>
          <Route element={<RequireAuth />}>
            <Route path="/health" element={<div>health-body</div>} />
          </Route>
          <Route path="/login" element={<div>login-page</div>} />
        </Routes>
      </MemoryRouter>
    </ThemeModeProvider>,
  );
}

describe("RequireAuth", () => {
  it("shows a spinner while loading", () => {
    authState.status = "loading";
    renderGuard();
    expect(screen.getByLabelText("Loading session")).toBeInTheDocument();
    expect(screen.queryByText("login-page")).not.toBeInTheDocument();
  });

  it("redirects unauthenticated to /login", () => {
    authState.status = "unauthenticated";
    renderGuard();
    expect(screen.getByText("login-page")).toBeInTheDocument();
    expect(screen.queryByText("health-body")).not.toBeInTheDocument();
  });

  it("renders the shell + child when authenticated", () => {
    authState.status = "authenticated";
    renderGuard();
    expect(screen.getByText("health-body")).toBeInTheDocument();
    // The shell nav frames it.
    expect(screen.getByRole("link", { name: "Health" })).toBeInTheDocument();
  });
});
