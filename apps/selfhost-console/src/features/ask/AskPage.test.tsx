/**
 * AskPage tests (S8 verification, TASK-11; REQ-U4/E5, AC-5). Drives the page with a
 * mocked generated client + a mocked runtime config:
 *   - a submit posts answerQuestion and renders the grounded answer via AnswerView;
 *   - the PROVIDER INDICATOR reflects inferenceMode (local / byo), the AC-5 surface;
 *   - a `declined` answer renders the decline texture (a render, NOT a toast);
 *   - an ApiError (e.g. inference unavailable) renders the error toast.
 *
 * No em dashes (CLAUDE.md).
 */

import { describe, it, expect, vi, beforeEach } from "vitest";
import { render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { MemoryRouter } from "react-router-dom";

import AskPage from "@/features/ask/AskPage";
import { ApiError } from "@/services/api";

const answerQuestion = vi.fn();
vi.mock("@/services/generated/api-client", () => ({
  answerQuestion: (...a: unknown[]) => answerQuestion(...a),
}));

const runtimeConfig = vi.hoisted(() => ({
  value: { authMode: "local", publicBaseUrl: "", inferenceMode: "local" as string },
}));
vi.mock("@/context/RuntimeConfigContext", () => ({
  useRuntimeConfig: () => runtimeConfig.value,
}));

function grounded() {
  return {
    answer: "Acme paid invoice 1024 on June 3.",
    citations: [],
    freshness: { label: "as of last sync", pending: false, asOfClock: "", perSource: [] },
    coverage: { earliestCovered: null, backfilling: false },
    declined: false,
  };
}

function declined() {
  return {
    answer: "",
    citations: [],
    freshness: { label: "as of last sync", pending: false, asOfClock: "", perSource: [] },
    coverage: { earliestCovered: null, backfilling: false },
    declined: true,
    reason: "no-grounding",
  };
}

function renderAsk() {
  return render(
    <MemoryRouter>
      <AskPage />
    </MemoryRouter>,
  );
}

describe("AskPage", () => {
  beforeEach(() => {
    answerQuestion.mockReset();
    runtimeConfig.value = { authMode: "local", publicBaseUrl: "", inferenceMode: "local" };
  });

  it("posts the question and renders the grounded answer with the local provider indicator (AC-5)", async () => {
    answerQuestion.mockResolvedValue(grounded());
    renderAsk();

    expect(screen.getByTestId("provider-indicator")).toHaveTextContent(/local Ollama/i);

    await userEvent.type(screen.getByTestId("ask-input"), "Did Acme pay?");
    await userEvent.click(screen.getByTestId("ask-submit"));

    expect(await screen.findByTestId("answer-grounded")).toHaveTextContent("invoice 1024");
    expect(answerQuestion).toHaveBeenCalledWith({ question: "Did Acme pay?" });
  });

  it("shows the BYO provider indicator when inferenceMode is byo", () => {
    runtimeConfig.value = { authMode: "local", publicBaseUrl: "", inferenceMode: "byo" };
    renderAsk();
    expect(screen.getByTestId("provider-indicator")).toHaveTextContent(/BYO/i);
  });

  it("renders a declined answer as a texture, not a toast", async () => {
    answerQuestion.mockResolvedValue(declined());
    renderAsk();
    await userEvent.type(screen.getByTestId("ask-input"), "anything");
    await userEvent.click(screen.getByTestId("ask-submit"));
    expect(await screen.findByTestId("answer-declined")).toBeInTheDocument();
    expect(screen.queryByTestId("ask-error-toast")).not.toBeInTheDocument();
  });

  it("surfaces an ApiError (inference unavailable) as a toast", async () => {
    answerQuestion.mockRejectedValue(new ApiError("Inference provider (local) is not responding", 503, "inference_unavailable"));
    renderAsk();
    await userEvent.type(screen.getByTestId("ask-input"), "anything");
    await userEvent.click(screen.getByTestId("ask-submit"));
    await waitFor(() => expect(screen.getByTestId("ask-error-toast")).toHaveTextContent(/not responding/i));
  });
});
