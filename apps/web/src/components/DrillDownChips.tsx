/**
 * DrillDownChips (S4): the per-provider "search deeper" affordance on a THIN pass (a best-effort
 * caveated answer, or a no-grounding decline while sources are connected). Framework-neutral (plain
 * buttons + a CSS class) so the SAME markup renders on both answer surfaces (/ask, /brain) and they
 * cannot drift. Clicking a chip re-queries scoped to that provider (the caller passes onDeepen, which
 * re-submits the question with sourceTypes=[provider]). No em dashes (CLAUDE.md).
 */
import { useRef, useState } from "react";
import type { QueryAnswer } from "@/services/generated/api-types";

type DrillDown = NonNullable<QueryAnswer["drillDown"]>;

export default function DrillDownChips({
  drillDown,
  onDeepen,
}: {
  drillDown: DrillDown | undefined;
  onDeepen: (provider: string) => void;
}) {
  // A SYNCHRONOUS guard so a fast double-click fires onDeepen at most once (the drill-down re-query is
  // already in flight and will replace this answer). A ref (not state) is read synchronously, so the
  // second native click in the same frame sees the flipped value, unlike a stale `busy`/state closure.
  const firedRef = useRef(false);
  const [fired, setFired] = useState(false);
  const handle = (provider: string): void => {
    if (firedRef.current) return;
    firedRef.current = true;
    setFired(true);
    onDeepen(provider);
  };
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
          disabled={fired}
          onClick={() => handle(option.provider)}
        >
          {option.displayName}
        </button>
      ))}
    </div>
  );
}
