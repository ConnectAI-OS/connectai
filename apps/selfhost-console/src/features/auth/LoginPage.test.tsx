/**
 * LoginPage tests (S6 verification):
 *   - local mode renders the password form and submitting calls signIn (which the
 *     provider implements as POST /auth/local/login), then navigates to "/".
 *   - a non-local auth mode renders the "this console is for self-host" notice
 *     instead of a sign-in form (no Firebase init).
 *
 * No em dashes (CLAUDE.md).
 */
import { describe, it, expect, vi, beforeEach } from "vitest";
import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { MemoryRouter } from "react-router-dom";

import LoginPage from "@/features/auth/LoginPage";

const navigate = vi.fn();
vi.mock("react-router-dom", async (orig) => {
  const actual = await orig<typeof import("react-router-dom")>();
  return { ...actual, useNavigate: () => navigate };
});

const signIn = vi.fn();
vi.mock("@/context/AuthContext", () => ({
  useAuth: () => ({
    status: "unauthenticated",
    signIn,
    signOut: vi.fn(),
    getIdToken: vi.fn(),
    user: null,
  }),
}));

const authMode = vi.hoisted(() => ({ value: "local" as string }));
vi.mock("@/context/RuntimeConfigContext", () => ({
  useAuthMode: () => authMode.value,
}));

beforeEach(() => {
  signIn.mockReset().mockResolvedValue(undefined);
  navigate.mockReset();
  authMode.value = "local";
});

describe("LoginPage (local auth)", () => {
  it("renders the password form and submit calls signIn then navigates home", async () => {
    render(
      <MemoryRouter>
        <LoginPage />
      </MemoryRouter>,
    );

    expect(screen.getByTestId("local-login-form")).toBeInTheDocument();
    await userEvent.type(screen.getByLabelText("Email"), "admin@example.com");
    await userEvent.type(screen.getByLabelText("Password"), "hunter2hunter2");
    await userEvent.click(screen.getByRole("button", { name: /sign in/i }));

    expect(signIn).toHaveBeenCalledWith("admin@example.com", "hunter2hunter2");
    expect(navigate).toHaveBeenCalledWith("/", { replace: true });
  });

  it("has no Google / signup affordance (self-host only)", () => {
    render(
      <MemoryRouter>
        <LoginPage />
      </MemoryRouter>,
    );
    expect(screen.queryByText(/google/i)).not.toBeInTheDocument();
    expect(screen.queryByText(/sign up/i)).not.toBeInTheDocument();
  });

  it("renders a self-host notice when auth mode is not local", () => {
    authMode.value = "firebase";
    render(
      <MemoryRouter>
        <LoginPage />
      </MemoryRouter>,
    );
    expect(screen.queryByTestId("local-login-form")).not.toBeInTheDocument();
    expect(screen.getByRole("alert")).toHaveTextContent(/self-host/i);
  });
});
