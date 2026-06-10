// LocalAuthProvider tests: the self-host (AUTH_MODE=local) auth path.
//   - boot probe restores a cookie-backed session on reload (200 -> authenticated,
//     401 -> unauthenticated).
//   - login POSTs /auth/local/login and flips status to authenticated.
//   - getIdToken returns null (cookie-only; no Bearer), asserted directly.
//   - signOut POSTs /auth/signout and resets status, even when signout throws.
//   - the Firebase SDK is NEVER initialized on this path.
// No em dashes (CLAUDE.md).
import type { ReactNode } from "react";
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { render, screen, waitFor, renderHook } from "@testing-library/react";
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

// The boot probe issues a raw fetch to the authRequired GET /connections. Stub
// global.fetch so each test controls the probe outcome (200 vs 401).
const fetchMock = vi.fn();

function Probe() {
  const { status, signIn, signOut, user } = useAuth();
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
          void signOut();
        }}
      >
        logout
      </button>
    </div>
  );
}

function wrapper({ children }: { children: ReactNode }) {
  return <LocalAuthProvider>{children}</LocalAuthProvider>;
}

beforeEach(() => {
  localLogin.mockReset();
  signout.mockReset();
  initializeApp.mockReset();
  getAuth.mockReset();
  fetchMock.mockReset();
  // Default the boot probe to a logged-out (401) session so tests that do not
  // care about restore land on `unauthenticated`.
  fetchMock.mockResolvedValue({ ok: false, status: 401 });
  vi.stubGlobal("fetch", fetchMock);
});

afterEach(() => {
  vi.unstubAllGlobals();
});

describe("LocalAuthProvider", () => {
  it("boot probe: 401 -> unauthenticated (no session), never initializes Firebase", async () => {
    fetchMock.mockResolvedValue({ ok: false, status: 401 });
    render(
      <LocalAuthProvider>
        <Probe />
      </LocalAuthProvider>,
    );
    await waitFor(() =>
      expect(screen.getByTestId("status").textContent).toBe("unauthenticated"),
    );
    // It probed an authRequired GET with cookie credentials.
    expect(fetchMock).toHaveBeenCalledWith(
      expect.stringContaining("/connections"),
      expect.objectContaining({ method: "GET", credentials: "include" }),
    );
    expect(initializeApp).not.toHaveBeenCalled();
    expect(getAuth).not.toHaveBeenCalled();
  });

  it("boot probe: 200 -> restores authenticated session on reload", async () => {
    fetchMock.mockResolvedValue({ ok: true, status: 200 });
    render(
      <LocalAuthProvider>
        <Probe />
      </LocalAuthProvider>,
    );
    await waitFor(() =>
      expect(screen.getByTestId("status").textContent).toBe("authenticated"),
    );
    expect(initializeApp).not.toHaveBeenCalled();
  });

  it("signIn POSTs /auth/local/login and flips to authenticated", async () => {
    localLogin.mockResolvedValue({ ok: true });
    render(
      <LocalAuthProvider>
        <Probe />
      </LocalAuthProvider>,
    );
    // Wait for the boot probe to settle (unauthenticated) before logging in.
    await waitFor(() =>
      expect(screen.getByTestId("status").textContent).toBe("unauthenticated"),
    );
    await userEvent.click(screen.getByRole("button", { name: "login" }));
    await waitFor(() => expect(screen.getByTestId("status").textContent).toBe("authenticated"));
    expect(localLogin).toHaveBeenCalledWith({ email: "admin@example.com", password: "pw" });
    expect(screen.getByTestId("email").textContent).toBe("admin@example.com");
    // Still no Firebase init after a real login.
    expect(initializeApp).not.toHaveBeenCalled();
  });

  it("getIdToken resolves to null directly (cookie-only, no Bearer)", async () => {
    const { result } = renderHook(() => useAuth(), { wrapper });
    // Let the boot probe settle so its async setState does not fire outside act().
    await waitFor(() => expect(result.current.status).toBe("unauthenticated"));
    // Direct assertion: the getter resolves null, no document.title side-channel.
    await expect(result.current.getIdToken()).resolves.toBeNull();
  });

  it("signOut POSTs /auth/signout and resets to unauthenticated", async () => {
    fetchMock.mockResolvedValue({ ok: true, status: 200 });
    signout.mockResolvedValue({ ok: true });
    render(
      <LocalAuthProvider>
        <Probe />
      </LocalAuthProvider>,
    );
    // Boot probe restores an authenticated session first.
    await waitFor(() =>
      expect(screen.getByTestId("status").textContent).toBe("authenticated"),
    );
    await userEvent.click(screen.getByRole("button", { name: "logout" }));
    await waitFor(() =>
      expect(screen.getByTestId("status").textContent).toBe("unauthenticated"),
    );
    expect(signout).toHaveBeenCalledTimes(1);
    expect(screen.getByTestId("email").textContent).toBe("none");
  });

  it("signOut resets to unauthenticated even when the signout API throws", async () => {
    fetchMock.mockResolvedValue({ ok: true, status: 200 });
    signout.mockRejectedValue(new Error("network down"));
    render(
      <LocalAuthProvider>
        <Probe />
      </LocalAuthProvider>,
    );
    await waitFor(() =>
      expect(screen.getByTestId("status").textContent).toBe("authenticated"),
    );
    await userEvent.click(screen.getByRole("button", { name: "logout" }));
    // The error is swallowed; the local session is torn down regardless.
    await waitFor(() =>
      expect(screen.getByTestId("status").textContent).toBe("unauthenticated"),
    );
    expect(signout).toHaveBeenCalledTimes(1);
  });
});
