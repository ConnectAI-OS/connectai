/**
 * BrainWorkbenchOverlay: the Ask surface as a focus-trapped modal over the app
 * shell. A thin client over POST /query (answerQuestion): it auto-submits the
 * prompt it was opened with, then renders the one routed QueryAnswer.
 *
 * THE DECLINE / ERROR SPLIT (do NOT conflate): a `declined` answer is a TYPED
 * outcome the router returns in the 200 body (rendered as a texture by
 * WorkbenchAnswer); a thrown ApiError is a 4xx/5xx envelope, surfaced here as an
 * inline error texture (the overlay's honest analog of AskPage's toast). A
 * `declined` is NEVER a thrown error.
 *
 * UI/agent parity: this surface routes through the same POST /query the loop
 * calls. No UI-only retrieval path. It coexists with the /ask AskPage.
 *
 * No em dashes (CLAUDE.md).
 */

import { useEffect, useId, useRef, useState } from "react";

import { ApiError } from "@/services/api";
import { providerLabel } from "@/hooks/useFreshness";
import { answerQuestion } from "@/services/generated/api-client";
import type { QueryAnswer } from "@/services/generated/api-types";

import EvidenceRail from "./EvidenceRail";
import WorkbenchAnswer from "./WorkbenchAnswer";
import WorkbenchComposer from "./WorkbenchComposer";

export type BrainWorkbenchOverlayProps = {
  initialPrompt: string;
  isOpen: boolean;
  onClose: () => void;
};

function coverageLabel(answer: QueryAnswer): string {
  if (answer.coverage.backfilling) return "Coverage: still backfilling";
  if (answer.coverage.earliestCovered) return "Coverage: recent window";
  return "Coverage: building";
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
  const handledPromptRef = useRef("");
  const focusTimerRef = useRef<ReturnType<typeof window.setTimeout> | null>(null);
  // Monotonic request id: a newer ask supersedes an in-flight one so a stale
  // resolution never clobbers the current answer.
  const reqIdRef = useRef(0);
  // The prompt currently in flight: dedupes a same-prompt double-fire (e.g. two
  // Enter presses before `isThinking` disables the composer) without blocking a
  // different prompt from superseding.
  const inFlightPromptRef = useRef("");

  const [query, setQuery] = useState("");
  const [isThinking, setIsThinking] = useState(false);
  const [answer, setAnswer] = useState<QueryAnswer | null>(null);
  const [error, setError] = useState<string | null>(null);

  async function submitPrompt(prompt: string) {
    const trimmedPrompt = prompt.trim();
    if (!trimmedPrompt) return;
    // Drop a duplicate fire of the prompt already in flight; a different prompt
    // still proceeds and supersedes via the reqId below.
    if (inFlightPromptRef.current === trimmedPrompt) return;

    const reqId = ++reqIdRef.current;
    inFlightPromptRef.current = trimmedPrompt;
    setQuery(trimmedPrompt);
    setError(null);
    setAnswer(null);
    setIsThinking(true);

    try {
      const result = await answerQuestion({ question: trimmedPrompt });
      if (reqIdRef.current !== reqId) return;
      // A `declined` body is a normal answer (a texture), not an error.
      setAnswer(result);
    } catch (err) {
      if (reqIdRef.current !== reqId) return;
      setError(
        err instanceof ApiError
          ? err.message
          : "Something went wrong answering that. Please try again.",
      );
    } finally {
      if (reqIdRef.current === reqId) {
        setIsThinking(false);
        inFlightPromptRef.current = "";
      }
    }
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
        !returnFocusRef.current.hasAttribute("disabled") &&
        returnFocusRef.current.getAttribute("aria-disabled") !== "true"
      ) {
        returnFocusRef.current.focus();
      }
    };
  }, [isOpen]);

  useEffect(() => {
    if (!isOpen) {
      // Supersede any in-flight ask and reset transient state on close.
      reqIdRef.current += 1;
      inFlightPromptRef.current = "";
      handledPromptRef.current = "";
      setIsThinking(false);
      setAnswer(null);
      setError(null);
      return;
    }

    const trimmedPrompt = initialPrompt.trim();
    if (trimmedPrompt && trimmedPrompt !== handledPromptRef.current) {
      handledPromptRef.current = trimmedPrompt;
      void submitPrompt(trimmedPrompt);
    }
    // submitPrompt reads only refs/setState, so it is intentionally omitted from
    // deps (re-running on every render would re-ask). The handledPromptRef guard
    // dedupes a repeat initialPrompt across parent re-renders.
  }, [initialPrompt, isOpen]);

  useEffect(() => {
    return () => {
      if (focusTimerRef.current) {
        window.clearTimeout(focusTimerRef.current);
        focusTimerRef.current = null;
      }
    };
  }, []);

  useEffect(() => {
    if (!isOpen) return;

    function handleKeyDown(event: KeyboardEvent) {
      if (event.key === "Escape") {
        onClose();
        return;
      }

      if (event.key !== "Tab") return;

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

    window.addEventListener("keydown", handleKeyDown);
    return () => window.removeEventListener("keydown", handleKeyDown);
  }, [isOpen, onClose]);

  if (!isOpen) return null;

  const showAnswer = answer !== null && !isThinking;
  // REQ-S2: a contributing stale source is flagged in the header (never present
  // stale as current), whether the answer grounded or declined, mirroring
  // AnswerView's stale chip.
  const staleSources = answer
    ? answer.freshness.perSource.filter((source) => source.stale || source.actionRequired)
    : [];
  const hasStale = staleSources.length > 0;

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
              <span className="surface-kicker">Ask ConnectAI</span>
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
          <main className="brain-workbench-main">
            <div className="brain-workbench-status-row">
              <span
                className={`brain-workbench-pill${showAnswer && !answer?.declined && !hasStale ? " is-good" : ""}`}
              >
                {isThinking
                  ? "Checking sources"
                  : answer?.declined
                    ? "Declined"
                    : answer
                      ? "Grounded answer"
                      : "Ask ConnectAI"}
              </span>
              {showAnswer ? (
                <>
                  <span className="brain-workbench-pill">Freshness: {answer.freshness.label}</span>
                  <span className="brain-workbench-pill">{coverageLabel(answer)}</span>
                  {hasStale ? (
                    <span className="brain-workbench-pill is-stale" data-testid="wb-stale-flag">
                      Stale: {staleSources.map((source) => providerLabel(source.provider)).join(", ")}
                    </span>
                  ) : null}
                </>
              ) : null}
            </div>

            <div aria-live="polite">
              {isThinking ? (
                <div className="brain-workbench-thinking">
                  Grounding the answer in your connected sources...
                </div>
              ) : null}
              {error ? (
                <div className="brain-workbench-error" role="alert" data-testid="brain-workbench-error">
                  {error}
                </div>
              ) : null}
              {!isThinking && !answer && !error ? (
                <div className="brain-workbench-thinking">
                  Ask a question to ground it in your company brain.
                </div>
              ) : null}
            </div>

            {showAnswer ? <WorkbenchAnswer answer={answer} onReconnect={onClose} /> : null}

            <WorkbenchComposer ref={composerRef} disabled={isThinking} onSubmitPrompt={submitPrompt} />
          </main>

          {showAnswer ? <EvidenceRail answer={answer} /> : null}
        </div>
      </section>
    </div>
  );
}
