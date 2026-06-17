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

function clarifying() {
  return {
    answer: "Which Acme do you mean?",
    options: [
      { ref: "acme-corp", label: "Acme Corp" },
      { ref: "acme-llc", label: "Acme LLC" },
    ],
    citations: [],
    freshness: { label: "as of last sync", pending: false, asOfClock: "", perSource: [] },
    coverage: { earliestCovered: null, backfilling: false },
    declined: false,
    clarifying: true,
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

    expect(screen.getByTestId("provider-indicator")).toHaveTextContent(/configured endpoint/i);

    await userEvent.type(screen.getByTestId("ask-input"), "Did Acme pay?");
    await userEvent.click(screen.getByTestId("ask-submit"));

    expect(await screen.findByTestId("answer-grounded")).toHaveTextContent("invoice 1024");
    // The query carries an AbortController signal (race-3) alongside the question.
    expect(answerQuestion).toHaveBeenCalledWith(
      { question: "Did Acme pay?" },
      expect.objectContaining({ signal: expect.any(AbortSignal) }),
    );
  });

  it("shows the BYO provider indicator when inferenceMode is byo", () => {
    runtimeConfig.value = { authMode: "local", publicBaseUrl: "", inferenceMode: "byo" };
    renderAsk();
    expect(screen.getByTestId("provider-indicator")).toHaveTextContent(/configured endpoint \(BYO\)/i);
  });

  it("shows an unknown indicator when runtime config could not resolve inference mode", () => {
    runtimeConfig.value = { authMode: "local", publicBaseUrl: "", inferenceMode: "unknown" as const };
    renderAsk();
    expect(screen.getByTestId("provider-indicator")).toHaveTextContent(/configured endpoint unknown/i);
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

  // -- test-6: the 'hosted' misconfig indicator names the misconfiguration ------------
  it("names the misconfiguration when inferenceMode is hosted (self-host must not use the gateway)", () => {
    runtimeConfig.value = { authMode: "local", publicBaseUrl: "", inferenceMode: "hosted" };
    renderAsk();
    expect(screen.getByTestId("provider-indicator")).toHaveTextContent(/inference misconfigured/i);
  });

  // -- test-5: clarify-chip resume (last turn interactive, past turns are not) ---------
  it("resumes from a clarify chip on the LAST turn by submitting the option label", async () => {
    answerQuestion.mockResolvedValueOnce(clarifying());
    renderAsk();

    await userEvent.type(screen.getByTestId("ask-input"), "Did Acme pay?");
    await userEvent.click(screen.getByTestId("ask-submit"));

    // The clarify card renders with interactive chips on the last turn.
    const chip = await screen.findByTestId("clarify-option-0");
    expect(chip).toHaveTextContent("Acme Corp");

    // Clicking the chip submits its label as the next turn.
    answerQuestion.mockResolvedValueOnce(grounded());
    await userEvent.click(chip);
    await waitFor(() =>
      expect(answerQuestion).toHaveBeenLastCalledWith(
        { question: "Acme Corp" },
        expect.objectContaining({ signal: expect.any(AbortSignal) }),
      ),
    );
    expect(await screen.findByTestId("answer-grounded")).toBeInTheDocument();
  });

  it("a non-last turn's clarify is display-only (chips not clickable)", async () => {
    // Turn 0 = clarify; then resolve turn 1 grounded so the clarify is no longer last.
    answerQuestion.mockResolvedValueOnce(clarifying());
    renderAsk();
    await userEvent.type(screen.getByTestId("ask-input"), "Did Acme pay?");
    await userEvent.click(screen.getByTestId("ask-submit"));
    await screen.findByTestId("clarify-option-0");

    // Resume to a grounded turn so the clarify card is now a PAST (non-last) turn.
    answerQuestion.mockResolvedValueOnce(grounded());
    await userEvent.click(screen.getByTestId("clarify-option-0"));
    await screen.findByTestId("answer-grounded");

    const callsBefore = answerQuestion.mock.calls.length;
    // The original (now non-last) clarify chip is display-only: clicking is a no-op.
    const pastChip = screen.getByTestId("clarify-option-0");
    await userEvent.click(pastChip);
    expect(answerQuestion.mock.calls.length).toBe(callsBefore);
  });

  it("guards concurrent submits: a second submit while busy is ignored", async () => {
    // Hold the first answer open so the page stays busy.
    let release: () => void = () => undefined;
    answerQuestion.mockImplementationOnce(
      () => new Promise((resolve) => { release = () => resolve(grounded()); }),
    );
    renderAsk();

    await userEvent.type(screen.getByTestId("ask-input"), "first question");
    await userEvent.click(screen.getByTestId("ask-submit"));
    // The submit button is disabled while busy, blocking a concurrent submit.
    await waitFor(() => expect(screen.getByTestId("ask-submit")).toBeDisabled());
    expect(answerQuestion).toHaveBeenCalledTimes(1);

    release();
    await screen.findByTestId("answer-grounded");
    expect(answerQuestion).toHaveBeenCalledTimes(1);
  });
});
