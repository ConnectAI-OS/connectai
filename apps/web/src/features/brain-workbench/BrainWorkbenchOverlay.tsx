import { useEffect, useId, useRef, useState } from 'react';

import EvidenceRail from './EvidenceRail';
import PriorWorkRail from './PriorWorkRail';
import WorkbenchAnswer from './WorkbenchAnswer';
import WorkbenchComposer from './WorkbenchComposer';
import WorkingActionPanel from './WorkingActionPanel';
import {
  brainWorkbenchCases,
  selectBrainWorkbenchCase,
  type BrainWorkbenchCase,
  type WorkbenchActionStatus,
  type WorkbenchRoute,
} from './brainWorkbenchFixtures';

export type BrainWorkbenchOverlayProps = {
  initialPrompt: string;
  isOpen: boolean;
  onClose: () => void;
};

function cloneCase(item: BrainWorkbenchCase): BrainWorkbenchCase {
  return {
    ...item,
    findings: item.findings.map((finding) => ({ ...finding })),
    sources: item.sources.map((source) => ({ ...source })),
    routes: item.routes.map((route) => ({ ...route })),
    ledger: { ...item.ledger },
    action: { ...item.action },
  };
}

export default function BrainWorkbenchOverlay({
  initialPrompt,
  isOpen,
  onClose,
}: BrainWorkbenchOverlayProps) {
  const titleId = useId();
  const descriptionId = useId();
  const overlayRef = useRef<HTMLElement | null>(null);
  const composerRef = useRef<HTMLInputElement | null>(null);
  const returnFocusRef = useRef<HTMLElement | null>(null);
  const handledPromptRef = useRef('');
  const focusTimerRef = useRef<ReturnType<typeof window.setTimeout> | null>(null);
  const pendingTimerRef = useRef<ReturnType<typeof window.setTimeout> | null>(null);
  const [activeCase, setActiveCase] = useState<BrainWorkbenchCase>(() => cloneCase(brainWorkbenchCases[0]));
  const [query, setQuery] = useState(brainWorkbenchCases[0].query);
  const [isThinking, setIsThinking] = useState(false);
  const [notice, setNotice] = useState('Fixture prototype, sample brain data, no live sync');

  function clearPendingAnswerTimer() {
    if (pendingTimerRef.current) {
      window.clearTimeout(pendingTimerRef.current);
      pendingTimerRef.current = null;
    }
  }

  function clearPendingAnswer() {
    clearPendingAnswerTimer();
    setIsThinking(false);
  }

  function loadCase(item: BrainWorkbenchCase) {
    clearPendingAnswer();
    setActiveCase(cloneCase(item));
    setQuery(item.query);
    setNotice(`${item.title} restored from prior work. No backend state changed.`);
  }

  function submitPrompt(prompt: string) {
    const trimmedPrompt = prompt.trim();
    if (!trimmedPrompt) return;

    clearPendingAnswer();
    setQuery(trimmedPrompt);
    setIsThinking(true);
    setNotice('Checking sample Brain coverage.');

    pendingTimerRef.current = window.setTimeout(() => {
      const routedCase = selectBrainWorkbenchCase(trimmedPrompt);
      setActiveCase(cloneCase(routedCase));
      setNotice(`${routedCase.title} opened from fixture routing.`);
      setIsThinking(false);
      pendingTimerRef.current = null;
    }, 360);
  }

  function updateActionStatus(status: WorkbenchActionStatus) {
    setActiveCase((current) => ({
      ...current,
      action: {
        ...current.action,
        status,
      },
      ledger: {
        status: status.charAt(0).toUpperCase() + status.slice(1),
        detail:
          status === 'approved'
            ? 'Sample approval recorded locally. No external action was executed.'
            : `Sample action marked ${status}. No external action was executed.`,
      },
    }));
    setNotice(`Action marked ${status}. Prototype state only.`);
  }

  function updateDraft(draft: string) {
    setActiveCase((current) => ({
      ...current,
      action: {
        ...current.action,
        draft,
      },
    }));
  }

  function handleRoute(route: WorkbenchRoute) {
    setNotice(`${route.label} selected. This prototype would route to ${route.kind}.`);
  }

  useEffect(() => {
    if (!isOpen) return;
    returnFocusRef.current = document.activeElement instanceof HTMLElement ? document.activeElement : null;
    focusTimerRef.current = window.setTimeout(() => {
      composerRef.current?.focus();
      focusTimerRef.current = null;
    }, 0);

    return () => {
      if (focusTimerRef.current) {
        window.clearTimeout(focusTimerRef.current);
        focusTimerRef.current = null;
      }
      if (
        returnFocusRef.current?.isConnected &&
        !returnFocusRef.current.hasAttribute('disabled') &&
        returnFocusRef.current.getAttribute('aria-disabled') !== 'true'
      ) {
        returnFocusRef.current.focus();
      }
    };
  }, [isOpen]);

  useEffect(() => {
    if (!isOpen) {
      clearPendingAnswer();
      handledPromptRef.current = '';
      return;
    }

    const trimmedPrompt = initialPrompt.trim();
    if (trimmedPrompt && trimmedPrompt !== handledPromptRef.current) {
      handledPromptRef.current = trimmedPrompt;
      submitPrompt(trimmedPrompt);
    }
  }, [initialPrompt, isOpen]);

  useEffect(() => {
    return () => {
      clearPendingAnswerTimer();
      if (focusTimerRef.current) {
        window.clearTimeout(focusTimerRef.current);
        focusTimerRef.current = null;
      }
    };
  }, []);

  useEffect(() => {
    if (!isOpen) return;

    function handleKeyDown(event: KeyboardEvent) {
      if (event.key === 'Escape') {
        onClose();
        return;
      }

      if (event.key !== 'Tab') return;

      const focusableElements = Array.from(
        overlayRef.current?.querySelectorAll<HTMLElement>(
          'button:not(:disabled), input:not(:disabled), textarea:not(:disabled), [href], [tabindex]:not([tabindex="-1"])',
        ) ?? [],
      );

      if (focusableElements.length === 0) return;

      const firstElement = focusableElements[0];
      const lastElement = focusableElements[focusableElements.length - 1];

      if (event.shiftKey && document.activeElement === firstElement) {
        event.preventDefault();
        lastElement.focus();
      }

      if (!event.shiftKey && document.activeElement === lastElement) {
        event.preventDefault();
        firstElement.focus();
      }
    }

    window.addEventListener('keydown', handleKeyDown);
    return () => window.removeEventListener('keydown', handleKeyDown);
  }, [isOpen, onClose]);

  if (!isOpen) return null;

  return (
    <div className="brain-workbench-overlay" role="presentation">
      <section
        aria-describedby={descriptionId}
        aria-labelledby={titleId}
        aria-modal="true"
        className="brain-workbench"
        ref={overlayRef}
        role="dialog"
      >
        <header className="brain-workbench-header">
          <div className="brain-workbench-title">
            <span className="brain-workbench-mark" aria-hidden="true" />
            <div>
              <span className="surface-kicker">Ask CoBrain</span>
              <h2 id={titleId}>Brain Workbench</h2>
            </div>
          </div>
          <div className="brain-workbench-query" id={descriptionId}>
            {query}
          </div>
          <button aria-label="Close Brain Workbench" className="icon-button" onClick={onClose} type="button">
            <span aria-hidden="true">×</span>
          </button>
        </header>

        <div className="brain-workbench-body">
          <PriorWorkRail activeCaseId={activeCase.id} cases={brainWorkbenchCases} onSelectCase={loadCase} />
          <main className="brain-workbench-main">
            <div className="brain-workbench-status-row">
              <span className="brain-workbench-pill is-good">{isThinking ? 'Checking sources' : 'Grounded answer'}</span>
              <span className="brain-workbench-pill">Freshness: {activeCase.freshness}</span>
              <span className="brain-workbench-pill">Coverage: {activeCase.coverage}</span>
              <span className="brain-workbench-pill">Confidence: {activeCase.confidence}</span>
            </div>
            <div aria-live="polite">
              {isThinking ? <div className="brain-workbench-thinking">Checking sample Brain coverage.</div> : null}
            </div>
            <WorkbenchAnswer item={activeCase} />
            <WorkingActionPanel
              action={activeCase.action}
              onDraftChange={updateDraft}
              onStatusChange={updateActionStatus}
            />
            <WorkbenchComposer disabled={isThinking} inputRef={composerRef} onSubmitPrompt={submitPrompt} />
          </main>
          <EvidenceRail item={activeCase} notice={notice} onRoute={handleRoute} />
        </div>
      </section>
    </div>
  );
}
