// AnswerCaveat tests (S3b): the load-bearing best-effort caveat banner. Pins the a11y contract from
// the design spec: a static role="note" region, a NON-COLOR trust signal (the "Best-effort answer"
// label text + a decorative aria-hidden glyph), and a stable id so a caller can associate it with the
// answer via aria-describedby. No em dashes (CLAUDE.md).
import { describe, it, expect } from "vitest";
import { render, screen } from "@testing-library/react";

import AnswerCaveat, { ANSWER_CAVEAT_LABEL } from "@/components/AnswerCaveat";

describe("AnswerCaveat", () => {
  it("renders the caveat text inside a static role=note region with the id the caller passes", () => {
    render(<AnswerCaveat caveat="This is a best-effort answer." id="cav-1" />);
    const note = screen.getByRole("note", { name: "Answer caveat" });
    expect(note).toBeInTheDocument();
    expect(note).toHaveAttribute("id", "cav-1");
    // role="note" is STATIC, not a live region that interrupts (must NOT be role="alert").
    expect(screen.queryByRole("alert")).toBeNull();
    expect(note).toHaveTextContent("This is a best-effort answer.");
  });

  it("carries the NON-COLOR trust signal: the literal 'Best-effort answer' label (survives grayscale)", () => {
    render(<AnswerCaveat caveat="x" id="cav-2" />);
    expect(screen.getByText(ANSWER_CAVEAT_LABEL)).toBeInTheDocument();
    expect(ANSWER_CAVEAT_LABEL).toMatch(/best-effort/i);
  });

  it("the warning glyph is decorative (aria-hidden, not focusable) so it is not announced or tabbable", () => {
    const { container } = render(<AnswerCaveat caveat="x" id="cav-3" />);
    const svg = container.querySelector("svg.answer-caveat__glyph");
    expect(svg).not.toBeNull();
    expect(svg).toHaveAttribute("aria-hidden", "true");
    expect(svg).toHaveAttribute("focusable", "false");
  });
});
