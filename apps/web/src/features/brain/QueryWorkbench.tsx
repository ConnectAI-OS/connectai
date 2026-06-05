import { useEffect, useMemo, useRef, useState } from "react";
import gsap from "gsap";

import { Icon } from "@/components/icons";
import { ApiError } from "@/services/api";
import { answerQuestion } from "@/services/generated/api-client";
import type { QueryAnswer } from "@/services/generated/api-types";
import { declineText, hasConnectedSources } from "@/lib/declineText";

type Conversation = {
  id: string;
  title: string;
  stamp: string;
  preview: string;
  question?: string;
  answer?: QueryAnswer;
};

const SUGGESTIONS = [
  "What changed this week?",
  "What is our refund policy?",
  "What do we know about the board prep?",
];

const STARTER_CHATS: Conversation[] = [
  {
    id: "weekly-change",
    title: "Weekly change review",
    stamp: "Today",
    preview: "New sales activity, stale Slack source, and one policy gap.",
  },
  {
    id: "refund-policy",
    title: "Refund policy",
    stamp: "Yesterday",
    preview: "Approved policy context from customer support notes.",
  },
  {
    id: "board-prep",
    title: "Board prep",
    stamp: "Mon",
    preview: "Open investor thread, calendar context, and recent pipeline facts.",
  },
];

function makeConversation(question: string, answer: QueryAnswer): Conversation {
  return {
    id: `${Date.now()}`,
    title: question.length > 42 ? `${question.slice(0, 39)}...` : question,
    stamp: "Now",
    preview: answer.declined ? "ConnectAI declined without enough grounding." : answer.answer,
    question,
    answer,
  };
}

function AnswerPanel({ answer }: { answer: QueryAnswer }) {
  const declined = answer.declined ? (answer.reason ?? "no-grounding") : null;

  return (
    <section className="query-answer-card" data-testid={declined ? "answer-declined" : "answer-grounded"}>
      {declined ? (
        <p data-testid={`decline-${declined}`}>{declineText(declined, hasConnectedSources(answer))}</p>
      ) : (
        <p>{answer.answer}</p>
      )}
    </section>
  );
}

type QueryWorkbenchProps = {
  showHistory?: boolean;
  className?: string;
  submitTo?: string;
  showIntro?: boolean;
  inputPlaceholder?: string;
};

export default function QueryWorkbench({
  showHistory = true,
  className = "",
  submitTo,
  showIntro = true,
  inputPlaceholder = "What changed this week?",
}: QueryWorkbenchProps) {
  const [question, setQuestion] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [railOpen, setRailOpen] = useState(false);
  const [conversations, setConversations] = useState<Conversation[]>(STARTER_CHATS);
  const [activeId, setActiveId] = useState<string | null>(null);
  const pageRef = useRef<HTMLDivElement | null>(null);

  const activeConversation = useMemo(
    () => conversations.find((conversation) => conversation.id === activeId) ?? null,
    [activeId, conversations],
  );

  useEffect(() => {
    if (!showIntro) return;
    if (!pageRef.current) return;
    if (typeof window !== "undefined" && window.matchMedia?.("(prefers-reduced-motion: reduce)").matches) {
      return;
    }

    const ctx = gsap.context(() => {
      gsap.fromTo(
        ".query-reveal-word",
        { opacity: 0.22, y: 8 },
        { opacity: 1, y: 0, stagger: 0.045, duration: 0.48, ease: "power3.out" },
      );
    }, pageRef);

    return () => ctx.revert();
  }, [showIntro]);

  async function ask(text?: string): Promise<void> {
    const trimmed = (text ?? question).trim();
    if (!trimmed || busy) return;

    if (submitTo) {
      window.location.assign(submitTo);
      return;
    }

    setBusy(true);
    setError(null);
    setQuestion(trimmed);

    try {
      const result = await answerQuestion({ question: trimmed });
      const next = makeConversation(trimmed, result);
      setConversations((current) => [next, ...current]);
      setActiveId(next.id);
      setQuestion("");
    } catch (err) {
      setError(err instanceof ApiError ? err.message : "Something went wrong answering that.");
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className={`query-workbench${className ? ` ${className}` : ""}`} ref={pageRef}>
      <main className="query-stage" aria-label="Query">
        <section className="query-hero">
          {showIntro || showHistory ? (
            <div className="query-hero-top">
              {showIntro ? (
                <div className="query-copy">
                  <h2>
                    <span className="query-reveal-word">Ask</span>{" "}
                    <span className="query-reveal-word">your</span>{" "}
                    <span className="query-reveal-word">company</span>{" "}
                    <span className="query-reveal-word">anything.</span>
                  </h2>
                  <p>Ask across connected tools and get a plain-language answer.</p>
                </div>
              ) : (
                <span aria-hidden="true" />
              )}
              {showHistory ? (
                <button
                  className="query-history-button"
                  type="button"
                  aria-expanded={railOpen}
                  aria-controls="past-chat-rail"
                  onClick={() => setRailOpen((open) => !open)}
                  data-testid="past-chat-rail-toggle"
                >
                  <Icon name="clock" size={16} stroke={1.9} />
                  Past chats
                </button>
              ) : null}
            </div>
          ) : null}

          <form
            className="query-composer"
            onSubmit={(event) => {
              event.preventDefault();
              void ask();
            }}
          >
            <Icon name="search" size={18} stroke={1.9} />
            <input
              value={question}
              onChange={(event) => setQuestion(event.target.value)}
              placeholder={inputPlaceholder}
              aria-label="Ask your company anything"
              disabled={busy}
              data-testid="brain-ask-input"
            />
            <button
              className="query-submit"
              type="submit"
              disabled={busy || question.trim().length === 0}
              aria-label="Ask"
              data-testid="brain-ask-submit"
            >
              {busy ? (
                <span className="typing" aria-label="thinking">
                  <i />
                  <i />
                  <i />
                </span>
              ) : (
                <Icon name="arrow" size={18} stroke={2.2} />
              )}
            </button>
          </form>

          <div className="query-suggestions" aria-label="Suggested questions">
            {SUGGESTIONS.map((suggestion) => (
              <button key={suggestion} type="button" onClick={() => void ask(suggestion)} disabled={busy}>
                {suggestion}
              </button>
            ))}
          </div>
        </section>

        {error ? (
          <div className="query-error" role="alert" data-testid="brain-ask-error">
            {error}
          </div>
        ) : null}

        {activeConversation?.answer ? (
          <div className="query-thread">
            <div className="query-user-turn" data-testid="turn-question-0">
              {activeConversation.question}
            </div>
            <AnswerPanel answer={activeConversation.answer} />
          </div>
        ) : null}
      </main>

      {showHistory ? (
        <>
          <aside
            className={`past-chat-rail${railOpen ? " open" : ""}`}
            id="past-chat-rail"
            aria-hidden={!railOpen}
            data-testid="past-chat-rail"
          >
            {railOpen ? (
              <>
                <div className="past-chat-rail-head">
                  <div>
                    <strong>Past chats</strong>
                    <span>{conversations.length} saved queries</span>
                  </div>
                  <button type="button" onClick={() => setRailOpen(false)} aria-label="Close past chats">
                    <Icon name="x" size={16} stroke={1.9} />
                  </button>
                </div>
                <div className="past-chat-list">
                  {conversations.map((conversation) => (
                    <button
                      className={conversation.id === activeId ? "active" : ""}
                      key={conversation.id}
                      type="button"
                      onClick={() => {
                        setActiveId(conversation.id);
                        setRailOpen(false);
                      }}
                    >
                      <span>
                        <Icon name="clock" size={14} stroke={1.8} />
                        {conversation.stamp}
                      </span>
                      <strong>{conversation.title}</strong>
                      <small>{conversation.preview}</small>
                    </button>
                  ))}
                </div>
              </>
            ) : null}
          </aside>
          {railOpen ? (
            <button
              className="past-chat-scrim"
              type="button"
              aria-label="Close past chats"
              onClick={() => setRailOpen(false)}
            />
          ) : null}
        </>
      ) : null}
    </div>
  );
}
