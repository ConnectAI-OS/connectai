/**
 * EvidenceRail: the citations block under a live answer (the design system's
 * ask-surface citation treatment, rendered inline beneath the answer rather
 * than in a side rail).
 *
 * Each citation shows its durable DERIVED statement (database.md section 6: the
 * statement itself is the citation) plus a best-effort "view source" breadcrumb
 * pill via ViewSourceLink, which degrades honestly when the live original is
 * gone. Per-source stale health is surfaced in the overlay's freshness meta
 * line (REQ-S2), so it is not duplicated here.
 *
 * PRIVACY: every rendered value is a derived statement or a breadcrumb link.
 *
 * No em dashes (CLAUDE.md).
 */

import ViewSourceLink from "@/components/ViewSourceLink";
import type { QueryAnswer } from "@/services/generated/api-types";

type EvidenceRailProps = {
  answer: QueryAnswer;
};

export default function EvidenceRail({ answer }: EvidenceRailProps) {
  const { citations } = answer;
  if (citations.length === 0) return null;

  return (
    <section className="brain-workbench-cites-block" aria-label="Citations">
      <span className="surface-kicker">Citations</span>
      <div className="brain-workbench-cites">
        {citations.map((citation, index) => (
          <div className="brain-workbench-cite-row" key={index} data-testid={`wb-citation-${index}`}>
            <p className="brain-workbench-cite-text">{citation.statement}</p>
            <span className="brain-workbench-cite">
              <ViewSourceLink breadcrumb={citation.breadcrumb} testId={`wb-citation-source-${index}`} />
            </span>
          </div>
        ))}
      </div>
    </section>
  );
}
