/**
 * SettingsPage REAL-TRANSPORT test (S9 review race-3, the test that proves race-1/race-2 are fixed).
 *
 * Unlike SettingsPage.test.tsx (which mocks the generated client), this renders SettingsPage over the
 * ACTUAL apiRequest path: the real generated changeLocalPassword -> the real services/api.ts
 * apiRequest -> a mocked globalThis.fetch. The global onUnauthorized hook is wired exactly as main.tsx
 * wires it (redirect to /login), so we can prove a wrong-current response does NOT trip it.
 *
 * THE PROOF: when the backend returns the DISTINCT 403 current_password_incorrect envelope (not a
 * 401), the operator sees the inline "current password is incorrect" message AND:
 *   - onUnauthorized is NOT invoked (no redirect to /login);
 *   - apiRequest does NOT retry (exactly ONE POST to /auth/local/password).
 * The contrast case (a genuine 401) is included to show the SAME wiring DOES fire the hook + retry,
 * so the assertion above is meaningful (it is the distinct status that saves us, not a dead hook).
 *
 * No em dashes (CLAUDE.md).
 */

import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";

import SettingsPage from "@/features/settings/SettingsPage";
import { setOnUnauthorized, apiBaseUrl } from "@/services/api";

// Real transport: do NOT mock @/services/generated/api-client. Only the runtime config (which the
// page reads synchronously) is stubbed; the network is driven through globalThis.fetch below.
vi.mock("@/context/RuntimeConfigContext", () => ({
  useRuntimeConfig: () => ({ authMode: "local", publicBaseUrl: "https://ops.example.com", inferenceMode: "local" }),
}));

function envelopeResponse(status: number, body: unknown): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "content-type": "application/json" },
  });
}

const PASSWORD_PATH = "/auth/local/password";

function passwordPostCount(fetchMock: ReturnType<typeof vi.fn>): number {
  return fetchMock.mock.calls.filter(([url]) => String(url).endsWith(PASSWORD_PATH)).length;
}

describe("SettingsPage real-transport (race-1/race-2 fix)", () => {
  const onUnauthorized = vi.fn(async () => {});

  beforeEach(() => {
    // Wire the global 401 hook exactly as main.tsx does. If a 401 reaches apiRequest, this fires
    // (and a single retry follows). The whole point of the fix is that a wrong-current 403 must NOT.
    setOnUnauthorized(onUnauthorized);
    onUnauthorized.mockClear();
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  it("a wrong-current 403 shows the inline error WITHOUT redirecting (hook not fired) and WITHOUT a retry (one POST)", async () => {
    const fetchMock = vi.fn(async () =>
      envelopeResponse(403, {
        ok: false,
        error: { code: "current_password_incorrect", message: "The current password is incorrect." },
      }),
    );
    vi.spyOn(globalThis, "fetch").mockImplementation(fetchMock as unknown as typeof fetch);

    const user = userEvent.setup();
    render(<SettingsPage />);
    await user.type(screen.getByLabelText("Current password"), "wrong-current");
    await user.type(screen.getByLabelText("New password"), "a-long-enough-secret");
    await user.type(screen.getByLabelText("Confirm new password"), "a-long-enough-secret");
    await user.click(screen.getByTestId("change-password-submit"));

    // The operator sees the inline field error.
    expect(await screen.findByText(/current password is incorrect/i)).toBeInTheDocument();

    // The global onUnauthorized hook did NOT fire (no redirect to /login) and there was NO retry:
    // exactly ONE POST to the password endpoint.
    expect(onUnauthorized).not.toHaveBeenCalled();
    expect(passwordPostCount(fetchMock)).toBe(1);

    // Sanity: the POST went to the real endpoint over the real base URL.
    expect(fetchMock).toHaveBeenCalledWith(
      `${apiBaseUrl}${PASSWORD_PATH}`,
      expect.objectContaining({ method: "POST", credentials: "include" }),
    );
  });

  it("contrast: a genuine 401 DOES fire the hook and retry once (proving the wiring is live)", async () => {
    const fetchMock = vi.fn(async () =>
      envelopeResponse(401, { ok: false, error: { code: "unauthorized", message: "Missing or invalid auth token." } }),
    );
    vi.spyOn(globalThis, "fetch").mockImplementation(fetchMock as unknown as typeof fetch);

    const user = userEvent.setup();
    render(<SettingsPage />);
    await user.type(screen.getByLabelText("Current password"), "current-secret");
    await user.type(screen.getByLabelText("New password"), "a-long-enough-secret");
    await user.type(screen.getByLabelText("Confirm new password"), "a-long-enough-secret");
    await user.click(screen.getByTestId("change-password-submit"));

    // A real 401 trips the global hook ONCE and apiRequest retries the POST ONCE (so two POSTs).
    await vi.waitFor(() => {
      expect(onUnauthorized).toHaveBeenCalledTimes(1);
    });
    expect(passwordPostCount(fetchMock)).toBe(2);
  });
});
