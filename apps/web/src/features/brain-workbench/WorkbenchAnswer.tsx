import type { BrainWorkbenchCase } from './brainWorkbenchFixtures';

type WorkbenchAnswerProps = {
  item: BrainWorkbenchCase;
};

export default function WorkbenchAnswer({ item }: WorkbenchAnswerProps) {
  return (
    <section className="brain-workbench-answer">
      <div className="brain-workbench-answer-copy">
        <span className="surface-kicker">Answer</span>
        <h3>{item.conclusion}</h3>
        <p>{item.risk}</p>
      </div>
      <div className="brain-workbench-findings" aria-label="Key findings">
        {item.findings.map((finding) => (
          <article key={finding.id}>
            <strong>{finding.label}</strong>
            <span>{finding.detail}</span>
          </article>
        ))}
      </div>
    </section>
  );
}
