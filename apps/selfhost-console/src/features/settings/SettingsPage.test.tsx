/**
 * SettingsPage tests (S9 verification, TASK-21; REQ-U1 "config is not write-once"). Drives the page
 * with a mocked generated client + a mocked runtime config:
 *   - the change-password form validates inline (short new password, confirm mismatch) and does NOT
 *     call the API until valid;
 *   - a valid submit calls changeLocalPassword with the right body and shows a clear success
 *     confirmation, clearing the fields;
 *   - a wrong-current 401 maps to "Your current password is incorrect." (the inline field error);
 *   - the read-only Instance configuration section renders authMode / inference / publicBaseUrl from
 *     the runtime config plus the env-pinned redeploy note (the honest day-2 framing);
 *   - off local auth, the password form is hidden with a clear note.
 *
 * No em dashes (CLAUDE.md).
 */

import { describe, it, expect, vi, beforeEach } from "vitest";
import { render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";

import SettingsPage from "@/features/settings/SettingsPage";
import { ApiError } from "@/services/api";
import type { RuntimeConfig } from "@/services/generated/api-types";

const changeLocalPassword = vi.fn();
vi.mock("@/services/generated/api-client", () => ({
  changeLocalPassword: (...a: unknown[]) => changeLocalPassword(...a),
}));

// race-5: the fixture is typed to the REAL RuntimeConfig union (not loose `string`), so a stray
// value (e.g. an authMode the page never expects) is a compile error, not a silent test-only shape.
const runtimeConfig = vi.hoisted<{ value: RuntimeConfig }>(() => ({
  value: { authMode: "local", publicBaseUrl: "https://ops.example.com", inferenceMode: "local" },
}));
vi.mock("@/context/RuntimeConfigContext", () => ({
  useRuntimeConfig: () => runtimeConfig.value,
}));

describe("SettingsPage", () => {
  beforeEach(() => {
    changeLocalPassword.mockReset().mockResolvedValue({ ok: true });
    runtimeConfig.value = { authMode: "local", publicBaseUrl: "https://ops.example.com", inferenceMode: "local" };
  });

  it("renders the read-only instance configuration with the env-pinned redeploy note", () => {
    render(<SettingsPage />);
    expect(screen.getByText("Instance configuration")).toBeInTheDocument();
    // The three runtime facts.
    expect(screen.getByTestId("config-auth-mode")).toHaveTextContent(/local password/i);
    expect(screen.getByTestId("config-inference")).toHaveTextContent(/configured endpoint \(local ollama \/v1\)/i);
    expect(screen.getByTestId("config-public-base-url")).toHaveTextContent("https://ops.example.com");
    // The honest note: env-pinned, change via compose/.env + redeploy.
    expect(screen.getByText(/pinned by this instance's environment/i)).toBeInTheDocument();
  });

  it("validates: a too-short new password blocks submit (no API call)", async () => {
    const user = userEvent.setup();
    render(<SettingsPage />);
    await user.type(screen.getByLabelText("Current password"), "current-secret");
    await user.type(screen.getByLabelText("New password"), "short");
    await user.type(screen.getByLabelText("Confirm new password"), "short");
    await user.click(screen.getByTestId("change-password-submit"));
    expect(await screen.findByText(/at least 8 characters/i)).toBeInTheDocument();
    expect(changeLocalPassword).not.toHaveBeenCalled();
  });

  it("validates: a confirm mismatch blocks submit (no API call)", async () => {
    const user = userEvent.setup();
    render(<SettingsPage />);
    await user.type(screen.getByLabelText("Current password"), "current-secret");
    await user.type(screen.getByLabelText("New password"), "a-long-enough-secret");
    await user.type(screen.getByLabelText("Confirm new password"), "different-secret");
    await user.click(screen.getByTestId("change-password-submit"));
    expect(await screen.findByText(/do not match/i)).toBeInTheDocument();
    expect(changeLocalPassword).not.toHaveBeenCalled();
  });

  it("submits a valid change, calls the API with the right body, shows success, clears fields", async () => {
    const user = userEvent.setup();
    render(<SettingsPage />);
    await user.type(screen.getByLabelText("Current password"), "current-secret");
    await user.type(screen.getByLabelText("New password"), "a-long-enough-secret");
    await user.type(screen.getByLabelText("Confirm new password"), "a-long-enough-secret");
    await user.click(screen.getByTestId("change-password-submit"));

    await waitFor(() => {
      expect(changeLocalPassword).toHaveBeenCalledTimes(1);
    });
    expect(changeLocalPassword).toHaveBeenCalledWith(
      { currentPassword: "current-secret", newPassword: "a-long-enough-secret" },
      expect.objectContaining({ signal: expect.anything() }),
    );
    expect(await screen.findByTestId("password-success")).toBeInTheDocument();
    // Fields cleared.
    expect(screen.getByLabelText("Current password")).toHaveValue("");
    expect(screen.getByLabelText("New password")).toHaveValue("");
    expect(screen.getByLabelText("Confirm new password")).toHaveValue("");
  });

  it("maps a wrong-current 403 current_password_incorrect to the inline 'current password is incorrect' error", async () => {
    // S9 review race-1/race-2: wrong-current is now a DISTINCT 403 (not a 401), keyed by CODE.
    changeLocalPassword.mockRejectedValueOnce(
      new ApiError("The current password is incorrect.", 403, "current_password_incorrect"),
    );
    const user = userEvent.setup();
    render(<SettingsPage />);
    await user.type(screen.getByLabelText("Current password"), "wrong-current");
    await user.type(screen.getByLabelText("New password"), "a-long-enough-secret");
    await user.type(screen.getByLabelText("Confirm new password"), "a-long-enough-secret");
    await user.click(screen.getByTestId("change-password-submit"));
    expect(await screen.findByText(/current password is incorrect/i)).toBeInTheDocument();
  });

  it("maps a 400 validation_failed to the field-invalid top-line", async () => {
    changeLocalPassword.mockRejectedValueOnce(new ApiError("Invalid request.", 400, "validation_failed"));
    const user = userEvent.setup();
    render(<SettingsPage />);
    await user.type(screen.getByLabelText("Current password"), "current-secret");
    await user.type(screen.getByLabelText("New password"), "a-long-enough-secret");
    await user.type(screen.getByLabelText("Confirm new password"), "a-long-enough-secret");
    await user.click(screen.getByTestId("change-password-submit"));
    expect(await screen.findByText(/some fields are invalid/i)).toBeInTheDocument();
  });

  it("falls through an unexpected error to the generic top-line alert", async () => {
    changeLocalPassword.mockRejectedValueOnce(new ApiError("Unexpected error in api handler.", 500, "internal_error"));
    const user = userEvent.setup();
    render(<SettingsPage />);
    await user.type(screen.getByLabelText("Current password"), "current-secret");
    await user.type(screen.getByLabelText("New password"), "a-long-enough-secret");
    await user.type(screen.getByLabelText("Confirm new password"), "a-long-enough-secret");
    await user.click(screen.getByTestId("change-password-submit"));
    // The ApiError message is surfaced as the plain top-line (never a trace).
    expect(await screen.findByRole("alert")).toHaveTextContent(/unexpected error in api handler/i);
  });

  it("recovers: a prior error Alert clears on the next valid submit", async () => {
    changeLocalPassword.mockRejectedValueOnce(new ApiError("rate limited", 429, "rate_limited"));
    const user = userEvent.setup();
    render(<SettingsPage />);
    await user.type(screen.getByLabelText("Current password"), "current-secret");
    await user.type(screen.getByLabelText("New password"), "a-long-enough-secret");
    await user.type(screen.getByLabelText("Confirm new password"), "a-long-enough-secret");
    await user.click(screen.getByTestId("change-password-submit"));
    expect(await screen.findByText(/too many attempts/i)).toBeInTheDocument();

    // Next submit succeeds: the error Alert is gone and success shows.
    changeLocalPassword.mockResolvedValueOnce({ ok: true });
    await user.type(screen.getByLabelText("Current password"), "current-secret-2");
    await user.type(screen.getByLabelText("New password"), "a-long-enough-secret");
    await user.type(screen.getByLabelText("Confirm new password"), "a-long-enough-secret");
    await user.click(screen.getByTestId("change-password-submit"));
    expect(await screen.findByTestId("password-success")).toBeInTheDocument();
    expect(screen.queryByText(/too many attempts/i)).not.toBeInTheDocument();
  });

  it("recovers: a success Alert clears when a subsequent submit errors", async () => {
    const user = userEvent.setup();
    render(<SettingsPage />);
    await user.type(screen.getByLabelText("Current password"), "current-secret");
    await user.type(screen.getByLabelText("New password"), "a-long-enough-secret");
    await user.type(screen.getByLabelText("Confirm new password"), "a-long-enough-secret");
    await user.click(screen.getByTestId("change-password-submit"));
    expect(await screen.findByTestId("password-success")).toBeInTheDocument();

    changeLocalPassword.mockRejectedValueOnce(
      new ApiError("The current password is incorrect.", 403, "current_password_incorrect"),
    );
    await user.type(screen.getByLabelText("Current password"), "wrong-current");
    await user.type(screen.getByLabelText("New password"), "a-long-enough-secret");
    await user.type(screen.getByLabelText("Confirm new password"), "a-long-enough-secret");
    await user.click(screen.getByTestId("change-password-submit"));
    expect(await screen.findByText(/current password is incorrect/i)).toBeInTheDocument();
    expect(screen.queryByTestId("password-success")).not.toBeInTheDocument();
  });

  it("guards against double-submit: a second click while in-flight does not fire a second call", async () => {
    // An unresolved promise keeps the submit in-flight (busy), so the second click is a no-op.
    let resolveCall: ((v: unknown) => void) | undefined;
    changeLocalPassword.mockReset().mockReturnValueOnce(
      new Promise((resolve) => {
        resolveCall = resolve;
      }),
    );
    // pointerEventsCheck:0 lets the second click land on the now-disabled (busy) button, so the test
    // proves the IN-CODE busy guard (doSubmit's `if (busy) return`), not merely the disabled attribute.
    const user = userEvent.setup({ pointerEventsCheck: 0 });
    render(<SettingsPage />);
    await user.type(screen.getByLabelText("Current password"), "current-secret");
    await user.type(screen.getByLabelText("New password"), "a-long-enough-secret");
    await user.type(screen.getByLabelText("Confirm new password"), "a-long-enough-secret");

    await user.click(screen.getByTestId("change-password-submit"));
    // The button is now busy/disabled; a second click must NOT fire a second call.
    await user.click(screen.getByTestId("change-password-submit"));
    expect(changeLocalPassword).toHaveBeenCalledTimes(1);

    resolveCall?.({ ok: true });
    expect(await screen.findByTestId("password-success")).toBeInTheDocument();
  });

  it("dismisses the success Alert via its onClose", async () => {
    const user = userEvent.setup();
    render(<SettingsPage />);
    await user.type(screen.getByLabelText("Current password"), "current-secret");
    await user.type(screen.getByLabelText("New password"), "a-long-enough-secret");
    await user.type(screen.getByLabelText("Confirm new password"), "a-long-enough-secret");
    await user.click(screen.getByTestId("change-password-submit"));
    const success = await screen.findByTestId("password-success");
    expect(success).toBeInTheDocument();
    // The success Alert renders a Close button (onClose); clicking it dismisses the Alert.
    await user.click(screen.getByRole("button", { name: /close/i }));
    await waitFor(() => {
      expect(screen.queryByTestId("password-success")).not.toBeInTheDocument();
    });
  });

  it("maps a 429 to a throttle message", async () => {
    changeLocalPassword.mockRejectedValueOnce(new ApiError("rate limited", 429, "rate_limited"));
    const user = userEvent.setup();
    render(<SettingsPage />);
    await user.type(screen.getByLabelText("Current password"), "current-secret");
    await user.type(screen.getByLabelText("New password"), "a-long-enough-secret");
    await user.type(screen.getByLabelText("Confirm new password"), "a-long-enough-secret");
    await user.click(screen.getByTestId("change-password-submit"));
    expect(await screen.findByText(/too many attempts/i)).toBeInTheDocument();
  });

  it("hides the password form off local auth with a clear note", () => {
    runtimeConfig.value = { authMode: "firebase", publicBaseUrl: "", inferenceMode: "hosted" };
    render(<SettingsPage />);
    expect(screen.queryByTestId("change-password-form")).not.toBeInTheDocument();
    expect(screen.getByText(/available only for local-auth/i)).toBeInTheDocument();
  });
});
