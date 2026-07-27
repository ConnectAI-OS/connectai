/**
 * NodeDetailPanel: the selection card. Kind chip (colored dot + mono uppercase
 * kind), the node label, a mono meta row (as-of date, link count, provider,
 * fact count), breadcrumb rows (the node's own permalink plus its derived
 * neighbors, clickable to refocus), and the "Expand connections" action wired
 * to the seed fetch. Two variants: "floating" (full-screen bottom-left card)
 * and "inline" (embed view card below the panel).
 *
 * PRIVACY (BINDING): renders only the API-provided label / kind / provider
 * fields; never a mailbox address or a display name of its own making.
 *
 * No em dashes (CLAUDE.md).
 */

import {
  GROUP_CSS_VAR,
  GROUP_LABELS,
  truncateLabel,
  type ViewNode,
} from "@/features/graph/graph-model";

function formatDate(iso: string | null): string | null {
  if (!iso) return null;
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return null;
  return new Intl.DateTimeFormat(undefined, {
    month: "short",
    day: "numeric",
    year: "numeric",
  }).format(date);
}

export interface NodeDetailPanelProps {
  variant: "floating" | "inline";
  node: ViewNode;
  /** Derived-edge neighbors rendered as breadcrumb rows. */
  neighbors: ViewNode[];
  onSelectNeighbor: (id: string) => void;
  onExpand: () => void;
  expanding: boolean;
  /** True when the last expand for this node merged nothing new. */
  exhausted: boolean;
  expandError: string | null;
  onClose: () => void;
}

export default function NodeDetailPanel({
  variant,
  node,
  neighbors,
  onSelectNeighbor,
  onExpand,
  expanding,
  exhausted,
  expandError,
  onClose,
}: NodeDetailPanelProps) {
  const color = GROUP_CSS_VAR[node.group];
  const kind = node.kind || GROUP_LABELS[node.group];
  const asOf = formatDate(node.occurredAt);
  const meta: string[] = [];
  if (asOf) meta.push(`as of ${asOf}`);
  meta.push(`${node.deg} ${node.deg === 1 ? "link" : "links"}`);
  if (node.provider) meta.push(node.provider);
  if (node.factCount > 0) meta.push(`${node.factCount} ${node.factCount === 1 ? "fact" : "facts"}`);

  const kindChip = (
    <div className="graph-detail-kind" style={{ color }} data-testid="graph-detail-kind">
      <span className="dot" style={{ background: color }} aria-hidden="true" />
      <span>{kind}</span>
    </div>
  );

  const metaRow = (
    <div className="graph-detail-meta" data-testid="graph-detail-meta">
      {meta.map((m) => (
        <span key={m}>{m}</span>
      ))}
    </div>
  );

  const crumbs = (
    <div className="graph-crumbs-wrap">
      <div className="rail-title">Breadcrumbs</div>
      <div className={`graph-crumbs${variant === "inline" ? " chips" : ""}`}>
        {node.breadcrumb?.permalink ? (
          <a
            className="graph-crumb"
            data-testid="graph-detail-permalink"
            href={node.breadcrumb.permalink}
            target="_blank"
            rel="noopener noreferrer"
          >
            <span className="prov">{node.breadcrumb.provider}</span>
            <span className="ttl">Open the live source</span>
          </a>
        ) : null}
        {neighbors.map((n) => (
          <button
            key={n.id}
            type="button"
            className="graph-crumb"
            data-testid={`graph-crumb-${n.id}`}
            onClick={() => onSelectNeighbor(n.id)}
          >
            <span className="prov">{n.provider ?? GROUP_LABELS[n.group]}</span>
            <span className="ttl">{truncateLabel(n.label, 60)}</span>
          </button>
        ))}
        {!node.breadcrumb?.permalink && neighbors.length === 0 ? (
          <span className="graph-crumb muted">
            <span className="ttl">Synthesised from the connected substrate.</span>
          </span>
        ) : null}
      </div>
    </div>
  );

  const actions = (
    <div className="graph-detail-actions">
      {node.group !== "source" ? (
        <button
          className="btn btn-secondary"
          data-testid="graph-detail-expand"
          disabled={expanding}
          onClick={onExpand}
          type="button"
        >
          {expanding ? "Expanding..." : "Expand connections"}
        </button>
      ) : null}
      {exhausted ? (
        <span className="muted" data-testid="graph-detail-nolinks">
          No further connections
        </span>
      ) : null}
    </div>
  );

  const errorRow = expandError ? (
    <div className="conn-modal-error" role="alert" data-testid="graph-detail-error">
      {expandError}
    </div>
  ) : null;

  if (variant === "inline") {
    return (
      <div className="graph-detail-inline" data-testid="graph-detail">
        <div className="graph-detail-inline-head">
          {kindChip}
          {metaRow}
          <button
            type="button"
            className="graph-detail-close"
            aria-label="Close node details"
            data-testid="graph-detail-close"
            onClick={onClose}
          >
            ×
          </button>
        </div>
        <div className="graph-detail-title" data-testid="graph-detail-title">
          {node.label}
        </div>
        {crumbs}
        {actions}
        {errorRow}
      </div>
    );
  }

  return (
    <div className="graph-detail-floating" data-testid="graph-detail">
      <div className="graph-detail-head">
        <div className="graph-detail-head-row">
          {kindChip}
          <button
            type="button"
            className="graph-detail-close"
            aria-label="Close node details"
            data-testid="graph-detail-close"
            onClick={onClose}
          >
            ×
          </button>
        </div>
        <div className="graph-detail-title" data-testid="graph-detail-title">
          {node.label}
        </div>
      </div>
      <div className="graph-detail-body">
        {metaRow}
        {crumbs}
        {actions}
        {errorRow}
      </div>
    </div>
  );
}
