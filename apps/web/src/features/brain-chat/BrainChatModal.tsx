import { useEffect, useId, useMemo, useRef, useState } from 'react';

import {
  brainChatThreads,
  selectBrainChatAnswer,
  type BrainChatAction,
  type BrainChatAnswer,
  type BrainChatThread,
} from './brainChatFixtures';

type BrainChatMessage =
  | { id: string; role: 'user'; content: string }
  | { id: string; role: 'assistant'; content: string; answer: BrainChatAnswer };

export type BrainChatModalProps = {
  initialPrompt: string;
  isOpen: boolean;
  onClose: () => void;
};

let messageSequence = 0;

function makeMessageId(prefix: string) {
  messageSequence += 1;
  return `${prefix}-${messageSequence}`;
}

function makeUserMessage(content: string): BrainChatMessage {
  return {
    id: makeMessageId('user'),
    role: 'user',
    content,
  };
}

function makeAssistantMessage(answer: BrainChatAnswer): BrainChatMessage {
  return {
    id: makeMessageId(`assistant-${answer.id}`),
    role: 'assistant',
    content: answer.answer,
    answer,
  };
}

function CloseIcon() {
  return (
    <svg
      aria-hidden="true"
      className="co-icon"
      fill="none"
      viewBox="0 0 24 24"
      stroke="currentColor"
      strokeLinecap="round"
      strokeLinejoin="round"
      strokeWidth="1.8"
    >
      <path d="M6 6l12 12" />
      <path d="M18 6 6 18" />
    </svg>
  );
}

function SourceList({
  answer,
  setSourceNotice,
}: {
  answer: BrainChatAnswer;
  setSourceNotice: (notice: string) => void;
}) {
  if (answer.sources.length === 0) {
    return <p className="brain-chat-empty-note">No grounded sources available.</p>;
  }

  return (
    <div className="brain-chat-sources">
      {answer.sources.map((source) => (
        <article
          className={source.stale ? 'is-stale' : ''}
          key={source.id}
        >
          <span>{source.provider}</span>
          <strong>{source.label}</strong>
          <small>{source.freshness}</small>
          <em>{source.detail}</em>
          {source.stale ? (
            <button
              className="brain-chat-reconnect"
              onClick={() =>
                setSourceNotice(`${source.provider} reconnect staged for review. No connection changed.`)
              }
              type="button"
            >
              Reconnect source
            </button>
          ) : null}
        </article>
      ))}
    </div>
  );
}

function ActionList({
  actions,
  selectedAction,
  setSelectedAction,
}: {
  actions: BrainChatAction[];
  selectedAction: string | null;
  setSelectedAction: (actionId: string) => void;
}) {
  return (
    <div className="brain-chat-actions">
      {actions.map((action) => (
        <button
          className={selectedAction === action.id ? 'is-selected' : ''}
          key={action.id}
          onClick={() => setSelectedAction(action.id)}
          type="button"
        >
          <span>{action.label}</span>
          <small>{action.detail}</small>
        </button>
      ))}
    </div>
  );
}

export default function BrainChatModal({ initialPrompt, isOpen, onClose }: BrainChatModalProps) {
  const [composer, setComposer] = useState('');
  const [messages, setMessages] = useState<BrainChatMessage[]>([]);
  const [isThinking, setIsThinking] = useState(false);
  const [activeThreadId, setActiveThreadId] = useState<string | null>(null);
  const [selectedAction, setSelectedAction] = useState<string | null>(null);
  const [sourceNotice, setSourceNotice] = useState<string | null>(null);
  const modalRef = useRef<HTMLElement | null>(null);
  const inputRef = useRef<HTMLInputElement | null>(null);
  const closeButtonRef = useRef<HTMLButtonElement | null>(null);
  const pendingAnswerTimeoutRef = useRef<ReturnType<typeof window.setTimeout> | null>(null);
  const handledInitialPromptRef = useRef('');
  const returnFocusRef = useRef<HTMLElement | null>(null);
  const titleId = useId();
  const descriptionId = useId();

  const latestAnswer = useMemo(
    () =>
      [...messages]
        .reverse()
        .find((message): message is Extract<BrainChatMessage, { role: 'assistant' }> => {
          return message.role === 'assistant';
        }),
    [messages],
  );
  const selectedActionDetail = useMemo(() => {
    if (!latestAnswer || !selectedAction) return null;

    return latestAnswer.answer.actions.find((action) => action.id === selectedAction) ?? null;
  }, [latestAnswer, selectedAction]);

  function clearPendingAnswer(resetThinking = true) {
    if (pendingAnswerTimeoutRef.current) {
      window.clearTimeout(pendingAnswerTimeoutRef.current);
      pendingAnswerTimeoutRef.current = null;
    }

    if (resetThinking) {
      setIsThinking(false);
    }
  }

  useEffect(() => {
    if (!isOpen) return;

    returnFocusRef.current = document.activeElement instanceof HTMLElement ? document.activeElement : null;
    window.setTimeout(() => inputRef.current?.focus(), 0);

    return () => {
      returnFocusRef.current?.focus();
    };
  }, [isOpen]);

  useEffect(() => {
    if (isOpen) return;

    clearPendingAnswer();
    handledInitialPromptRef.current = '';
  }, [isOpen]);

  useEffect(() => {
    return () => clearPendingAnswer(false);
  }, []);

  useEffect(() => {
    const trimmedInitialPrompt = initialPrompt.trim();
    if (!isOpen || !trimmedInitialPrompt || trimmedInitialPrompt === handledInitialPromptRef.current) {
      return;
    }

    handledInitialPromptRef.current = trimmedInitialPrompt;
    submitPrompt(trimmedInitialPrompt);
  }, [initialPrompt, isOpen]);

  useEffect(() => {
    if (!isOpen) return;

    function handleKeyDown(event: KeyboardEvent) {
      if (event.key === 'Escape') {
        onClose();
        return;
      }

      if (event.key !== 'Tab') return;

      const focusableElements = Array.from(
        modalRef.current?.querySelectorAll<HTMLElement>(
          'button:not(:disabled), input:not(:disabled), [href], [tabindex]:not([tabindex="-1"])',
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

  function loadThread(thread: BrainChatThread) {
    clearPendingAnswer();
    setActiveThreadId(thread.id);
    setSelectedAction(null);
    setSourceNotice(null);
    setMessages([makeUserMessage(thread.prompt), makeAssistantMessage(thread.answer)]);
  }

  function submitPrompt(prompt: string) {
    const trimmedPrompt = prompt.trim();
    if (!trimmedPrompt) return;

    clearPendingAnswer();
    setComposer('');
    setActiveThreadId(null);
    setSelectedAction(null);
    setSourceNotice(null);
    setMessages((currentMessages) => [...currentMessages, makeUserMessage(trimmedPrompt)]);
    setIsThinking(true);

    pendingAnswerTimeoutRef.current = window.setTimeout(() => {
      setMessages((currentMessages) => [
        ...currentMessages,
        makeAssistantMessage(selectBrainChatAnswer(trimmedPrompt)),
      ]);
      pendingAnswerTimeoutRef.current = null;
      setIsThinking(false);
    }, 520);
  }

  if (!isOpen) return null;

  return (
    <div className="brain-chat-overlay" role="presentation">
      <section
        aria-describedby={descriptionId}
        aria-labelledby={titleId}
        aria-modal="true"
        className="brain-chat-modal"
        ref={modalRef}
        role="dialog"
      >
        <header className="brain-chat-header">
          <div>
            <span className="surface-kicker">Ask CoBrain</span>
            <h2 id={titleId}>Company brain chat</h2>
          </div>
          <div className="brain-chat-status" id={descriptionId}>
            <span>Northwind Studio</span>
            <small>Fixture prototype, sample brain data, no live sync</small>
          </div>
          <button
            aria-label="Close Brain Chat"
            className="icon-button"
            onClick={onClose}
            ref={closeButtonRef}
            type="button"
          >
            <CloseIcon />
          </button>
        </header>

        <div className="brain-chat-body">
          <aside className="brain-chat-history" aria-label="Previous chats">
            <span className="surface-kicker">Previous</span>
            {brainChatThreads.map((thread) => (
              <button
                className={activeThreadId === thread.id ? 'is-active' : ''}
                key={thread.id}
                onClick={() => loadThread(thread)}
                type="button"
              >
                <strong>{thread.title}</strong>
                <small>{thread.timestamp}</small>
              </button>
            ))}
          </aside>

          <main className="brain-chat-thread" aria-live="polite">
            {messages.length === 0 ? (
              <div className="brain-chat-empty">
                <h3>Ask what changed, what is stale, or what the company knows.</h3>
                <p>CoBrain will answer from fixture-backed company memory in this prototype.</p>
              </div>
            ) : null}

            {messages.map((message) => (
              <article className={`brain-chat-message is-${message.role}`} key={message.id}>
                <span>{message.role === 'user' ? 'You' : 'CoBrain'}</span>
                <p>{message.content}</p>
              </article>
            ))}

            {isThinking ? (
              <div className="brain-chat-thinking">
                Checking sample Brain coverage.
              </div>
            ) : null}
          </main>

          <aside className="brain-chat-answer" aria-label="Answer details">
            {latestAnswer ? (
              <>
                <div className="brain-chat-answer-card">
                  <span className="surface-kicker">Fixture answer</span>
                  <h3>{latestAnswer.answer.title}</h3>
                  <p>{latestAnswer.answer.freshness}</p>
                  <small>{latestAnswer.answer.coverage}</small>
                  {latestAnswer.answer.warning ? <strong>{latestAnswer.answer.warning}</strong> : null}
                </div>
                <SourceList answer={latestAnswer.answer} setSourceNotice={setSourceNotice} />
                {sourceNotice ? <p className="brain-chat-source-notice">{sourceNotice}</p> : null}
                <ActionList
                  actions={latestAnswer.answer.actions}
                  selectedAction={selectedAction}
                  setSelectedAction={setSelectedAction}
                />
                {selectedActionDetail ? (
                  <p className="brain-chat-selected-action">
                    {selectedActionDetail.label} staged for review. Nothing has executed.
                  </p>
                ) : null}
              </>
            ) : (
              <p className="brain-chat-empty-note">
                Ask a question to see sources, freshness, coverage, and possible actions.
              </p>
            )}
          </aside>
        </div>

        <form
          className="brain-chat-composer"
          onSubmit={(event) => {
            event.preventDefault();
            submitPrompt(composer);
          }}
        >
          <input
            aria-label="Message CoBrain"
            placeholder="Ask CoBrain..."
            ref={inputRef}
            value={composer}
            onChange={(event) => setComposer(event.target.value)}
          />
          <button disabled={!composer.trim() || isThinking} type="submit">
            Ask
          </button>
        </form>
      </section>
    </div>
  );
}
