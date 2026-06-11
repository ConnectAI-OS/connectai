/**
 * InferenceStep tests (S7 verification, REQ-O3 / REQ-S2; AC-5). Drives the inference step in
 * isolation against a mocked generated client:
 *   - local mode with a MISSING model renders a Download action; clicking it posts the pull and the
 *     subsequent poll shows "pulling" with progress, then "present" + ready.
 *   - the "ready to query" indicator is gated until every required model is present.
 *   - byo / hosted modes show the endpoint and need no pull (ready immediately).
 *
 * No em dashes (CLAUDE.md).
 */

import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";

import InferenceStep from "@/features/setup/steps/InferenceStep";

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
    expect(screen.getByText(/your own hosted inference endpoint/i)).toBeInTheDocument();
    expect(screen.queryByTestId("download-chat")).not.toBeInTheDocument();
  });
});
