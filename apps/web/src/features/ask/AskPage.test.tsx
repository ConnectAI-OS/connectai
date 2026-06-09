// AskPage S4 clarify wiring: a clarify answer renders chips; clicking one resumes by submitting its
// label (POST /query again); once a resume turn exists, the prior clarify is display-only so an old
// chip cannot fire a spurious turn. No em dashes (CLAUDE.md).
import { describe, it, expect, vi, beforeEach } from "vitest";
import { screen, act, fireEvent } from "@testing-library/react";

import AskPage from "@/features/ask/AskPage";
import type { QueryAnswer } from "@/services/generated/api-types";
import { renderWithProviders } from "@/test/render";

const { answerQuestionMock } = vi.hoisted(() => ({ answerQuestionMock: vi.fn() }));
vi.mock("@/services/generated/api-client", () => ({ answerQuestion: answerQuestionMock }));

const freshness: QueryAnswer["freshness"] = { label: "as of last sync", pending: false, asOfClock: "2026-06-09T00:00:00.000Z", perSource: [] };
const coverage: QueryAnswer["coverage"] = { earliestCovered: null, backfilling: false };

function clarify(): QueryAnswer {
  return { answer: "Which Acme do you mean, Acme Corp or Acme LLC?", citations: [], freshness, coverage, declined: false, clarifying: true, options: [{ label: "Acme Corp", ref: "corp" }, { label: "Acme LLC", ref: "llc" }] };
}
function grounded(text: string): QueryAnswer {
  return { answer: text, citations: [], freshness, coverage, declined: false };
}

beforeEach(() => answerQuestionMock.mockReset());

describe("AskPage clarify (S4)", () => {
  async function ask(q: string): Promise<void> {
    fireEvent.change(screen.getByLabelText(/ask a question/i), { target: { value: q } });
    await act(async () => {
      fireEvent.submit(screen.getByLabelText(/ask a question/i).closest("form")!);
    });
  }

  it("renders a clarify as chips and resumes by submitting the chosen chip label", async () => {
    answerQuestionMock.mockResolvedValueOnce(clarify());
    await act(async () => {
      renderWithProviders(<AskPage />);
    });
    await ask("who owns the Acme account?");

    expect(screen.getByTestId("answer-clarify-card")).toBeInTheDocument();
    expect(screen.queryByTestId("answer-grounded")).not.toBeInTheDocument();
    expect(screen.getByRole("button", { name: /choose acme corp/i })).toBeInTheDocument();

    answerQuestionMock.mockResolvedValueOnce(grounded("The Acme Corp account is owned by Dana Lee."));
    await act(async () => {
      fireEvent.click(screen.getByTestId("clarify-option-0"));
    });
    // The chip resumed by submitting its LABEL as a new /query.
    expect(answerQuestionMock).toHaveBeenLastCalledWith({ question: "Acme Corp" });
    expect(screen.getByTestId("answer-grounded")).toHaveTextContent("Dana Lee");
  });

  it("once a resume turn exists, the prior clarify is display-only (no spurious resume from an old chip)", async () => {
    answerQuestionMock.mockResolvedValueOnce(clarify());
    await act(async () => {
      renderWithProviders(<AskPage />);
    });
    await ask("who owns the Acme account?");
    answerQuestionMock.mockResolvedValueOnce(grounded("Dana Lee owns it."));
    await act(async () => {
      fireEvent.click(screen.getByTestId("clarify-option-1"));
    });

    // Turn 0's clarify is no longer the last turn: its chip is rendered but not interactive.
    expect(screen.getByTestId("clarify-option-0")).toHaveTextContent("Acme Corp");
    expect(screen.queryByRole("button", { name: /choose acme corp/i })).not.toBeInTheDocument();
    expect(answerQuestionMock).toHaveBeenCalledTimes(2); // the opening ask + the one resume, never a third
  });

  it("does NOT start a second submit while a turn is in flight (the busy guard)", async () => {
    let resolveFirst!: (a: QueryAnswer) => void;
    answerQuestionMock.mockReturnValueOnce(new Promise<QueryAnswer>((r) => { resolveFirst = r; }));
    await act(async () => {
      renderWithProviders(<AskPage />);
    });
    await ask("first question"); // turn 1 is now in flight (the promise is unresolved)
    expect(answerQuestionMock).toHaveBeenCalledTimes(1);

    // A second submit WHILE busy must be swallowed (the chip path bypasses the disabled button).
    fireEvent.change(screen.getByLabelText(/ask a question/i), { target: { value: "second question" } });
    await act(async () => {
      fireEvent.submit(screen.getByLabelText(/ask a question/i).closest("form")!);
    });
    expect(answerQuestionMock).toHaveBeenCalledTimes(1); // still one: the busy guard blocked the second

    await act(async () => {
      resolveFirst(grounded("Answered the first."));
    });
    expect(screen.getByTestId("answer-grounded")).toHaveTextContent("Answered the first.");
  });
});
