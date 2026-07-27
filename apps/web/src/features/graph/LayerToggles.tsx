/**
 * LayerToggles: the four group toggles (Connected sources / Documents &
 * meetings / Entities / Brain facts) with colored dots, mono counts, and
 * aria-pressed semantics. Two visual variants share one component and one set
 * of testids (only one variant is mounted at a time):
 *   - "rows"  the full-screen right rail rows (dim to 0.35 when off)
 *   - "chips" the embed panel's compact filter chips
 *
 * No em dashes (CLAUDE.md).
 */

import {
  GROUP_CSS_VAR,
  type Group,
  type GroupVisibility,
} from "@/features/graph/graph-model";

const GROUPS: ReadonlyArray<{ key: Group; row: string; chip: string }> = [
  { key: "source", row: "Connected sources", chip: "sources" },
  { key: "doc", row: "Documents & meetings", chip: "documents" },
  { key: "entity", row: "Entities", chip: "entities" },
  { key: "fact", row: "Brain facts", chip: "facts" },
];

export default function LayerToggles({
  variant,
  groups,
  counts,
  onToggle,
}: {
  variant: "rows" | "chips";
  groups: GroupVisibility;
  counts: Record<Group, number>;
  onToggle: (group: Group) => void;
}) {
  if (variant === "chips") {
    return (
      <>
        {GROUPS.map((g) => (
          <button
            key={g.key}
            type="button"
            className="graph-chip"
            style={{ color: GROUP_CSS_VAR[g.key] }}
            aria-pressed={groups[g.key]}
            aria-label={`Toggle ${g.row}`}
            data-testid={`graph-group-${g.key}`}
            onClick={() => onToggle(g.key)}
          >
            {g.chip}
          </button>
        ))}
      </>
    );
  }
  return (
    <section aria-label="Graph groups">
      <div className="rail-title">Groups</div>
      {GROUPS.map((g) => (
        <button
          key={g.key}
          type="button"
          className="graph-row graph-group-row"
          aria-pressed={groups[g.key]}
          data-testid={`graph-group-${g.key}`}
          onClick={() => onToggle(g.key)}
        >
          <span className="dot" style={{ background: GROUP_CSS_VAR[g.key] }} aria-hidden="true" />
          <span className="lbl">{g.row}</span>
          <span className="val" data-testid={`graph-group-count-${g.key}`}>
            {counts[g.key]}
          </span>
        </button>
      ))}
    </section>
  );
}
