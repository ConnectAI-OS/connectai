/**
 * AnswerCaveat (S3b): the load-bearing best-effort caveat banner shown above a best-effort-with-caveat
 * answer (founder decision D1). Framework-neutral (a plain role="note" div + a CSS class) so the SAME
 * markup renders on BOTH answer surfaces (AnswerView /ask, the MUI surface; QueryWorkbench /brain, the
 * CSS-class surface) and they cannot drift. See planning/specs/query-usability-redirection/S3_CAVEAT_DESIGN.md.
 *
 * Accessibility (the design spec a11y checklist):
 *   - NON-COLOR trust signal: the literal text label "Best-effort answer" + a warning-triangle glyph
 *     (a shape), so the meaning survives grayscale / color-blindness; the amber color is reinforcement only.
 *   - role="note" (a STATIC region, NOT a live region that interrupts) + aria-label "Answer caveat".
 *   - placed BEFORE the answer in DOM order (announced first), and the answer element references it via
 *     aria-describedby={id} (the caller passes the same id) so a screen reader announces the caveat as the
 *     answer's description.
 *   - non-interactive (no tab stop); contrast is handled by the themed .answer-caveat CSS (light + dark).
 */
export const ANSWER_CAVEAT_LABEL = "Best-effort answer";

export default function AnswerCaveat({ caveat, id }: { caveat: string; id: string }) {
  return (
    <div className="answer-caveat" role="note" aria-label="Answer caveat" id={id} data-testid="answer-caveat">
      <svg
        className="answer-caveat__glyph"
        viewBox="0 0 24 24"
        width="18"
        height="18"
        aria-hidden="true"
        focusable="false"
      >
        <path d="M12 3 L22 20 H2 Z" fill="none" stroke="currentColor" strokeWidth="2" strokeLinejoin="round" />
        <line x1="12" y1="10" x2="12" y2="14" stroke="currentColor" strokeWidth="2" strokeLinecap="round" />
        <circle cx="12" cy="17" r="1.1" fill="currentColor" />
      </svg>
      <div className="answer-caveat__body">
        <strong className="answer-caveat__label">{ANSWER_CAVEAT_LABEL}</strong>{" "}
        <span className="answer-caveat__text">{caveat}</span>
      </div>
    </div>
  );
}
