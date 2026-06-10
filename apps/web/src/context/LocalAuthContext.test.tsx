// LocalAuthProvider tests: the self-host (AUTH_MODE=local) auth path.
//   - login POSTs /auth/local/login and flips status to authenticated.
//   - getIdToken returns null (cookie-only; no Bearer).
//   - the Firebase SDK is NEVER initialized on this path.
// No em dashes (CLAUDE.md).
import { describe, it, expect, vi, beforeEach } from "vitest";
import { render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";

import { LocalAuthProvider } from "@/context/LocalAuthContext";
import { useAuth } from "@/context/AuthContext";

const localLogin = vi.fn();
const signout = vi.fn();
vi.mock("@/services/generated/api-client", () => ({
  localLogin: (...args: unknown[]) => localLogin(...args),
  signout: (...args: unknown[]) => signout(...args),
}));

// Spy on Firebase init so we can assert it is never called in local mode.
const initializeApp = vi.fn();
const getAuth = vi.fn();
vi.mock("firebase/app", () => ({
  initializeApp: (...a: unknown[]) => initializeApp(...a),
  getApps: () => [],
}));
vi.mock("firebase/auth", () => ({
  getAuth: (...a: unknown[]) => getAuth(...a),
}));

function Probe() {
  const { status, signIn, getIdToken, user } = useAuth();
  return (
    <div>
      <span data-testid="status">{status}</span>
      <span data-testid="email">{user?.email ?? "none"}</span>
      <button
        onClick={() => {
          void signIn("admin@example.com", "pw");
        }}
      >
        login
      </button>
      <button
        onClick={() => {
          void getIdToken().then((t) => {
            document.title = t === null ? "token:null" : `token:${t}`;
          });
        }}
      >
        token
      </button>
    </div>
  );
}

beforeEach(() => {
  localLogin.mockReset();
  signout.mockReset();
  initializeApp.mockReset();
  getAuth.mockReset();
});

describe("LocalAuthProvider", () => {
  it("starts unauthenticated and never initializes Firebase", () => {
    render(
      <LocalAuthProvider>
        <Probe />
      </LocalAuthProvider>,
    );
    expect(screen.getByTestId("status").textContent).toBe("unauthenticated");
    expect(initializeApp).not.toHaveBeenCalled();
    expect(getAuth).not.toHaveBeenCalled();
  });

  it("signIn POSTs /auth/local/login and flips to authenticated", async () => {
    localLogin.mockResolvedValue({ ok: true });
    render(
      <LocalAuthProvider>
        <Probe />
      </LocalAuthProvider>,
    );
    await userEvent.click(screen.getByRole("button", { name: "login" }));
    await waitFor(() => expect(screen.getByTestId("status").textContent).toBe("authenticated"));
    expect(localLogin).toHaveBeenCalledWith({ email: "admin@example.com", password: "pw" });
    expect(screen.getByTestId("email").textContent).toBe("admin@example.com");
    // Still no Firebase init after a real login.
    expect(initializeApp).not.toHaveBeenCalled();
  });

  it("getIdToken returns null (cookie-only, no Bearer)", async () => {
    render(
      <LocalAuthProvider>
        <Probe />
      </LocalAuthProvider>,
    );
    await userEvent.click(screen.getByRole("button", { name: "token" }));
    await waitFor(() => expect(document.title).toBe("token:null"));
  });
});
