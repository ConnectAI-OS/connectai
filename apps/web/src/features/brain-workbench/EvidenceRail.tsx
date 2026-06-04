/**
 * EvidenceRail: the overlay's evidence column, fed entirely by one live
 * QueryAnswer.
 *
 *   - Citations (the durable derived statement + a best-effort "view source"
 *     breadcrumb via ViewSourceLink, which degrades honestly when the live
 *     original is gone: database.md section 6).
 *   - Per-source freshness health: one row per contributing source, flagged
 *     stale when actionRequired (REQ-S2: never present stale as current).
 *
 * PRIVACY: every rendered value is a derived statement or a breadcrumb link.
 * No raw subjects / bodies / names / addresses.
 *
 * No em dashes (CLAUDE.md).
 */

import ViewSourceLink from "@/components/ViewSourceLink";
import { providerLabel } from "@/hooks/useFreshness";
import type { QueryAnswer } from "@/services/generated/api-types";

type EvidenceRailProps = {
  answer: QueryAnswer;
};

export default function EvidenceRail({ answer }: EvidenceRailProps) {
  const { citations, freshness } = answer;

  return (
    <aside className="brain-workbench-evidence" aria-label="Evidence and sources">
      <div className="brain-workbench-rail-head">
        <span>Evidence</span>
        <strong>{citations.length}</strong>
      </div>

      <div className="brain-workbench-source-list" aria-label="Citations">
        {citations.length > 0 ? (
          citations.map((citation, index) => (
            <article key={index} data-testid={`wb-citation-${index}`}>
              <p>{citation.statement}</p>
              <ViewSourceLink breadcrumb={citation.breadcrumb} testId={`wb-citation-source-${index}`} />
            </article>
          ))
        ) : (
          <p className="brain-workbench-notice">No citations grounded this answer.</p>
        )}
      </div>

      {freshness.perSource.length > 0 ? (
        <div className="brain-workbench-source-list" aria-label="Source freshness">
          {freshness.perSource.map((source) => {
            const stale = source.stale || source.actionRequired;
            return (
              <article className={stale ? "is-stale" : "is-current"} key={source.provider}>
                <span>
                  {providerLabel(source.provider)}
                  {stale ? " · stale" : " · current"}
                </span>
                {source.reconnectPrompt ? <p>{source.reconnectPrompt}</p> : null}
              </article>
            );
          })}
        </div>
      ) : null}
    </aside>
  );
}
