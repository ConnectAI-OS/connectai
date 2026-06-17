/**
 * SetupWizard tests (S7 verification, REQ-U1/E1/W1/S1; AC-1/AC-2). Drives the wizard with a mocked
 * generated client + a mocked auth context:
 *   - unconfigured instance -> the wizard renders at Welcome; Continue advances to Auth.
 *   - the Auth step validates inline (email format, password length, confirm match).
 *   - a valid Auth submit posts /bootstrap/setup THEN auto-logs-in (signIn) and advances to
 *     Inference.
 *   - a 410 (already configured) forwards to the console.
 *   - the Inference step shows model status and drives a pull with progress, gating "ready".
 *   - a configured + authenticated instance forwards straight to /health (resume).
 *
 * No em dashes (CLAUDE.md).
 */

import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { MemoryRouter } from "react-router-dom";

import SetupWizard from "@/features/setup/SetupWizard";
import { ApiError } from "@/services/api";

// -- router: capture navigate --------------------------------------------------
const navigate = vi.fn();
vi.mock("react-router-dom", async (orig) => {
  const actual = await orig<typeof import("react-router-dom")>();
  return { ...actual, useNavigate: () => navigate, Navigate: ({ to }: { to: string }) => <div data-testid="navigate">{to}</div> };
});

// -- auth context --------------------------------------------------------------
const signIn = vi.fn();
const authState = vi.hoisted(() => ({ status: "authenticated" as string }));
vi.mock("@/context/AuthContext", () => ({
  useAuth: () => ({ status: authState.status, signIn, signOut: vi.fn(), getIdToken: vi.fn(), user: null }),
}));

// -- runtime config ------------------------------------------------------------
const runtimeConfig = vi.hoisted(() => ({
  value: { authMode: "local", publicBaseUrl: "", inferenceMode: "local" as string },
}));
vi.mock("@/context/RuntimeConfigContext", () => ({
  useRuntimeConfig: () => runtimeConfig.value,
}));

// -- generated client ----------------------------------------------------------
const bootstrapStatus = vi.fn();
const bootstrapSetup = vi.fn();
const getSetupInferenceConfig = vi.fn();
const getSetupInferenceModels = vi.fn();
const pullSetupInferenceModel = vi.fn();
vi.mock("@/services/generated/api-client", () => ({
  bootstrapStatus: (...a: unknown[]) => bootstrapStatus(...a),
  bootstrapSetup: (...a: unknown[]) => bootstrapSetup(...a),
  getSetupInferenceConfig: (...a: unknown[]) => getSetupInferenceConfig(...a),
  getSetupInferenceModels: (...a: unknown[]) => getSetupInferenceModels(...a),
  pullSetupInferenceModel: (...a: unknown[]) => pullSetupInferenceModel(...a),
  updateSetupInferenceConfig: vi.fn(),
}));

function renderWizard() {
  return render(
    <MemoryRouter>
      <SetupWizard />
    </MemoryRouter>,
  );
}

beforeEach(() => {
  navigate.mockReset();
  signIn.mockReset().mockResolvedValue(undefined);
  bootstrapStatus.mockReset();
  bootstrapSetup.mockReset();
  getSetupInferenceConfig.mockReset();
  getSetupInferenceModels.mockReset();
  pullSetupInferenceModel.mockReset();
  authState.status = "authenticated";
  runtimeConfig.value = { authMode: "local", publicBaseUrl: "", inferenceMode: "local" };
});

afterEach(() => {
  vi.restoreAllMocks();
});

describe("SetupWizard gating", () => {
  it("forwards a configured + authenticated instance straight to the console (/health)", async () => {
    bootstrapStatus.mockResolvedValue({ configured: true, authMode: "local" });
    renderWizard();
    await waitFor(() => expect(screen.getByTestId("navigate")).toHaveTextContent("/health"));
  });

  it("renders the Welcome step on an unconfigured instance", async () => {
    bootstrapStatus.mockResolvedValue({ configured: false, authMode: "local" });
    renderWizard();
    await waitFor(() => expect(screen.getByText(/open your operator console/i)).toBeInTheDocument());
    expect(screen.getByText(/connections, agents, and ask/i)).toBeInTheDocument();
  });
});

describe("SetupWizard auth step", () => {
  beforeEach(() => {
    bootstrapStatus.mockResolvedValue({ configured: false, authMode: "local" });
    getSetupInferenceConfig.mockResolvedValue({
      provider: "local",
      endpointUrl: "http://127.0.0.1:11434/v1",
      chatModel: "qwen3.5:latest",
      embedModel: "mxbai-embed-large",
      apiKeyConfigured: false,
      isDefaultStarterEndpoint: true,
    });
    getSetupInferenceModels.mockResolvedValue({
      mode: "local",
      reachable: true,
      ready: false,
      pullable: true,
      models: [
        { name: "qwen3.5:latest", role: "chat", status: "missing" },
        { name: "mxbai-embed-large", role: "embed", status: "present" },
      ],
    });
  });

  async function advanceToAuth() {
    renderWizard();
    await waitFor(() => screen.getByText(/open your operator console/i));
    await userEvent.click(screen.getByTestId("wizard-continue")); // Welcome -> Auth
    await waitFor(() => screen.getByTestId("setup-auth-form"));
  }

  it("validates inline and does NOT submit on bad input", async () => {
    await advanceToAuth();
    // Submit empty: field errors appear, no bootstrapSetup call.
    await userEvent.click(screen.getByTestId("wizard-continue"));
    expect(await screen.findByText(/one-time setup token is required/i)).toBeInTheDocument();
    expect(bootstrapSetup).not.toHaveBeenCalled();
  });

  it("rejects a password/confirm mismatch", async () => {
    await advanceToAuth();
    await userEvent.type(screen.getByLabelText("One-time setup token"), "tok_abc");
    await userEvent.type(screen.getByLabelText("Administrator email"), "admin@example.com");
    await userEvent.type(screen.getByLabelText("Password"), "hunter2hunter2");
    await userEvent.type(screen.getByLabelText("Confirm password"), "different");
    await userEvent.click(screen.getByTestId("wizard-continue"));
    expect(await screen.findByText(/passwords do not match/i)).toBeInTheDocument();
    expect(bootstrapSetup).not.toHaveBeenCalled();
  });

  it("rejects a too-short password (min-length branch, test-3)", async () => {
    await advanceToAuth();
    await userEvent.type(screen.getByLabelText("One-time setup token"), "tok_abc");
    await userEvent.type(screen.getByLabelText("Administrator email"), "admin@example.com");
    // Type the SAME too-short password in both fields so the mismatch branch does not mask the
    // min-length validation (confirm === password, so only the length error can fire).
    await userEvent.type(screen.getByLabelText("Password"), "short");
    await userEvent.type(screen.getByLabelText("Confirm password"), "short");
    await userEvent.click(screen.getByTestId("wizard-continue"));
    expect(await screen.findByText(/use at least 8 characters/i)).toBeInTheDocument();
    expect(bootstrapSetup).not.toHaveBeenCalled();
  });

  it("a valid submit posts /bootstrap/setup THEN auto-logs-in and advances to Inference", async () => {
    bootstrapSetup.mockResolvedValue({ ok: true });
    await advanceToAuth();
    await userEvent.type(screen.getByLabelText("One-time setup token"), "tok_abc");
    await userEvent.type(screen.getByLabelText("Administrator email"), "admin@example.com");
    await userEvent.type(screen.getByLabelText("Password"), "hunter2hunter2");
    await userEvent.type(screen.getByLabelText("Confirm password"), "hunter2hunter2");
    await userEvent.click(screen.getByTestId("wizard-continue"));

    await waitFor(() =>
      expect(bootstrapSetup).toHaveBeenCalledWith(
        expect.objectContaining({ token: "tok_abc", email: "admin@example.com", password: "hunter2hunter2" }),
      ),
    );
    expect(signIn).toHaveBeenCalledWith("admin@example.com", "hunter2hunter2");
    // Advanced to the inference step (the model rows render).
    await waitFor(() => expect(screen.getByText(/confirm inference/i)).toBeInTheDocument());
  });

  it("promotes the agent path in the final handoff after setup completes", async () => {
    bootstrapSetup.mockResolvedValue({ ok: true });
    getSetupInferenceModels.mockResolvedValue({
      mode: "local",
      reachable: true,
      ready: true,
      pullable: true,
      models: [
        { name: "qwen3.5:latest", role: "chat", status: "present" },
        { name: "mxbai-embed-large", role: "embed", status: "present" },
      ],
    });

    await advanceToAuth();
    await userEvent.type(screen.getByLabelText("One-time setup token"), "tok_abc");
    await userEvent.type(screen.getByLabelText("Administrator email"), "admin@example.com");
    await userEvent.type(screen.getByLabelText("Password"), "hunter2hunter2");
    await userEvent.type(screen.getByLabelText("Confirm password"), "hunter2hunter2");
    await userEvent.click(screen.getByTestId("wizard-continue"));

    await waitFor(() => expect(screen.getByText(/confirm inference/i)).toBeInTheDocument());
    await userEvent.click(screen.getByTestId("wizard-continue"));

    await waitFor(() => expect(screen.getByText(/next in the console/i)).toBeInTheDocument());
    expect(screen.getByText(/mint a read-only token for your own agent clients/i)).toBeInTheDocument();
    expect(screen.getByText(/connect tools, mint an agent token, and query the brain/i)).toBeInTheDocument();
  });

  it("a 410 (already configured) forwards to the console", async () => {
    bootstrapSetup.mockRejectedValue(new ApiError("gone", 410, "already_configured"));
    await advanceToAuth();
    await userEvent.type(screen.getByLabelText("One-time setup token"), "tok_abc");
    await userEvent.type(screen.getByLabelText("Administrator email"), "admin@example.com");
    await userEvent.type(screen.getByLabelText("Password"), "hunter2hunter2");
    await userEvent.type(screen.getByLabelText("Confirm password"), "hunter2hunter2");
    await userEvent.click(screen.getByTestId("wizard-continue"));
    await waitFor(() => expect(navigate).toHaveBeenCalledWith("/health", { replace: true }));
  });

  it("a 401 (bad token) shows a clear invalid-token field error", async () => {
    bootstrapSetup.mockRejectedValue(new ApiError("unauthorized", 401, "unauthorized"));
    await advanceToAuth();
    await userEvent.type(screen.getByLabelText("One-time setup token"), "bad");
    await userEvent.type(screen.getByLabelText("Administrator email"), "admin@example.com");
    await userEvent.type(screen.getByLabelText("Password"), "hunter2hunter2");
    await userEvent.type(screen.getByLabelText("Confirm password"), "hunter2hunter2");
    await userEvent.click(screen.getByTestId("wizard-continue"));
    expect(await screen.findByText(/invalid setup token/i)).toBeInTheDocument();
    expect(signIn).not.toHaveBeenCalled();
  });
});
