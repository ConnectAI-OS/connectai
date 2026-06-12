// LoginPage tests: the Google button calls signInWithGoogle, surfaces a real
// error, and stays quiet when the user dismisses the popup. No em dashes (CLAUDE.md).
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";

import LoginPage from "@/features/auth/LoginPage";
import { renderWithProviders } from "@/test/render";

const navigate = vi.fn();
vi.mock("react-router-dom", async (orig) => {
  const actual = await orig<typeof import("react-router-dom")>();
  return { ...actual, useNavigate: () => navigate };
});

const signIn = vi.fn();
const signInWithGoogle = vi.fn();
const getIdToken = vi.fn();

// Mutable auth status so a test can exercise the already-authenticated bounce-back
// (the MCP OAuth connect-back) as well as the default unauthenticated form.
let authStatus: "loading" | "authenticated" | "unauthenticated" = "unauthenticated";

vi.mock("@/context/AuthContext", () => ({
  useAuth: () => ({
    status: authStatus,
    signIn,
    signInWithGoogle,
    signOut: vi.fn(),
    getIdToken,
    user: null,
    idToken: null,
  }),
}));

// CON-9: the already-authenticated bounce-back must establish the __session cookie
// (POST /auth/session) before navigating back to the API authorize endpoint.
const createSession = vi.fn();
vi.mock("@/services/generated/api-client", () => ({
  createSession: (...args: unknown[]) => createSession(...args),
}));

beforeEach(() => {
  signIn.mockReset();
  signInWithGoogle.mockReset();
  getIdToken.mockReset();
  createSession.mockReset();
  navigate.mockReset();
  authStatus = "unauthenticated";
});

// Helpers to drive the ?returnTo= path. The API base defaults to
// http://localhost:4000 in tests (no VITE_API_BASE_URL), so a returnTo on that
// origin is honored and anything else is ignored (open-redirect guard).
const realLocation = window.location;
function withLocation(search: string): ReturnType<typeof vi.fn> {
  const assign = vi.fn();
  Object.defineProperty(window, "location", {
    value: { ...realLocation, search, assign, origin: realLocation.origin },
    writable: true,
    configurable: true,
  });
  return assign;
}
afterEach(() => {
  Object.defineProperty(window, "location", {
    value: realLocation,
    writable: true,
    configurable: true,
  });
});

describe("LoginPage returnTo (MCP OAuth connect-back)", () => {
  const apiReturn = "http://localhost:4000/mcp/oauth/authorize?client_id=x&state=s";

  it("navigates back to a returnTo on the API origin after sign-in", async () => {
    const assign = withLocation(`?returnTo=${encodeURIComponent(apiReturn)}`);
    signInWithGoogle.mockResolvedValue(undefined);
    renderWithProviders(<LoginPage />);
    await userEvent.click(screen.getByRole("button", { name: /continue with google/i }));
    await waitFor(() => expect(assign).toHaveBeenCalledWith(apiReturn));
    // It did NOT fall back to the dashboard.
    expect(navigate).not.toHaveBeenCalledWith("/dashboard", { replace: true });
  });

  it("ALREADY-authenticated bounce-back establishes the __session cookie BEFORE returning (CON-9 death-loop fix)", async () => {
    // The MCP connect-back trigger: the SDK restored a persisted session, so status is
    // already "authenticated" with NO explicit sign-in (and thus no cookie set yet).
    authStatus = "authenticated";
    getIdToken.mockResolvedValue("id-token-xyz");
    createSession.mockResolvedValue(undefined);
    const assign = withLocation(`?returnTo=${encodeURIComponent(apiReturn)}`);

    renderWithProviders(<LoginPage />);

    // The cookie is established (POST /auth/session) and THEN we navigate back. Without
    // this the authorize endpoint sees no cookie and bounces back to /login forever.
    await waitFor(() => expect(createSession).toHaveBeenCalledWith({ idToken: "id-token-xyz" }));
    await waitFor(() => expect(assign).toHaveBeenCalledWith(apiReturn));
  });

  it("ALREADY-authenticated bounce-back in local mode (no token) skips createSession and returns", async () => {
    // Local/self-host mode: getIdToken() is null and the cookie already backs the
    // session, so we must NOT call /auth/session (it 404s) but still navigate back.
    authStatus = "authenticated";
    getIdToken.mockResolvedValue(null);
    const assign = withLocation(`?returnTo=${encodeURIComponent(apiReturn)}`);

    renderWithProviders(<LoginPage />);

    await waitFor(() => expect(assign).toHaveBeenCalledWith(apiReturn));
    expect(createSession).not.toHaveBeenCalled();
  });

  it("ignores an off-origin returnTo (open-redirect guard) and goes to the dashboard", async () => {
    const assign = withLocation(`?returnTo=${encodeURIComponent("https://evil.example/steal")}`);
    signInWithGoogle.mockResolvedValue(undefined);
    renderWithProviders(<LoginPage />);
    await userEvent.click(screen.getByRole("button", { name: /continue with google/i }));
    await waitFor(() => expect(navigate).toHaveBeenCalledWith("/dashboard", { replace: true }));
    expect(assign).not.toHaveBeenCalled();
  });
});

describe("LoginPage auth-mode branching (no Firebase regression)", () => {
  it("firebase mode (default) renders the existing Firebase flow (Google + signup link)", () => {
    renderWithProviders(<LoginPage />);
    // The unchanged cloud surface: Google sign-in and the public signup link.
    expect(screen.getByRole("button", { name: /continue with google/i })).toBeInTheDocument();
    expect(screen.getByRole("link", { name: /sign up/i })).toBeInTheDocument();
    // No self-host-only local form marker.
    expect(screen.queryByTestId("local-login-form")).not.toBeInTheDocument();
  });

  it("local mode renders a password-only form with NO Google button or signup link", () => {
    renderWithProviders(<LoginPage />, { config: { authMode: "local" } });
    // The self-host surface: a password form, the same signIn (-> /auth/local/login).
    expect(screen.getByTestId("local-login-form")).toBeInTheDocument();
    expect(screen.getByLabelText("Email")).toBeInTheDocument();
    expect(screen.getByLabelText("Password")).toBeInTheDocument();
    expect(screen.getByRole("button", { name: /sign in/i })).toBeInTheDocument();
    // No Firebase-only affordances on the self-host path.
    expect(screen.queryByRole("button", { name: /continue with google/i })).not.toBeInTheDocument();
    expect(screen.queryByRole("link", { name: /sign up/i })).not.toBeInTheDocument();
  });

  it("local mode submit calls signIn (POSTs /auth/local/login) and navigates to dashboard", async () => {
    signIn.mockResolvedValue(undefined);
    renderWithProviders(<LoginPage />, { config: { authMode: "local" } });
    await userEvent.type(screen.getByLabelText("Email"), "admin@example.com");
    await userEvent.type(screen.getByLabelText("Password"), "correct horse battery staple");
    await userEvent.click(screen.getByRole("button", { name: /sign in/i }));
    expect(signIn).toHaveBeenCalledWith("admin@example.com", "correct horse battery staple");
    await waitFor(() => expect(navigate).toHaveBeenCalledWith("/dashboard", { replace: true }));
    // The Firebase Google path was never touched in local mode.
    expect(signInWithGoogle).not.toHaveBeenCalled();
  });
});

describe("LoginPage Google sign-in", () => {
  it("renders a Continue with Google button and calls signInWithGoogle, then navigates to dashboard", async () => {
    signInWithGoogle.mockResolvedValue(undefined);
    renderWithProviders(<LoginPage />);
    await userEvent.click(screen.getByRole("button", { name: /continue with google/i }));
    expect(signInWithGoogle).toHaveBeenCalledOnce();
    await waitFor(() =>
      expect(navigate).toHaveBeenCalledWith("/dashboard", { replace: true }),
    );
  });

  it("shows an error Alert (via the shared map) when Google sign-in fails", async () => {
    signInWithGoogle.mockRejectedValue(new Error("network blip"));
    renderWithProviders(<LoginPage />);
    await userEvent.click(screen.getByRole("button", { name: /continue with google/i }));
    await waitFor(() => expect(screen.getByRole("alert")).toBeInTheDocument());
    // The shared map renders a friendly fallback, not the raw Error message.
    expect(screen.getByRole("alert")).toHaveTextContent(/something went wrong/i);
  });

  it.each(["auth/popup-closed-by-user", "auth/cancelled-popup-request"])(
    "stays quiet when the popup is cancelled (%s)",
    async (code) => {
      signInWithGoogle.mockRejectedValue(
        Object.assign(new Error("popup closed"), { code }),
      );
      renderWithProviders(<LoginPage />);
      await userEvent.click(screen.getByRole("button", { name: /continue with google/i }));
      await waitFor(() => expect(signInWithGoogle).toHaveBeenCalled());
      expect(screen.queryByRole("alert")).not.toBeInTheDocument();
    },
  );
});
