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

function SourceList({ answer }: { answer: BrainChatAnswer }) {
  if (answer.sources.length === 0) {
    return <p className="brain-chat-empty-note">No grounded sources available.</p>;
  }

  return (
    <div className="brain-chat-sources">
      {answer.sources.map((source) => (
        <button
          aria-label={`${source.provider}: ${source.label}. ${source.freshness}`}
          className={source.stale ? 'is-stale' : ''}
          key={source.id}
          type="button"
        >
          <span>{source.provider}</span>
          <strong>{source.label}</strong>
          <small>{source.freshness}</small>
          <em>{source.detail}</em>
        </button>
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
  const [lastSubmittedPrompt, setLastSubmittedPrompt] = useState('');
  const modalRef = useRef<HTMLElement | null>(null);
  const inputRef = useRef<HTMLInputElement | null>(null);
  const closeButtonRef = useRef<HTMLButtonElement | null>(null);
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

    setLastSubmittedPrompt('');
  }, [isOpen]);

  useEffect(() => {
    if (!isOpen || !initialPrompt.trim() || initialPrompt === lastSubmittedPrompt) return;

    submitPrompt(initialPrompt);
  }, [initialPrompt, isOpen, lastSubmittedPrompt]);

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
    setActiveThreadId(thread.id);
    setSelectedAction(null);
    setLastSubmittedPrompt(thread.prompt);
    setMessages([makeUserMessage(thread.prompt), makeAssistantMessage(thread.answer)]);
  }

  function submitPrompt(prompt: string) {
    const trimmedPrompt = prompt.trim();
    if (!trimmedPrompt || isThinking) return;

    setComposer('');
    setActiveThreadId(null);
    setSelectedAction(null);
    setLastSubmittedPrompt(trimmedPrompt);
    setMessages((currentMessages) => [...currentMessages, makeUserMessage(trimmedPrompt)]);
    setIsThinking(true);

    window.setTimeout(() => {
      setMessages((currentMessages) => [
        ...currentMessages,
        makeAssistantMessage(selectBrainChatAnswer(trimmedPrompt)),
      ]);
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
            <small>Gmail and Calendar fresh, Slack stale</small>
          </div>
          <button
            aria-label="Close Brain Chat"
            className="icon-button"
            onClick={onClose}
            ref={closeButtonRef}
            type="button"
          >
            x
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
                <p>CoBrain will answer from mocked company memory in this prototype.</p>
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
                Checking Brain freshness and source coverage.
              </div>
            ) : null}
          </main>

          <aside className="brain-chat-answer" aria-label="Answer details">
            {latestAnswer ? (
              <>
                <div className="brain-chat-answer-card">
                  <span className="surface-kicker">Answer state</span>
                  <h3>{latestAnswer.answer.title}</h3>
                  <p>{latestAnswer.answer.freshness}</p>
                  <small>{latestAnswer.answer.coverage}</small>
                  {latestAnswer.answer.warning ? <strong>{latestAnswer.answer.warning}</strong> : null}
                </div>
                <SourceList answer={latestAnswer.answer} />
                <ActionList
                  actions={latestAnswer.answer.actions}
                  selectedAction={selectedAction}
                  setSelectedAction={setSelectedAction}
                />
                {selectedAction ? (
                  <p className="brain-chat-selected-action">
                    Proposed action selected for review. Nothing has executed.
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
            placeholder="Ask CoBrain anything about the business"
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
