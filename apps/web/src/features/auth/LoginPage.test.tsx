// LoginPage tests: the Google button calls signInWithGoogle, surfaces a real
// error, and stays quiet when the user dismisses the popup. No em dashes (CLAUDE.md).
import { describe, it, expect, vi, beforeEach } from "vitest";
import { screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";

import LoginPage from "@/features/auth/LoginPage";
import { renderWithProviders } from "@/test/render";

const signIn = vi.fn();
const signInWithGoogle = vi.fn();

vi.mock("@/context/AuthContext", () => ({
  useAuth: () => ({
    status: "unauthenticated",
    signIn,
    signInWithGoogle,
    signOut: vi.fn(),
    getIdToken: vi.fn(),
    user: null,
    idToken: null,
  }),
}));

beforeEach(() => {
  signIn.mockReset();
  signInWithGoogle.mockReset();
});

describe("LoginPage Google sign-in", () => {
  it("renders a Continue with Google button and calls signInWithGoogle", async () => {
    signInWithGoogle.mockResolvedValue(undefined);
    renderWithProviders(<LoginPage />);
    await userEvent.click(screen.getByRole("button", { name: /continue with google/i }));
    expect(signInWithGoogle).toHaveBeenCalledOnce();
  });

  it("shows an error Alert when Google sign-in fails", async () => {
    signInWithGoogle.mockRejectedValue(new Error("network blip"));
    renderWithProviders(<LoginPage />);
    await userEvent.click(screen.getByRole("button", { name: /continue with google/i }));
    await waitFor(() => expect(screen.getByRole("alert")).toBeInTheDocument());
  });

  it("stays quiet when the user closes the popup", async () => {
    signInWithGoogle.mockRejectedValue(
      Object.assign(new Error("popup closed"), { code: "auth/popup-closed-by-user" }),
    );
    renderWithProviders(<LoginPage />);
    await userEvent.click(screen.getByRole("button", { name: /continue with google/i }));
    await waitFor(() => expect(signInWithGoogle).toHaveBeenCalled());
    expect(screen.queryByRole("alert")).not.toBeInTheDocument();
  });
});
