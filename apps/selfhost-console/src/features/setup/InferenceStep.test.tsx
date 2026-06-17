/**
 * InferenceStep tests (S7 verification, REQ-O3 / REQ-S2; AC-5). Drives the inference step in
 * isolation against a mocked generated client:
 *   - local mode with a MISSING model renders a Download action; clicking it posts the pull and the
 *     subsequent poll shows "pulling" with progress, then "present" + ready.
 *   - the "ready to query" indicator is gated until every required model is present.
 *   - byo / hosted modes show the configured endpoint and need no pull (ready immediately).
 *
 * No em dashes (CLAUDE.md).
 */

import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { render, screen, waitFor, fireEvent, act } from "@testing-library/react";
import userEvent from "@testing-library/user-event";

import InferenceStep from "@/features/setup/steps/InferenceStep";
import { ApiError } from "@/services/api";

// Mirrors the component's POLL_MS (the ~1.5s GET poll cadence while anything is pulling).
const POLL_MS = 1500;

const getSetupInferenceModels = vi.fn();
const pullSetupInferenceModel = vi.fn();
vi.mock("@/services/generated/api-client", () => ({
  getSetupInferenceModels: (...a: unknown[]) => getSetupInferenceModels(...a),
  pullSetupInferenceModel: (...a: unknown[]) => pullSetupInferenceModel(...a),
}));

beforeEach(() => {
  getSetupInferenceModels.mockReset();
  pullSetupInferenceModel.mockReset();
});

afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
});

describe("InferenceStep (local Ollama)", () => {
  it("shows model status, gates ready, drives a pull with progress to present", async () => {
    const onReadyChange = vi.fn();
    // Sequence of GET results the component sees: missing -> pulling 40% -> present (+ready).
    getSetupInferenceModels
      .mockResolvedValueOnce({
        mode: "local",
        reachable: true,
        ready: false,
        pullable: true,
        models: [
          { name: "qwen3.5:latest", role: "chat", status: "missing" },
          { name: "mxbai-embed-large", role: "embed", status: "present" },
        ],
      })
      .mockResolvedValueOnce({
        mode: "local",
        reachable: true,
        ready: false,
        pullable: true,
        models: [
          { name: "qwen3.5:latest", role: "chat", status: "pulling", progressPct: 40 },
          { name: "mxbai-embed-large", role: "embed", status: "present" },
        ],
      })
      .mockResolvedValue({
        mode: "local",
        reachable: true,
        ready: true,
        pullable: true,
        models: [
          { name: "qwen3.5:latest", role: "chat", status: "present" },
          { name: "mxbai-embed-large", role: "embed", status: "present" },
        ],
      });
    pullSetupInferenceModel.mockResolvedValue({ model: "qwen3.5:latest", status: "pulling" });

    render(<InferenceStep onReadyChange={onReadyChange} />);

    // Initial load: the chat model is missing (a Download action) and not ready.
    await waitFor(() => expect(screen.getByTestId("download-chat")).toBeInTheDocument());
    expect(screen.getByTestId("ready-indicator")).toHaveTextContent(/not ready/i);
    expect(onReadyChange).toHaveBeenCalledWith(false);

    // Click Download: posts the pull, then the refresh shows "pulling" + 40%.
    await userEvent.click(screen.getByTestId("download-chat"));
    expect(pullSetupInferenceModel).toHaveBeenCalledWith({ model: "qwen3.5:latest" });
    await waitFor(() => expect(screen.getByText(/40%/)).toBeInTheDocument());

    // The poll eventually reports present + ready (the third GET resolves ready:true).
    await waitFor(() => expect(onReadyChange).toHaveBeenCalledWith(true), { timeout: 4000 });
    await waitFor(() => expect(screen.getByTestId("ready-indicator")).toHaveTextContent(/ready to query/i));
  });
});

describe("InferenceStep (pull-error branch, test-1)", () => {
  it("a rejected pull renders the unreachable alert, keeps the Download (rollback), and clears pulling", async () => {
    const onReadyChange = vi.fn();
    // The GET always reports the chat model missing (the pull POST is the thing that fails, so the
    // server never advances it to pulling/present).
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
    // The pull POST itself rejects with the NAMED inference_unreachable ApiError (400).
    pullSetupInferenceModel.mockRejectedValue(
      new ApiError("Ollama is not reachable; cannot start the model download.", 400, "inference_unreachable"),
    );

    render(<InferenceStep onReadyChange={onReadyChange} />);

    await waitFor(() => expect(screen.getByTestId("download-chat")).toBeInTheDocument());

    await userEvent.click(screen.getByTestId("download-chat"));
    expect(pullSetupInferenceModel).toHaveBeenCalledWith({ model: "qwen3.5:latest" });

    // The role='alert' pull error renders with the mapped, friendly message.
    await waitFor(() =>
      expect(screen.getByRole("alert")).toHaveTextContent(/Ollama is not reachable/i),
    );

    // Rollback: the Download action remains AND is re-enabled (pullingNames cleared, race-5 + race-4).
    const downloadBtn = screen.getByTestId("download-chat");
    expect(downloadBtn).toBeInTheDocument();
    expect(downloadBtn).not.toBeDisabled();
  });
});

describe("InferenceStep (in-flight-pull poll race, race-7)", () => {
  it("a poll tick while the pull POST is still in flight does NOT prune the optimistic pulling state", async () => {
    vi.useFakeTimers();
    const onReadyChange = vi.fn();

    // The GET ALWAYS reports the chat model 'missing' during this window: it models the server
    // pre-handshake state (the registry slot is not yet observable while the POST handshake is in
    // flight). The optimistic name must survive a poll tick that reads this 'missing'.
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

    // The pull POST stays PENDING past the 1500ms poll interval: while it is in flight the client
    // must keep the model 'pulling' (Download disabled) even though GET reports 'missing'.
    let resolvePull!: (v: { model: string; status: string }) => void;
    pullSetupInferenceModel.mockReturnValue(
      new Promise((res) => {
        resolvePull = res;
      }),
    );

    // fireEvent (not userEvent) so the click is synchronous under fake timers: userEvent's internal
    // async waits deadlock against a frozen clock.
    render(<InferenceStep onReadyChange={onReadyChange} />);

    // Initial load resolves: the chat model is missing (a Download action). Flush the initial
    // refresh()'s microtasks.
    await act(async () => {
      await Promise.resolve();
    });
    expect(screen.getByTestId("download-chat")).toBeInTheDocument();

    // Click Download. handleDownload sets the optimistic 'pulling' flag and awaits the (pending) POST.
    fireEvent.click(screen.getByTestId("download-chat"));
    expect(pullSetupInferenceModel).toHaveBeenCalledWith({ model: "qwen3.5:latest" });

    // The optimistic 'pulling' UI is up immediately and Download is disabled.
    expect(screen.getByTestId("download-chat")).toBeDisabled();

    // Advance PAST the poll interval so a poll tick fires WHILE the POST is still pending. The tick
    // reads GET -> 'missing'. The in-flight exemption must keep the optimistic name from being pruned.
    await act(async () => {
      await vi.advanceTimersByTimeAsync(POLL_MS + 100);
    });

    // Assert: the optimistic name was NOT pruned. The Download button stays DISABLED (the in-flight
    // exemption keeps it in pullingNames despite the GET reporting 'missing'), so a poll tick during
    // the POST handshake cannot re-enable Download (no double-POST) nor stop the poll. The button is
    // still present (the row's server status is 'missing', so the optimistic flag is the only thing
    // pinning it disabled), which is exactly the behavior the prune would have broken.
    expect(screen.getByTestId("download-chat")).toBeInTheDocument();
    expect(screen.getByTestId("download-chat")).toBeDisabled();

    // Clean up the pending POST so the act() queue drains without a dangling promise warning.
    await act(async () => {
      resolvePull({ model: "qwen3.5:latest", status: "pulling" });
      await Promise.resolve();
    });
  });
});

describe("InferenceStep (loadError branch, test-2)", () => {
  it("an initial-load failure shows the error alert (no persistent spinner) and Retry recovers", async () => {
    const onReadyChange = vi.fn();
    // First GET (initial load) rejects; the second (the Retry) succeeds and renders the models.
    getSetupInferenceModels
      .mockRejectedValueOnce(new ApiError("Could not read inference status.", 500, "internal_error"))
      .mockResolvedValue({
        mode: "local",
        reachable: true,
        ready: false,
        pullable: true,
        models: [
          { name: "qwen3.5:latest", role: "chat", status: "missing" },
          { name: "mxbai-embed-large", role: "embed", status: "present" },
        ],
      });

    render(<InferenceStep onReadyChange={onReadyChange} />);

    // The error alert renders.
    await waitFor(() => expect(screen.getByRole("alert")).toHaveTextContent(/Could not read inference status/i));
    // The loading spinner does NOT persist (the "Checking your inference configuration..." shell is gone).
    expect(screen.queryByText(/Checking your inference configuration/i)).not.toBeInTheDocument();
    // No model rows yet (the load failed).
    expect(screen.queryByTestId("download-chat")).not.toBeInTheDocument();

    // Retry: the second GET succeeds, the alert clears, and the models render.
    await userEvent.click(screen.getByTestId("load-retry"));
    await waitFor(() => expect(screen.getByTestId("download-chat")).toBeInTheDocument());
    expect(screen.queryByText(/Could not read inference status/i)).not.toBeInTheDocument();
  });
});

describe("InferenceStep (byo / hosted)", () => {
  it("byo mode shows the endpoint and is ready with no model rows", async () => {
    const onReadyChange = vi.fn();
    getSetupInferenceModels.mockResolvedValue({
      mode: "byo",
      reachable: true,
      detail: "bring-your-own hosted endpoint configured (llm.example.com)",
      ready: true,
      pullable: false,
      models: [],
    });
    render(<InferenceStep onReadyChange={onReadyChange} />);
    await waitFor(() => expect(onReadyChange).toHaveBeenCalledWith(true));
    expect(screen.getByText(/configured OpenAI-compatible inference endpoint/i)).toBeInTheDocument();
    expect(screen.queryByTestId("download-chat")).not.toBeInTheDocument();
  });
});
