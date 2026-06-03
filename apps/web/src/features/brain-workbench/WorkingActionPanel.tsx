import { useId } from 'react';

import type { WorkbenchAction, WorkbenchActionStatus } from './brainWorkbenchFixtures';

type WorkingActionPanelProps = {
  action: WorkbenchAction;
  onDraftChange: (draft: string) => void;
  onStatusChange: (status: WorkbenchActionStatus) => void;
};

export default function WorkingActionPanel({
  action,
  onDraftChange,
  onStatusChange,
}: WorkingActionPanelProps) {
  const approvalReasonId = useId();
  const approveDisabled = !action.canApprove;

  return (
    <section className="brain-workbench-action">
      <div className="brain-workbench-action-head">
        <div>
          <span className="surface-kicker">{action.status}</span>
          <h3>{action.title}</h3>
        </div>
        <span>{action.description}</span>
      </div>

      <textarea
        aria-label="Edit working action"
        className="brain-workbench-draft"
        value={action.draft}
        onChange={(event) => onDraftChange(event.target.value)}
      />

      <div className="brain-workbench-action-meta" id={approvalReasonId}>
        <span>{action.approvalReason}</span>
        <span>{action.ledgerNote}</span>
      </div>

      <div className="brain-workbench-actions-row">
        <button className="button-subtle is-danger" onClick={() => onStatusChange('rejected')} type="button">
          Reject action
        </button>
        <button className="button-subtle" onClick={() => onStatusChange('saved')} type="button">
          Save draft
        </button>
        <button className="button-subtle" onClick={() => onStatusChange('staged')} type="button">
          Stage as Signal
        </button>
        <button
          aria-describedby={approvalReasonId}
          aria-disabled={approveDisabled}
          className="button-primary"
          onClick={() => {
            if (!approveDisabled) {
              onStatusChange('approved');
            }
          }}
          type="button"
        >
          Approve and send
        </button>
      </div>
    </section>
  );
}
