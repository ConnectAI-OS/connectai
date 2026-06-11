/**
 * DrillDownChips (S4): the per-provider "search deeper" affordance on a THIN pass (a best-effort
 * caveated answer, or a no-grounding decline while sources are connected). Framework-neutral (plain
 * buttons + a CSS class) so the SAME markup renders on both answer surfaces (/ask, /brain) and they
 * cannot drift. Clicking a chip re-queries scoped to that provider (the caller passes onDeepen, which
 * re-submits the question with sourceTypes=[provider]). No em dashes (CLAUDE.md).
 */
import type { QueryAnswer } from "@/services/generated/api-types";

type DrillDown = NonNullable<QueryAnswer["drillDown"]>;

export default function DrillDownChips({
  drillDown,
  onDeepen,
}: {
  drillDown: DrillDown | undefined;
  onDeepen: (provider: string) => void;
}) {
  if (!drillDown || drillDown.length === 0) return null;
  return (
    <div className="drilldown-chips" data-testid="drilldown-chips" role="group" aria-label="Search deeper by source">
      <span className="drilldown-chips__label">Search deeper in:</span>
      {drillDown.map((option) => (
        <button
          key={option.provider}
          type="button"
          className="drilldown-chip"
          data-testid={`drilldown-${option.provider}`}
          onClick={() => onDeepen(option.provider)}
        >
          {option.displayName}
        </button>
      ))}
    </div>
  );
}
