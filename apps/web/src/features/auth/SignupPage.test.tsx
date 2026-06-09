// SignupPage tests: renders the three fields plus the Google button, submitting
// calls signUp(email, password, workspaceName) and navigates to /connections, and
// errors route through the shared firebaseAuthMessage map (friendly string for a
// known code, silence for a dismissed popup). Plus direct unit tests of
// firebaseAuthMessage. No em dashes (CLAUDE.md).
import { describe, it, expect, vi, beforeEach } from "vitest";
import { screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";

import SignupPage from "@/features/auth/SignupPage";
import { firebaseAuthMessage } from "@/features/auth/authErrors";
import { ApiError } from "@/services/api";
import { renderWithProviders } from "@/test/render";

// Async factory is load-bearing for the Vitest v3 + userEvent + mockRejectedValue
// timing fix (see RequestToolForm.test.tsx note). It also lets SignupPage's
// useNavigate resolve to a spy.
const navigate = vi.fn();
vi.mock("react-router-dom", async (orig) => {
  const actual = await orig<typeof import("react-router-dom")>();
  return { ...actual, useNavigate: () => navigate };
});

const signUp = vi.fn();
const signUpWithGoogle = vi.fn();

vi.mock("@/context/AuthContext", () => ({
  useAuth: () => ({
    status: "unauthenticated",
    signIn: vi.fn(),
    signInWithGoogle: vi.fn(),
    signUp,
    signUpWithGoogle,
    signOut: vi.fn(),
    getIdToken: vi.fn(),
    user: null,
    idToken: null,
  }),
}));

beforeEach(() => {
  signUp.mockReset();
  signUpWithGoogle.mockReset();
  navigate.mockReset();
});

describe("SignupPage", () => {
  it("renders the workspace, email, and password fields plus a Google button", () => {
    renderWithProviders(<SignupPage />);
    expect(screen.getByLabelText(/workspace name/i)).toBeInTheDocument();
    expect(screen.getByLabelText(/email/i)).toBeInTheDocument();
    expect(screen.getByLabelText(/password/i)).toBeInTheDocument();
    expect(
      screen.getByRole("button", { name: /continue with google/i }),
    ).toBeInTheDocument();
  });

  it("submitting calls signUp(email, password, workspaceName) then navigates to /connections", async () => {
    signUp.mockResolvedValue(undefined);
    renderWithProviders(<SignupPage />);

    await userEvent.type(screen.getByLabelText(/workspace name/i), "Acme");
    await userEvent.type(screen.getByLabelText(/email/i), "jane@acme.com");
    await userEvent.type(screen.getByLabelText(/password/i), "supersecret");
    await userEvent.click(screen.getByRole("button", { name: /create account/i }));

    await waitFor(() =>
      expect(signUp).toHaveBeenCalledWith(
        "jane@acme.com",
        "supersecret",
        "Acme",
      ),
    );
    await waitFor(() =>
      expect(navigate).toHaveBeenCalledWith("/connections", { replace: true }),
    );
  });

  it("the Google button calls signUpWithGoogle with the workspace name", async () => {
    signUpWithGoogle.mockResolvedValue(undefined);
    renderWithProviders(<SignupPage />);

    await userEvent.type(screen.getByLabelText(/workspace name/i), "Acme");
    await userEvent.click(
      screen.getByRole("button", { name: /continue with google/i }),
    );

    await waitFor(() => expect(signUpWithGoogle).toHaveBeenCalledWith("Acme"));
    await waitFor(() =>
      expect(navigate).toHaveBeenCalledWith("/connections", { replace: true }),
    );
  });

  it("surfaces the friendly string for auth/email-already-in-use", async () => {
    signUp.mockRejectedValue(
      Object.assign(new Error("in use"), { code: "auth/email-already-in-use" }),
    );
    renderWithProviders(<SignupPage />);

    await userEvent.type(screen.getByLabelText(/email/i), "jane@acme.com");
    await userEvent.type(screen.getByLabelText(/password/i), "supersecret");
    await userEvent.click(screen.getByRole("button", { name: /create account/i }));

    await waitFor(() => expect(screen.getByRole("alert")).toBeInTheDocument());
    expect(screen.getByRole("alert")).toHaveTextContent(/already registered/i);
    expect(navigate).not.toHaveBeenCalled();
  });

  it("surfaces the server's own message for an ApiError 409 conflict (not the generic fallback)", async () => {
    // The route returns a friendlier 409 than ERROR_MESSAGE.conflict; createSignup throws it
    // as an ApiError. SignupPage must surface err.message verbatim, NOT route it through the
    // Firebase map (which would fall to the generic "Something went wrong" fallback).
    signUp.mockRejectedValue(
      new ApiError(
        "This email is already registered. Please sign in.",
        409,
        "conflict",
      ),
    );
    renderWithProviders(<SignupPage />);

    await userEvent.type(screen.getByLabelText(/email/i), "jane@acme.com");
    await userEvent.type(screen.getByLabelText(/password/i), "supersecret");
    await userEvent.click(screen.getByRole("button", { name: /create account/i }));

    await waitFor(() => expect(screen.getByRole("alert")).toBeInTheDocument());
    expect(screen.getByRole("alert")).toHaveTextContent(
      "This email is already registered. Please sign in.",
    );
    expect(screen.getByRole("alert")).not.toHaveTextContent(/something went wrong/i);
    expect(navigate).not.toHaveBeenCalled();
  });

  it("stays quiet when the Google popup is dismissed", async () => {
    signUpWithGoogle.mockRejectedValue(
      Object.assign(new Error("popup closed"), {
        code: "auth/popup-closed-by-user",
      }),
    );
    renderWithProviders(<SignupPage />);

    await userEvent.click(
      screen.getByRole("button", { name: /continue with google/i }),
    );

    await waitFor(() => expect(signUpWithGoogle).toHaveBeenCalled());
    expect(screen.queryByRole("alert")).not.toBeInTheDocument();
    expect(navigate).not.toHaveBeenCalled();
  });
});

describe("firebaseAuthMessage", () => {
  it("maps known codes to friendly strings", () => {
    expect(
      firebaseAuthMessage({ code: "auth/email-already-in-use" }),
    ).toMatch(/already registered/i);
    expect(firebaseAuthMessage({ code: "auth/weak-password" })).toMatch(
      /8 characters/i,
    );
    expect(firebaseAuthMessage({ code: "auth/invalid-email" })).toMatch(
      /valid/i,
    );
    expect(firebaseAuthMessage({ code: "auth/invalid-credential" })).toMatch(
      /incorrect/i,
    );
    expect(firebaseAuthMessage({ code: "auth/wrong-password" })).toMatch(
      /incorrect/i,
    );
    expect(firebaseAuthMessage({ code: "auth/user-not-found" })).toMatch(
      /incorrect/i,
    );
    expect(firebaseAuthMessage({ code: "auth/too-many-requests" })).toMatch(
      /too many/i,
    );
  });

  it("returns null for dismissed/cancelled popup codes", () => {
    expect(firebaseAuthMessage({ code: "auth/popup-closed-by-user" })).toBeNull();
    expect(
      firebaseAuthMessage({ code: "auth/cancelled-popup-request" }),
    ).toBeNull();
  });

  it("returns a sensible default for unknown errors", () => {
    expect(firebaseAuthMessage(new Error("boom"))).toMatch(
      /something went wrong/i,
    );
    expect(firebaseAuthMessage({ code: "auth/unheard-of" })).toMatch(
      /something went wrong/i,
    );
    expect(firebaseAuthMessage(null)).toMatch(/something went wrong/i);
  });
});
