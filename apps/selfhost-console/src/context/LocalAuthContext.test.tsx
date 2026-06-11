/**
 * LocalAuthProvider tests (S6 verification):
 *   - local login posts POST /auth/local/login and flips to authenticated.
 *   - the boot probe restores a cookie session (200 -> authenticated, 401 ->
 *     unauthenticated).
 *   - NO firebase module is imported on the local-auth path.
 *
 * No em dashes (CLAUDE.md).
 */
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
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

// A tiny harness exposing the context state + actions as DOM.
function Harness() {
  const { status, user, signIn, signOut } = useAuth();
  return (
    <div>
      <span data-testid="status">{status}</span>
      <span data-testid="email">{user?.email ?? "none"}</span>
      <button onClick={() => void signIn("admin@example.com", "hunter2hunter2")}>
        login
      </button>
      <button onClick={() => void signOut()}>logout</button>
    </div>
  );
}

beforeEach(() => {
  localLogin.mockReset().mockResolvedValue({ ok: true });
  signout.mockReset().mockResolvedValue({ ok: true });
});

afterEach(() => {
  vi.restoreAllMocks();
});

describe("LocalAuthProvider", () => {
  it("boot probe restores a session on 200 (authenticated)", async () => {
    vi.spyOn(globalThis, "fetch").mockResolvedValue(
      new Response(JSON.stringify({ ok: true, data: { connections: [] } }), {
        status: 200,
        headers: { "content-type": "application/json" },
      }),
    );

    render(
      <LocalAuthProvider>
        <Harness />
      </LocalAuthProvider>,
    );

    // Starts loading, then the probe resolves to authenticated.
    await waitFor(() =>
      expect(screen.getByTestId("status")).toHaveTextContent("authenticated"),
    );
    // The probe hit /connections with credentials:'include'.
    expect(globalThis.fetch).toHaveBeenCalledWith(
      expect.stringContaining("/connections"),
      expect.objectContaining({ method: "GET", credentials: "include" }),
    );
  });

  it("boot probe leaves unauthenticated on 401", async () => {
    vi.spyOn(globalThis, "fetch").mockResolvedValue(
      new Response(JSON.stringify({ ok: false }), {
        status: 401,
        headers: { "content-type": "application/json" },
      }),
    );

    render(
      <LocalAuthProvider>
        <Harness />
      </LocalAuthProvider>,
    );

    await waitFor(() =>
      expect(screen.getByTestId("status")).toHaveTextContent("unauthenticated"),
    );
  });

  it("signIn posts /auth/local/login and becomes authenticated", async () => {
    vi.spyOn(globalThis, "fetch").mockResolvedValue(
      new Response(JSON.stringify({ ok: false }), {
        status: 401,
        headers: { "content-type": "application/json" },
      }),
    );

    render(
      <LocalAuthProvider>
        <Harness />
      </LocalAuthProvider>,
    );
    await waitFor(() =>
      expect(screen.getByTestId("status")).toHaveTextContent("unauthenticated"),
    );

    await userEvent.click(screen.getByText("login"));

    await waitFor(() =>
      expect(screen.getByTestId("status")).toHaveTextContent("authenticated"),
    );
    expect(localLogin).toHaveBeenCalledWith({
      email: "admin@example.com",
      password: "hunter2hunter2",
    });
    expect(screen.getByTestId("email")).toHaveTextContent("admin@example.com");
  });

  it("the local-auth source imports NO firebase module", async () => {
    // The console must carry ZERO firebase dependency (ADR-1). Assert at the
    // source level that neither the auth provider nor the boot entry imports a
    // firebase package, so the module graph stays firebase-free.
    const { readFileSync } = await import("node:fs");
    const { resolve } = await import("node:path");
    // vitest runs with cwd at the package root (apps/selfhost-console).
    const root = process.cwd();
    const sources = [
      resolve(root, "src/context/LocalAuthContext.tsx"),
      resolve(root, "src/context/AuthContext.tsx"),
      resolve(root, "src/main.tsx"),
    ];
    for (const path of sources) {
      const text = readFileSync(path, "utf8");
      expect(text).not.toMatch(/from\s+["']firebase/);
      expect(text).not.toMatch(/import\(["']firebase/);
    }
  });
});
