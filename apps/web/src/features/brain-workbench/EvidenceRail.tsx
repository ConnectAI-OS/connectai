import type { BrainWorkbenchCase, WorkbenchRoute } from './brainWorkbenchFixtures';

type EvidenceRailProps = {
  item: BrainWorkbenchCase;
  notice: string;
  onRoute: (route: WorkbenchRoute) => void;
};

export default function EvidenceRail({ item, notice, onRoute }: EvidenceRailProps) {
  return (
    <aside className="brain-workbench-evidence" aria-label="Evidence and routes">
      <div className="brain-workbench-rail-head">
        <span>Evidence and routes</span>
        <strong>{item.sources.length}</strong>
      </div>

      <div className="brain-workbench-source-list" aria-label="Source rows">
        {item.sources.map((source) => (
          <article className={source.health ? `is-${source.health}` : undefined} key={source.id}>
            <span>
              {source.provider}
              {source.health ? ` · ${source.health}` : ''}
            </span>
            <strong>{source.title}</strong>
            <small>{source.freshness}</small>
            <p>{source.detail}</p>
          </article>
        ))}
      </div>

      <div className="brain-workbench-ledger">
        <span className="surface-kicker">Ledger preview</span>
        <strong>{item.ledger.status}</strong>
        <p>{item.ledger.detail}</p>
      </div>

      <div className="brain-workbench-routes" aria-label="Workbench routes">
        {item.routes.map((route) => (
          <button key={route.id} onClick={() => onRoute(route)} type="button">
            <strong>{route.label}</strong>
            <span>{route.detail}</span>
          </button>
        ))}
      </div>

      <p className="brain-workbench-notice">{notice}</p>
    </aside>
  );
}
