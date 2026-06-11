// AnswerPanel caveat tests (S3b): the /brain answer surface must render the best-effort caveat banner
// the same way /ask (AnswerView) does, so the two surfaces cannot drift (S0 converged them for exactly
// this reason). No em dashes (CLAUDE.md).
import { describe, it, expect } from "vitest";
import { render, screen } from "@testing-library/react";

import { AnswerPanel } from "@/features/brain/QueryWorkbench";
import type { QueryAnswer } from "@/services/generated/api-types";

const base = {
  freshness: { label: "as of now", pending: false, asOfClock: "2026-06-11T00:00:00.000Z", perSource: [] },
  coverage: { earliestCovered: null, backfilling: false },
  declined: false as const,
};

describe("AnswerPanel (/brain) caveat", () => {
  it("renders the caveat banner and associates it with the answer paragraph via aria-describedby", () => {
    const answer: QueryAnswer = {
      ...base,
      answer: "Best-effort: there was a database outage.",
      caveat: "Heads up: this is a best-effort answer from limited information.",
      citations: [],
    };
    render(<AnswerPanel answer={answer} />);
    const note = screen.getByRole("note", { name: "Answer caveat" });
    expect(note).toHaveTextContent(/best-effort answer/i);
    const body = screen.getByText(/there was a database outage/);
    expect(body).toHaveAttribute("aria-describedby", note.getAttribute("id"));
    // DOM ORDER: caveat precedes the answer paragraph (announced FIRST), matching /ask.
    expect(note.compareDocumentPosition(body) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
  });

  it("a confident answer (no caveat) renders NO caveat banner", () => {
    const answer: QueryAnswer = {
      ...base,
      answer: "The board meeting is on the 15th.",
      citations: [],
    };
    render(<AnswerPanel answer={answer} />);
    expect(screen.queryByTestId("answer-caveat")).toBeNull();
    expect(screen.getByText(/board meeting is on the 15th/)).not.toHaveAttribute("aria-describedby");
  });
});
