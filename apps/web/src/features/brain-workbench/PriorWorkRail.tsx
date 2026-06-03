import type { BrainWorkbenchCase } from './brainWorkbenchFixtures';

type PriorWorkRailProps = {
  activeCaseId: string;
  cases: BrainWorkbenchCase[];
  onSelectCase: (item: BrainWorkbenchCase) => void;
};

export default function PriorWorkRail({ activeCaseId, cases, onSelectCase }: PriorWorkRailProps) {
  return (
    <aside className="brain-workbench-prior" aria-label="Prior work">
      <div className="brain-workbench-rail-head">
        <span>Prior work</span>
        <strong>{cases.length}</strong>
      </div>
      <div className="brain-workbench-prior-list">
        {cases.map((item) => (
          <button
            aria-current={activeCaseId === item.id ? 'true' : undefined}
            className={activeCaseId === item.id ? 'is-active' : ''}
            key={item.id}
            onClick={() => onSelectCase(item)}
            type="button"
          >
            <strong>{item.title}</strong>
            <span>{item.historyStatus}</span>
          </button>
        ))}
      </div>
    </aside>
  );
}
